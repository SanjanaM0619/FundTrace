// Intervention Engine: Fraud Gym runner.
// Contract defined in FUNCTION_CONTRACTS.md Section 7.
// Note: Does not generate or invent ML scores; handles absent src/data/scores.json explicitly.

import { detect } from './detect.js';
import { generateDataset } from './generator.js';
import { scoreDataset } from './ml.js';
import defaultModel from './data/model.json' with { type: 'json' };

function compareIds(a, b) {
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function validateScoreMap(scores) {
  if (!scores || typeof scores !== 'object' || Array.isArray(scores)) {
    throw new TypeError('scenario.scores must be a plain object mapping accountId to score');
  }
  const clean = {};
  for (const [accId, val] of Object.entries(scores)) {
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 1) {
      throw new RangeError(`Invalid anomaly score for ${accId}: ${String(val)}`);
    }
    clean[accId] = val;
  }
  return clean;
}

function loadDefaultScoresIfPresent() {
  const fs = typeof process !== 'undefined' ? process.getBuiltinModule?.('node:fs') : undefined;
  if (!fs) {
    return { available: false, scores: {} };
  }
  const scoresUrl = new URL('./data/scores.json', import.meta.url);
  if (!fs.existsSync(scoresUrl)) {
    return { available: false, scores: {} };
  }
  const raw = JSON.parse(fs.readFileSync(scoresUrl, 'utf8'));
  return { available: true, scores: validateScoreMap(raw) };
}

function resolveExpectedAccountsFromTrail(transactions, expectedTrailIds) {
  const trailSet = new Set(expectedTrailIds);
  const endpoints = new Set();
  for (const tx of transactions) {
    if (trailSet.has(tx.id)) {
      if (tx.from) endpoints.add(tx.from);
      if (tx.to) endpoints.add(tx.to);
    }
  }
  return [...endpoints].sort(compareIds);
}

/**
 * Evaluate a scenario against unmodified detect() rules and ML anomaly scores.
 *
 * @param {{
 *   id?: string,
 *   name?: string,
 *   accounts: Array<object>,
 *   transactions: Array<object>,
 *   scores?: Record<string, number>,
 *   threshold?: number,
 *   expectedAccounts?: string[],
 *   expectedTrailIds?: string[]
 * }} scenario
 * @returns {{
 *   detectedByRules: { flaggedAccounts: string[], trailIds: string[], flagCount: number, hit: boolean },
 *   detectedByModel: { flaggedAccounts: string[], scores: Record<string, number>, hit: boolean },
 *   notes: string[]
 * }}
 */
export function runGym(scenario) {
  if (!scenario || typeof scenario !== 'object' || Array.isArray(scenario)) {
    throw new Error('Invalid scenario: object with accounts and transactions arrays is required');
  }
  const { accounts, transactions, scores: rawScores, threshold = 0.5, expectedAccounts, expectedTrailIds } = scenario;

  if (!Array.isArray(accounts) || !Array.isArray(transactions)) {
    throw new Error('Invalid scenario: accounts and transactions must be arrays');
  }
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new RangeError(`Invalid threshold: ${String(threshold)} (must be between 0 and 1)`);
  }
  if (expectedAccounts !== undefined && !Array.isArray(expectedAccounts)) {
    throw new TypeError('expectedAccounts must be an Array when provided');
  }
  if (expectedTrailIds !== undefined && !Array.isArray(expectedTrailIds)) {
    throw new TypeError('expectedTrailIds must be an Array when provided');
  }

  const notes = [];
  const hasExpAccounts = Array.isArray(expectedAccounts) && expectedAccounts.length > 0;
  const hasExpTrail = Array.isArray(expectedTrailIds) && expectedTrailIds.length > 0;

  // 1. Rules evaluation (unmodified detect() from src/detect.js; guard empty transactions)
  let ruleFlagged = [];
  let ruleTrailIds = [];
  let flagCount = 0;
  let rulesHit = false;

  if (transactions.length === 0) {
    notes.push('No transactions provided in scenario; rule detection skipped.');
  } else {
    const result = detect({ accounts, transactions });
    ruleFlagged = Object.keys(result.risk).sort(compareIds);
    ruleTrailIds = [...result.trailIds].sort(compareIds);
    flagCount = result.flags.length;

    const ruleSet = new Set(ruleFlagged);
    if (hasExpAccounts || hasExpTrail) {
      const accOk = !hasExpAccounts || expectedAccounts.every((id) => ruleSet.has(id));
      const trailOk = !hasExpTrail || expectedTrailIds.every((id) => result.trailIds.has(id));
      rulesHit = accOk && trailOk;
    } else {
      rulesHit = ruleFlagged.length > 0;
    }
    notes.push(`Rules flagged ${ruleFlagged.length} account(s) across ${flagCount} flag(s).`);
  }

  // 2. ML Model evaluation (strictly distinguish unavailable scores from genuine 0 scores)
  // Per FUNCTION_CONTRACTS.md Section 7, empty transaction lists without explicit scores return empty scores and hit: false.
  const modelSource =
    rawScores !== undefined
      ? { available: true, scores: validateScoreMap(rawScores) }
      : (transactions.length === 0 ? { available: false, scores: {} } : loadDefaultScoresIfPresent());

  let modelFlagged = [];
  let modelHit = false;

  if (!modelSource.available) {
    notes.push(
      'Model scores unavailable: src/data/scores.json is not present and scenario.scores was not provided (no dummy scores generated).'
    );
  } else {
    modelFlagged = Object.entries(modelSource.scores)
      .filter(([, score]) => score >= threshold)
      .map(([id]) => id)
      .sort(compareIds);

    const modelSet = new Set(modelFlagged);
    if (hasExpAccounts) {
      modelHit = expectedAccounts.every((id) => modelSet.has(id));
    } else if (hasExpTrail) {
      const endpoints = resolveExpectedAccountsFromTrail(transactions, expectedTrailIds);
      modelHit = endpoints.length > 0 && endpoints.every((id) => modelSet.has(id));
    } else {
      modelHit = modelFlagged.length > 0;
    }

    const totalScored = Object.keys(modelSource.scores).length;
    notes.push(
      `Model evaluated ${totalScored} account score(s) at threshold ${threshold}; ${modelFlagged.length} account(s) flagged.`
    );

    if (transactions.length > 0) {
      const ruleSet = new Set(ruleFlagged);
      const rulesOnly = ruleFlagged.filter((id) => !modelSet.has(id));
      const modelOnly = modelFlagged.filter((id) => !ruleSet.has(id));
      if (rulesOnly.length > 0) {
        notes.push(`Rules-only detections: ${rulesOnly.join(', ')}.`);
      }
      if (modelOnly.length > 0) {
        notes.push(`Model-only detections: ${modelOnly.join(', ')}.`);
      }
    }
  }

  return {
    detectedByRules: {
      flaggedAccounts: ruleFlagged,
      trailIds: ruleTrailIds,
      flagCount,
      hit: rulesHit,
    },
    detectedByModel: {
      flaggedAccounts: modelFlagged,
      scores: modelSource.scores,
      hit: modelHit,
    },
    notes,
  };
}

// ======================= PERSON 3: EVASION SCENARIOS & BENCHMARK SUITE =======================
const ts = x => new Date(x.timestamp).getTime();
const byTsId = (a, b) => ts(a) - ts(b) || compareIds(a.id || '', b.id || '');
const isSettledNonSelf = t => t && t.from !== t.to && (t.status === undefined || t.status === 'settled');

function cloneDataset(dataset) {
  return {
    accounts: dataset.accounts.map(a => ({ ...a })),
    transactions: dataset.transactions.map(t => ({ ...t })),
  };
}

function cloneLabels(labels) {
  return {
    ...labels,
    accounts: Object.fromEntries(
      Object.entries(labels.accounts).map(([k, v]) => [k, { ...v }]),
    ),
  };
}

function reindexTransactions(txs) {
  const sorted = [...txs].sort(byTsId);
  const pad = Math.max(3, String(sorted.length).length);
  return sorted.map((t, i) => ({ ...t, id: 'T' + String(i + 1).padStart(pad, '0') }));
}

export function totalSystemBalance(dataset) {
  return dataset.accounts.reduce((s, a) => s + a.balance, 0);
}

export function accountNetFlows(dataset) {
  const net = Object.fromEntries(dataset.accounts.map(a => [a.id, 0]));
  for (const t of (dataset.transactions || []).filter(isSettledNonSelf)) {
    net[t.from] = (net[t.from] || 0) - t.amount;
    net[t.to] = (net[t.to] || 0) + t.amount;
  }
  return net;
}

/**
 * Scenario A: Split a planted large inbound transfer into smaller chunks
 * (3 just under the 50k structuring limit + smaller chunks < 40k) while conserving money.
 * Uses unseen seeds (default 101, >= 101).
 */
export function buildScenarioA({ seed = 101, size = 300, fraudRate = 0.06 } = {}) {
  const base = generateDataset({ seed, size, fraudRate });
  const before = cloneDataset(base.data);
  const beforeLabels = cloneLabels(base.labels);

  const targetAcc = Object.entries(beforeLabels.accounts)
    .find(([, v]) => v.isFraud && v.pattern === 'fast_hop')?.[0]
    || Object.entries(beforeLabels.accounts).find(([, v]) => v.isFraud && v.pattern === 'pass_through_mule')?.[0];

  if (!targetAcc) {
    throw new Error(`No suitable planted fast_hop/pass_through_mule account found for seed ${seed}`);
  }

  const origTx = before.transactions.find(t => isSettledNonSelf(t) && t.to === targetAcc && t.amount >= 150000);
  if (!origTx) {
    throw new Error(`No large inbound transfer >= 150000 found for ${targetAcc} in seed ${seed}`);
  }

  const nearAmounts = [48000, 47000, 46000];
  const nearSum = nearAmounts.reduce((a, b) => a + b, 0);
  let rem = origTx.amount - nearSum;
  const subAmounts = [];
  while (rem > 0) {
    const chunk = rem > 36000 ? 32000 : rem;
    subAmounts.push(chunk);
    rem -= chunk;
  }
  const allSplits = [...nearAmounts, ...subAmounts];
  const splitSum = allSplits.reduce((a, b) => a + b, 0);

  const after = cloneDataset(before);
  const afterLabels = cloneLabels(beforeLabels);
  const origTs = ts(origTx);
  const splitTransactions = allSplits.map((amount, idx) => ({
    id: `${origTx.id}_S${idx + 1}`,
    from: origTx.from,
    to: origTx.to,
    amount,
    timestamp: new Date(origTs - (allSplits.length - 1 - idx) * 20 * 6e4).toISOString(),
    channel: idx < nearAmounts.length ? 'IMPS' : 'UPI',
  }));

  after.transactions = reindexTransactions([
    ...after.transactions.filter(t => t.id !== origTx.id),
    ...splitTransactions,
  ]);

  return {
    name: `Scenario A (Split large transfer, seed ${seed})`,
    type: 'A',
    seed,
    before,
    after,
    beforeLabels,
    afterLabels,
    targetAccounts: [targetAcc],
    targetAccountsAfter: [targetAcc],
    originalTransfer: origTx,
    splitTransactions,
    conservation: {
      originalAmount: origTx.amount,
      splitSum,
      conserved: splitSum === origTx.amount && totalSystemBalance(before) === totalSystemBalance(after),
    },
  };
}

/**
 * Scenario B: Insert one extra intermediary mule account into a planted mule chain
 * and slow the hops past the 30-min fast-hop window while conserving money.
 * Uses unseen seeds (default 102, >= 101).
 */
export function buildScenarioB({ seed = 102, size = 300, fraudRate = 0.06 } = {}) {
  const base = generateDataset({ seed, size, fraudRate });
  const before = cloneDataset(base.data);
  const beforeLabels = cloneLabels(base.labels);

  const m1 = Object.entries(beforeLabels.accounts)
    .find(([, v]) => v.isFraud && v.role === 'mule_hop_1')?.[0];
  const m2 = Object.entries(beforeLabels.accounts)
    .find(([, v]) => v.isFraud && v.role === 'mule_hop_2')?.[0];

  if (!m1 || !m2) {
    throw new Error(`No planted pass_through_mule chain found in seed ${seed}`);
  }

  const inTx = before.transactions.find(t => isSettledNonSelf(t) && t.to === m1 && t.amount >= 200000);
  const hop1Tx = before.transactions.find(t => isSettledNonSelf(t) && t.from === m1 && t.to === m2);
  const hop2Tx = before.transactions.find(t => isSettledNonSelf(t) && t.from === m2);
  if (!inTx || !hop1Tx || !hop2Tx) {
    throw new Error(`Incomplete mule chain transactions for seed ${seed}`);
  }

  const pad = Math.max(2, String(size + 1).length);
  const extraId = 'A' + String(size + 1).padStart(pad, '0');
  const extraAccount = {
    id: extraId,
    name: `Intermediary Mule ${seed}`,
    branch: 'Mangaluru Central',
    declaredMonthlyIncome: 300000,
    balance: 0,
    lastActiveDate: hop1Tx.timestamp.slice(0, 10),
    status: 'active',
    bank: 'HDFC Bank',
  };

  const after = cloneDataset(before);
  after.accounts.push(extraAccount);

  const t0 = ts(inTx);
  const insertedTransactions = [
    { id: `${hop1Tx.id}_B1`, from: m1, to: extraId, amount: hop1Tx.amount, timestamp: new Date(t0 + 35 * 6e4).toISOString(), channel: 'IMPS' },
    { id: `${hop1Tx.id}_B2`, from: extraId, to: m2, amount: hop1Tx.amount, timestamp: new Date(t0 + 75 * 6e4).toISOString(), channel: 'IMPS' },
  ];
  const slowedHop2 = { ...hop2Tx, timestamp: new Date(t0 + 115 * 6e4).toISOString() };

  after.transactions = reindexTransactions([
    ...after.transactions.filter(t => t.id !== hop1Tx.id && t.id !== hop2Tx.id),
    ...insertedTransactions,
    slowedHop2,
  ]);

  const afterLabels = cloneLabels(beforeLabels);
  afterLabels.accounts[extraId] = { isFraud: true, pattern: 'pass_through_mule', role: 'mule_extra_hop' };

  return {
    name: `Scenario B (Extra intermediary hop, seed ${seed})`,
    type: 'B',
    seed,
    before,
    after,
    beforeLabels,
    afterLabels,
    targetAccounts: [m1, m2],
    targetAccountsAfter: [m1, extraId, m2],
    originalTransfer: hop1Tx,
    extraAccount,
    insertedTransactions,
    conservation: {
      originalAmount: hop1Tx.amount,
      extraAccountNetFlow: 0,
      conserved: totalSystemBalance(before) === totalSystemBalance(after),
    },
  };
}

export function evaluateDatasetVariant(dataset, labels, model = defaultModel) {
  const validTxs = (dataset.transactions || []).filter(isSettledNonSelf).sort(byTsId);
  const cleanDs = { accounts: dataset.accounts, transactions: validTxs };
  const R = detect(cleanDs);
  const ml = scoreDataset(cleanDs, model);
  const threshold = model.alert_threshold ?? 0.65;

  const evalMetric = predFn => {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (const acc of dataset.accounts) {
      const isFraud = Boolean(labels.accounts[acc.id]?.isFraud);
      const pred = predFn(acc.id);
      if (isFraud && pred) tp++;
      else if (!isFraud && pred) fp++;
      else if (isFraud && !pred) fn++;
    }
    const recall = tp + fn > 0 ? +(tp / (tp + fn)).toFixed(4) : 0;
    const precision = tp + fp > 0 ? +(tp / (tp + fp)).toFixed(4) : 0;
    return { tp, fp, fn, recall, precision };
  };

  return {
    rules: evalMetric(id => Boolean(R.byAcc[id]?.length)),
    model: evalMetric(id => (ml[id]?.score ?? 0) >= threshold),
    threshold,
    detectResult: R,
    mlScores: ml,
  };
}

/**
 * Evaluate Scenario A or B (before vs after evasion) through the contracted runGym() runner
 * using the offline-trained IsolationForest model.
 */
export function runEvasionScenario({ type = 'A', seed = type === 'A' ? 101 : 102, variant = 'after', size = 300, model = defaultModel } = {}) {
  const built = type === 'A'
    ? buildScenarioA({ seed, size })
    : buildScenarioB({ seed, size });
  const phase = variant === 'before' ? 'before' : 'after';
  const dataset = built[phase];
  const expectedAccounts = phase === 'before' ? built.targetAccounts : built.targetAccountsAfter;
  const ml = scoreDataset(dataset, model);
  const scores = Object.fromEntries(Object.entries(ml).map(([k, v]) => [k, v.score]));
  const threshold = model.alert_threshold ?? 0.6688;

  const gymResult = runGym({
    id: `scenario-${type}-${seed}-${phase}`,
    name: `${built.name} [${phase}]`,
    accounts: dataset.accounts,
    transactions: dataset.transactions,
    scores,
    threshold,
    expectedAccounts,
  });

  return {
    ...gymResult,
    scenario: `${built.name} [${phase}]`,
    expectedAccounts,
    threshold,
  };
}

export function runGymSuite({ seedsA = [101, 103, 105], seedsB = [102, 104, 106], size = 300, model = defaultModel } = {}) {
  const aggregate = (builder, seeds, label) => {
    const agg = {
      before: { rules: { tp: 0, fp: 0, fn: 0 }, model: { tp: 0, fp: 0, fn: 0 }, targetRulesHits: 0, targetModelHits: 0, targetsTotal: 0 },
      after: { rules: { tp: 0, fp: 0, fn: 0 }, model: { tp: 0, fp: 0, fn: 0 }, targetRulesHits: 0, targetModelHits: 0, targetsTotal: 0 },
    };
    const cases = [];

    for (const seed of seeds) {
      const sc = builder({ seed, size });
      const evB = evaluateDatasetVariant(sc.before, sc.beforeLabels, model);
      const evA = evaluateDatasetVariant(sc.after, sc.afterLabels, model);

      const tRulesB = sc.targetAccounts.filter(id => Boolean(evB.detectResult.byAcc[id]?.length)).length;
      const tModelB = sc.targetAccounts.filter(id => (evB.mlScores[id]?.score ?? 0) >= evB.threshold).length;
      const tRulesA = sc.targetAccountsAfter.filter(id => Boolean(evA.detectResult.byAcc[id]?.length)).length;
      const tModelA = sc.targetAccountsAfter.filter(id => (evA.mlScores[id]?.score ?? 0) >= evA.threshold).length;

      for (const side of ['rules', 'model']) {
        agg.before[side].tp += evB[side].tp;
        agg.before[side].fp += evB[side].fp;
        agg.before[side].fn += evB[side].fn;
        agg.after[side].tp += evA[side].tp;
        agg.after[side].fp += evA[side].fp;
        agg.after[side].fn += evA[side].fn;
      }
      agg.before.targetRulesHits += tRulesB;
      agg.before.targetModelHits += tModelB;
      agg.before.targetsTotal += sc.targetAccounts.length;
      agg.after.targetRulesHits += tRulesA;
      agg.after.targetModelHits += tModelA;
      agg.after.targetsTotal += sc.targetAccountsAfter.length;

      cases.push({
        seed,
        targetAccountsBefore: sc.targetAccounts,
        targetAccountsAfter: sc.targetAccountsAfter,
        conservation: sc.conservation,
        before: { rules: evB.rules, model: evB.model, targetRulesHits: tRulesB, targetModelHits: tModelB },
        after: { rules: evA.rules, model: evA.model, targetRulesHits: tRulesA, targetModelHits: tModelA },
      });
    }

    const fin = m => ({
      tp: m.tp,
      fp: m.fp,
      fn: m.fn,
      recall: m.tp + m.fn > 0 ? +(m.tp / (m.tp + m.fn)).toFixed(4) : 0,
      precision: m.tp + m.fp > 0 ? +(m.tp / (m.tp + m.fp)).toFixed(4) : 0,
    });

    const bRules = fin(agg.before.rules);
    const aRules = fin(agg.after.rules);
    const bModel = fin(agg.before.model);
    const aModel = fin(agg.after.model);

    return {
      scenario: label,
      seeds,
      sizePerSeed: size,
      modelThreshold: +(model.alert_threshold ?? 0.65).toFixed(4),
      before: {
        rules: bRules,
        model: bModel,
        targetRecallRules: +(agg.before.targetRulesHits / agg.before.targetsTotal).toFixed(4),
        targetRecallModel: +(agg.before.targetModelHits / agg.before.targetsTotal).toFixed(4),
      },
      after: {
        rules: aRules,
        model: aModel,
        targetRecallRules: +(agg.after.targetRulesHits / agg.after.targetsTotal).toFixed(4),
        targetRecallModel: +(agg.after.targetModelHits / agg.after.targetsTotal).toFixed(4),
      },
      delta: {
        rules: {
          recallChange: +(aRules.recall - bRules.recall).toFixed(4),
          precisionChange: +(aRules.precision - bRules.precision).toFixed(4),
          fpChange: aRules.fp - bRules.fp,
        },
        model: {
          recallChange: +(aModel.recall - bModel.recall).toFixed(4),
          precisionChange: +(aModel.precision - bModel.precision).toFixed(4),
          fpChange: aModel.fp - bModel.fp,
        },
      },
      cases,
    };
  };

  return {
    note: 'All data is synthetic. Evaluated on unseen seeds (101+) never used in training (seeds 1-5) or evaluation (seeds 6-8).',
    scenarios: [
      aggregate(buildScenarioA, seedsA, 'Scenario A: Split Large Transfer'),
      aggregate(buildScenarioB, seedsB, 'Scenario B: Extra Intermediary Hop'),
    ],
  };
}

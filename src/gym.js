import { detect } from './detect.js';
import { generateDataset } from './generator.js';
import { scoreDataset } from './ml.js';
import defaultModel from './data/model.json' with { type: 'json' };

const D = 864e5;
const ts = x => new Date(x.timestamp).getTime();
const idCmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byTsId = (a, b) => ts(a) - ts(b) || idCmp(a.id || '', b.id || '');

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
  for (const t of dataset.transactions) {
    net[t.from] = (net[t.from] || 0) - t.amount;
    net[t.to] = (net[t.to] || 0) + t.amount;
  }
  return net;
}

/**
 * Scenario A: Split a planted large inbound transfer into smaller chunks
 * (3-4 just under the 50k structuring limit + smaller chunks < 40k) while conserving money.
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

  const origTx = before.transactions.find(t => t.to === targetAcc && t.amount >= 150000);
  if (!origTx) {
    throw new Error(`No large inbound transfer >= 150000 found for ${targetAcc} in seed ${seed}`);
  }

  // Deterministic split: 3 transfers just under 50k (46k..48k, < 5 so structuring rule misses),
  // plus remaining amount split into <= 35k chunks. Total strictly equals origTx.amount.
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
    // Place splits ending 35..5 min before origTs + 10 min, spaced apart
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

  const inTx = before.transactions.find(t => t.to === m1 && t.amount >= 200000);
  const hop1Tx = before.transactions.find(t => t.from === m1 && t.to === m2);
  const hop2Tx = before.transactions.find(t => t.from === m2);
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
    balance: 0, // receives hop1Tx.amount and forwards exact same amount -> closing net 0
    lastActiveDate: hop1Tx.timestamp.slice(0, 10),
    status: 'active',
    bank: 'HDFC Bank',
  };

  const after = cloneDataset(before);
  after.accounts.push(extraAccount);

  const t0 = ts(inTx);
  const tM1ToExtra = new Date(t0 + 35 * 6e4).toISOString();  // 35 min >= 30 min
  const tExtraToM2 = new Date(t0 + 75 * 6e4).toISOString();  // 40 min >= 30 min
  const tM2ToSink = new Date(t0 + 115 * 6e4).toISOString();  // 40 min >= 30 min

  const insertedTransactions = [
    { id: `${hop1Tx.id}_B1`, from: m1, to: extraId, amount: hop1Tx.amount, timestamp: tM1ToExtra, channel: 'IMPS' },
    { id: `${hop1Tx.id}_B2`, from: extraId, to: m2, amount: hop1Tx.amount, timestamp: tExtraToM2, channel: 'IMPS' },
  ];
  const slowedHop2 = { ...hop2Tx, timestamp: tM2ToSink };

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
  const R = detect(dataset);
  const ml = scoreDataset(dataset, model);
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
 * Agreed Fraud Gym entry point.
 * Accepts either:
 *   - { type: 'A' | 'B', seed?: number, variant?: 'before' | 'after', size?: number, model?: object }
 *   - { dataset, plantedAccounts, name?, model?, modelThreshold? }
 *
 * Returns { detectedByRules, detectedByModel, notes, ...details }.
 */
export function runGym(scenario = {}) {
  const model = scenario.model || defaultModel;
  const threshold = scenario.modelThreshold ?? model.alert_threshold ?? 0.65;

  let dataset = scenario.dataset;
  let planted = scenario.plantedAccounts;
  let name = scenario.name || 'custom-scenario';

  if (!dataset && (scenario.type === 'A' || scenario.type === 'B')) {
    const built = scenario.type === 'A'
      ? buildScenarioA({ seed: scenario.seed ?? 101, size: scenario.size ?? 300 })
      : buildScenarioB({ seed: scenario.seed ?? 102, size: scenario.size ?? 300 });
    const variant = scenario.variant === 'before' ? 'before' : 'after';
    dataset = built[variant];
    planted = variant === 'before' ? built.targetAccounts : built.targetAccountsAfter;
    name = `${built.name} [${variant}]`;
  }

  if (!dataset || !Array.isArray(dataset.accounts) || !Array.isArray(dataset.transactions)) {
    return {
      detectedByRules: false,
      detectedByModel: false,
      notes: `Invalid or empty scenario (${name}); synthetic data only.`,
    };
  }

  const targetIds = Array.isArray(planted) && planted.length
    ? planted
    : dataset.accounts.map(a => a.id);

  const R = detect(dataset);
  const ml = scoreDataset(dataset, model);

  const rulesFlagged = targetIds.filter(id => Boolean(R.byAcc[id]?.length));
  const modelFlagged = targetIds.filter(id => (ml[id]?.score ?? 0) >= threshold);

  const detectedByRules = rulesFlagged.length === targetIds.length;
  const detectedByModel = modelFlagged.length === targetIds.length;

  const scoreSummary = targetIds
    .map(id => `${id}:${(ml[id]?.score ?? 0).toFixed(3)}(rules=${R.byAcc[id]?.length || 0})`)
    .join(', ');

  return {
    detectedByRules,
    detectedByModel,
    notes: `${name} | threshold=${threshold.toFixed(4)} | targets=[${scoreSummary}] | synthetic data`,
    details: {
      name,
      threshold,
      targetIds,
      rulesFlagged,
      modelFlagged,
    },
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

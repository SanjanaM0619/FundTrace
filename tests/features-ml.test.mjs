import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildFeatures, FEATURE_COLUMNS, featuresToCsv } from '../scripts/features.mjs';
import { evaluateMlWithEvidence, scoreDataset } from '../src/ml.js';
import { bankStore } from '../src/bankStore.js';
import { runGym } from '../src/gym.js';

test('features.mjs: produces all 7 required features per account and CSV export', () => {
  const data = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url)));
  const rows = buildFeatures(data);
  assert.equal(rows.length, data.accounts.length);
  for (const row of rows) {
    for (const col of FEATURE_COLUMNS) {
      assert.equal(typeof row[col], 'number', `Missing numeric feature ${col} on ${row.accountId}`);
      assert.ok(Number.isFinite(row[col]), `Non-finite feature ${col} on ${row.accountId}`);
    }
  }
  const byId = Object.fromEntries(rows.map(r => [r.accountId, r]));
  assert.equal(byId.A05.near_limit_count, 19);
  assert.equal(byId.A11.days_dormant, 214);
  assert.equal(byId.A14.inflow_to_income, 16);
  assert.equal(byId.A03.fastest_hop_min, 5);

  const csv = featuresToCsv(rows, null);
  const lines = csv.trim().split('\n');
  assert.equal(lines.length, 29); // header + 28 accounts
});

test('Stage 2: scores.json has valid [0,1] scores and matches pure-JS IsolationForest scorer', () => {
  const data = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url)));
  const scores = JSON.parse(fs.readFileSync(new URL('../src/data/scores.json', import.meta.url)));
  const model = JSON.parse(fs.readFileSync(new URL('../src/data/model.json', import.meta.url)));

  assert.match(model.note, /IsolationForest.*synthetic/);
  assert.equal(Object.keys(scores).length, data.accounts.length);
  const jsScores = scoreDataset(data, model);

  for (const acc of data.accounts) {
    const s = scores[acc.id];
    assert.equal(typeof s, 'number', `Missing score for ${acc.id}`);
    assert.ok(s >= 0 && s <= 1, `Score out of [0,1] for ${acc.id}`);
    assert.ok(Math.abs(s - jsScores[acc.id].score) <= 1e-3,
      `JS scorer mismatch on ${acc.id}: python=${s}, js=${jsScores[acc.id].score}`);
  }
});

test('Stage 2: ml/results.json reports rules_only, model_only, and hybrid on held-out seeds 6..8', () => {
  const results = JSON.parse(fs.readFileSync(new URL('../ml/results.json', import.meta.url)));
  assert.deepEqual(results.model.train_seeds, [1, 2, 3, 4, 5]);
  assert.deepEqual(results.model.eval_seeds, [6, 7, 8]);
  for (const k of ['rules_only', 'model_only', 'hybrid']) {
    const m = results.eval_pooled_seeds_6_to_8[k];
    assert.ok(m.pr_auc >= 0 && m.pr_auc <= 1);
    assert.ok(m.recall_at_k_pos >= 0 && m.recall_at_k_pos <= 1);
    assert.ok(m.recall_at_10 >= 0 && m.recall_at_10 <= 1);
    assert.ok(m.precision_at_capacity >= 0 && m.precision_at_capacity <= 1);
  }
});

test('features.mjs: excludes non-settled transactions and self-transfers per integration-engine conventions', () => {
  const data = {
    accounts: [
      { id: 'A1', name: 'One', declaredMonthlyIncome: 100000, balance: 500000, lastActiveDate: '2026-11-20', status: 'active' },
      { id: 'A2', name: 'Two', declaredMonthlyIncome: 100000, balance: 500000, lastActiveDate: '2026-11-20', status: 'active' },
    ],
    transactions: [
      { id: 'T1', from: 'A1', to: 'A2', amount: 45000, timestamp: '2026-11-20T10:00:00.000Z', channel: 'UPI', status: 'settled' },
      { id: 'T2', from: 'A1', to: 'A2', amount: 45000, timestamp: '2026-11-20T10:05:00.000Z', channel: 'UPI', status: 'pending' },
      { id: 'T3', from: 'A1', to: 'A1', amount: 45000, timestamp: '2026-11-20T10:10:00.000Z', channel: 'UPI', status: 'settled' },
    ],
  };
  const rows = Object.fromEntries(buildFeatures(data).map(r => [r.accountId, r]));
  assert.equal(rows.A1.near_limit_count, 1);
  assert.equal(rows.A1.out_degree, 1);
  assert.equal(rows.A2.inflow_to_income, 0.45);
});

test('Fix 3: live bankStore transfers recalculate account-level ML scores and separate ML alerts from rule tx evidence', () => {
  const model = JSON.parse(fs.readFileSync(new URL('../src/data/model.json', import.meta.url)));
  const baselineScores = JSON.parse(fs.readFileSync(new URL('../src/data/scores.json', import.meta.url)));
  const clockMs = Date.UTC(2026, 10, 20, 22, 30, 0);
  bankStore.reset({ clock: () => clockMs });

  try {
    const beforeState = bankStore.getState();
    const beforeEval = evaluateMlWithEvidence(beforeState, model);
    assert.equal(beforeEval.available, true);
    assert.equal(beforeEval.reason, null);
    assert.deepEqual(beforeEval.missingScoreAccounts, []);

    // A14 is flagged by both ML and KYC rule -> must link to ruleTxIds while keeping ML-only alerts (e.g. A06) distinct
    const a14Before = beforeEval.mlAlerts.find(a => a.accountId === 'A14');
    assert.ok(a14Before);
    assert.equal(a14Before.mlOnly, false);
    assert.ok(a14Before.ruleNames.includes('KYC mismatch'));
    assert.ok(a14Before.ruleTxIds.length >= 4);

    const a06Before = beforeEval.mlAlerts.find(a => a.accountId === 'A06');
    assert.ok(a06Before);
    assert.equal(a06Before.mlOnly, true);
    assert.deepEqual(a06Before.ruleNames, []);

    // Submit a live transfer A19 -> A14 (500,000) and confirm live ML score recalculates without mutating scores.json
    const txRes = bankStore.submitTransfer({ from: 'A19', to: 'A14', amount: 500000, channel: 'RTGS' });
    assert.equal(txRes.ok, true);

    const afterState = bankStore.getState();
    const afterEval = evaluateMlWithEvidence(afterState, model);
    assert.equal(afterEval.available, true);
    assert.deepEqual(afterEval.missingScoreAccounts, []);
    const a14After = afterEval.mlAlerts.find(a => a.accountId === 'A14');
    assert.ok(a14After);
    assert.notEqual(a14After.score, a14Before.score);
    assert.ok(a14After.ruleTxIds.includes(txRes.tx.id));

    // Confirm recalculated scoresByAccount plugs cleanly into contracted runGym()
    const gymRes = runGym({
      accounts: afterState.accounts,
      transactions: afterState.transactions,
      scores: afterEval.scoresByAccount,
      threshold: afterEval.threshold,
      expectedAccounts: ['A14'],
    });
    assert.equal(gymRes.detectedByRules.hit, true);
    assert.equal(gymRes.detectedByModel.hit, true);

    // Baseline scores.json remains unchanged
    const diskScores = JSON.parse(fs.readFileSync(new URL('../src/data/scores.json', import.meta.url)));
    assert.deepEqual(diskScores, baselineScores);
  } finally {
    bankStore.reset();
  }
});

test('Regression: buildFeatures(), scoreDataset(), and evaluateMlWithEvidence() handle empty, pending, rejected, and self-only datasets without fabricating zeros', () => {
  const model = JSON.parse(fs.readFileSync(new URL('../src/data/model.json', import.meta.url)));
  const accs = [
    { id: 'A1', name: 'One', declaredMonthlyIncome: 100000, balance: 500000, lastActiveDate: '2026-11-20', status: 'active' },
    { id: 'A2', name: 'Two', declaredMonthlyIncome: 100000, balance: 500000, lastActiveDate: '2026-11-20', status: 'active' },
  ];

  // 1. Completely empty & null datasets
  assert.deepEqual(buildFeatures(null), []);
  assert.deepEqual(buildFeatures({ accounts: [], transactions: [] }), []);
  assert.deepEqual(buildFeatures({ accounts: [], transactions: [{ id: 'T1', from: 'A1', to: 'A2', amount: 100, timestamp: '2026-11-20T10:00:00.000Z' }] }), []);
  assert.deepEqual(scoreDataset(null, model), {});
  assert.deepEqual(scoreDataset({ accounts: [], transactions: [] }, model), {});

  for (const emptyDs of [
    null,
    { accounts: [], transactions: [] },
    { accounts: [], transactions: [{ id: 'T1', from: 'A1', to: 'A2', amount: 100, timestamp: '2026-11-20T10:00:00.000Z' }] },
  ]) {
    const res = evaluateMlWithEvidence(emptyDs, model);
    assert.equal(res.available, false);
    assert.deepEqual(res.scoresByAccount, {});
    assert.deepEqual(res.mlAlerts, []);
    assert.deepEqual(res.ruleFlaggedAccounts, []);
    assert.deepEqual(res.ruleTrailIds, []);
  }

  // 2. Non-empty accounts with empty / pending-only / rejected-only / self-only transactions
  const cases = [
    { accounts: accs, transactions: [] },
    { accounts: accs, transactions: [{ id: 'TP', from: 'A1', to: 'A2', amount: 45000, timestamp: '2026-11-20T10:00:00.000Z', status: 'pending' }] },
    { accounts: accs, transactions: [{ id: 'TR', from: 'A1', to: 'A2', amount: 45000, timestamp: '2026-11-20T10:00:00.000Z', status: 'rejected' }] },
    { accounts: accs, transactions: [{ id: 'TS', from: 'A1', to: 'A1', amount: 45000, timestamp: '2026-11-20T10:00:00.000Z', status: 'settled' }] },
  ];

  for (const ds of cases) {
    const snap = JSON.stringify(ds);
    const feat = buildFeatures(ds);
    assert.equal(feat.length, 2);
    assert.equal(feat[0].near_limit_count, 0);
    assert.equal(feat[0].fastest_hop_min, 1440);
    assert.equal(feat[0].rule_risk, 0);

    // scoreDataset() must NOT generate scores from zeroed feature vectors when no settled non-self txs exist
    assert.deepEqual(scoreDataset(ds, model), {});

    const mlRes = evaluateMlWithEvidence(ds, model);
    assert.equal(mlRes.available, false);
    assert.match(mlRes.reason, /unavailable/i);
    assert.deepEqual(mlRes.scoresByAccount, {}); // must NOT fabricate { A1: 0, A2: 0 }
    assert.deepEqual(mlRes.mlAlerts, []);
    assert.deepEqual(mlRes.missingScoreAccounts, ['A1', 'A2']);
    assert.equal(JSON.stringify(ds), snap);
  }
});

test('Regression: model validation, missing individual scores, and non-finite scores never throw or fabricate zeros', () => {
  const data = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url)));
  const model = JSON.parse(fs.readFileSync(new URL('../src/data/model.json', import.meta.url)));

  // 1. Missing model and invalid model / invalid model.trees
  const badModels = [
    null,
    undefined,
    {},
    { ...model, trees: null },
    { ...model, trees: [] },
    { ...model, trees: 'not-an-array' },
    { ...model, trees: [{}] },
    { ...model, c_max_samples: 0 },
    { ...model, raw_min: Number.NaN },
  ];

  for (const badModel of badModels) {
    assert.deepEqual(scoreDataset(data, badModel), {});
    const res = evaluateMlWithEvidence(data, badModel);
    assert.equal(res.available, false);
    assert.match(res.reason, /unavailable/i);
    assert.deepEqual(res.scoresByAccount, {});
    assert.deepEqual(res.mlAlerts, []);
    assert.equal(res.missingScoreAccounts.length, data.accounts.length);
    // Deterministic rule evidence remains populated and independent of ML model failures
    assert.ok(res.ruleFlaggedAccounts.includes('A14'));
    assert.ok(res.ruleTrailIds.length > 0);
  }

  // 2. Corrupted leaf on a single tree path omits only affected account(s) without zero-filling
  const featRows = Object.fromEntries(buildFeatures(data).map(r => [r.accountId, r]));
  const traceLeaf = (tree, vec) => {
    let n = 0;
    while (tree.children_left[n] !== -1) {
      n = vec[tree.features_map[tree.feature[n]]] <= tree.threshold[n] ? tree.children_left[n] : tree.children_right[n];
    }
    return n;
  };
  const a14Vec = model.features.map(f => featRows.A14[f]);
  const a28Vec = model.features.map(f => featRows.A28[f]);
  const treeIdx = model.trees.findIndex(t => traceLeaf(t, a14Vec) !== traceLeaf(t, a28Vec));
  assert.ok(treeIdx >= 0);
  const partialBadModel = structuredClone(model);
  const badLeaf = traceLeaf(partialBadModel.trees[treeIdx], a14Vec);
  partialBadModel.trees[treeIdx].n_node_samples[badLeaf] = Number.POSITIVE_INFINITY;

  const partialScores = scoreDataset(data, partialBadModel);
  assert.equal('A14' in partialScores, false);
  assert.equal(typeof partialScores.A28?.score, 'number');

  const partialEval = evaluateMlWithEvidence(data, partialBadModel);
  assert.equal(partialEval.available, true);
  assert.equal('A14' in partialEval.scoresByAccount, false); // missing, never 0
  assert.equal(typeof partialEval.scoresByAccount.A28, 'number');
  assert.ok(partialEval.missingScoreAccounts.includes('A14'));
  assert.match(partialEval.reason, /A14/);
  assert.ok(partialEval.ruleFlaggedAccounts.includes('A14')); // deterministic rule flag preserved

  // 3. Explicit missing, undefined, NaN, and Infinity individual account scores in evaluateMlWithEvidence()
  const injectedMixed = {
    A01: { score: 0.91, hybridScore: 0.9, ruleRisk: 90 },
    A02: { score: undefined },
    A03: { score: Number.NaN },
    A04: { score: Number.POSITIVE_INFINITY },
    A05: { score: Number.NEGATIVE_INFINITY },
    // A06..A28 intentionally missing
  };
  const mixedEval = evaluateMlWithEvidence(data, model, 0.668824, { mlScores: injectedMixed });
  assert.equal(mixedEval.available, true);
  assert.equal(mixedEval.scoresByAccount.A01, 0.91);
  for (const id of ['A02', 'A03', 'A04', 'A05', 'A06']) {
    assert.equal(id in mixedEval.scoresByAccount, false, `${id} must not default to 0`);
    assert.ok(mixedEval.missingScoreAccounts.includes(id));
  }
  assert.equal(mixedEval.mlAlerts.length, 1);
  assert.equal(mixedEval.mlAlerts[0].accountId, 'A01');
  assert.ok(mixedEval.ruleFlaggedAccounts.includes('A14'));

  // 4. All individual scores invalid/non-finite -> unavailable ML result with intact rule evidence
  const allBadEval = evaluateMlWithEvidence(data, model, 0.668824, {
    mlScores: { A01: { score: Number.NaN }, A02: { score: Number.POSITIVE_INFINITY } },
  });
  assert.equal(allBadEval.available, false);
  assert.deepEqual(allBadEval.scoresByAccount, {});
  assert.deepEqual(allBadEval.mlAlerts, []);
  assert.equal(allBadEval.missingScoreAccounts.length, data.accounts.length);
  assert.ok(allBadEval.ruleFlaggedAccounts.includes('A14'));

  // 5. Valid baseline model and scores remain completely intact
  const okEval = evaluateMlWithEvidence(data, model);
  assert.equal(okEval.available, true);
  assert.equal(okEval.reason, null);
  assert.deepEqual(okEval.missingScoreAccounts, []);
  assert.equal(Object.keys(okEval.scoresByAccount).length, data.accounts.length);
});

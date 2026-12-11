import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildFeatures, FEATURE_COLUMNS, featuresToCsv } from '../scripts/features.mjs';
import { scoreDataset } from '../src/ml.js';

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

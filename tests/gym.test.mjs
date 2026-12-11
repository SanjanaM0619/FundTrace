import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { detect } from '../src/detect.js';
import { bankStore } from '../src/bankStore.js';
import {
  accountNetFlows,
  buildScenarioA,
  buildScenarioB,
  runEvasionScenario,
  runGym,
  runGymSuite,
  totalSystemBalance,
} from '../src/gym.js';

const baseData = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url), 'utf8'));
const baseScores = JSON.parse(fs.readFileSync(new URL('../src/data/scores.json', import.meta.url), 'utf8'));

test('gym.js exports runGym with contract signature', () => {
  assert.equal(typeof runGym, 'function');
  assert.equal(runGym.length, 1);
});

test('runGym loads src/data/scores.json when present and matches detect() parity', () => {
  const expected = detect(baseData);
  const res = runGym({
    id: 'baseline-data',
    accounts: baseData.accounts,
    transactions: baseData.transactions,
    expectedAccounts: ['A01', 'A05', 'A11', 'A14'],
    expectedTrailIds: [...expected.trailIds],
  });

  assert.deepEqual(res.detectedByRules.flaggedAccounts, Object.keys(expected.risk).sort());
  assert.deepEqual(res.detectedByRules.trailIds, [...expected.trailIds].sort());
  assert.equal(res.detectedByRules.flagCount, expected.flags.length);
  assert.equal(res.detectedByRules.hit, true);

  const expectedFlagged = Object.entries(baseScores)
    .filter(([, s]) => s >= 0.5)
    .map(([id]) => id)
    .sort();
  assert.deepEqual(res.detectedByModel.scores, baseScores);
  assert.deepEqual(res.detectedByModel.flaggedAccounts, expectedFlagged);
  assert.equal(res.detectedByModel.hit, false); // A01 (0.3655) < 0.5 default threshold
  assert.ok(res.notes.some((n) => /Model evaluated 28 account score\(s\)/.test(n)));
});

test('runGym clearly distinguishes genuine zero scores from unavailable scores', () => {
  const res = runGym({
    accounts: baseData.accounts,
    transactions: baseData.transactions,
    scores: { A01: 0, A02: 0 },
  });

  assert.deepEqual(res.detectedByModel, {
    flaggedAccounts: [],
    scores: { A01: 0, A02: 0 },
    hit: false,
  });
  assert.ok(res.notes.some((n) => /Model evaluated 2 account score\(s\) at threshold 0\.5; 0 account\(s\) flagged\./.test(n)));
  assert.ok(!res.notes.some((n) => /unavailable/i.test(n)));
});

test('runGym evaluates threshold boundary and expectedAccounts/expectedTrailIds hit rules', () => {
  const res = runGym({
    accounts: baseData.accounts,
    transactions: baseData.transactions,
    scores: { A01: 0.7, A02: 0.69, A99: 0.9 },
    threshold: 0.7,
    expectedAccounts: ['A01'],
  });

  assert.deepEqual(res.detectedByModel.flaggedAccounts, ['A01', 'A99']);
  assert.equal(res.detectedByModel.hit, true);
  assert.ok(res.notes.some((n) => /Model-only detections: A99/.test(n)));

  // Derived endpoint check when expectedAccounts is omitted and expectedTrailIds is supplied
  const txTrailCheck = runGym({
    accounts: baseData.accounts,
    transactions: baseData.transactions,
    scores: { A12: 0.8, A11: 0.9 },
    expectedTrailIds: ['T123'], // A12 -> A11
  });
  assert.equal(txTrailCheck.detectedByModel.hit, true);
});

test('runGym handles empty transaction lists and validates malformed inputs', () => {
  const empty = runGym({
    accounts: [{ id: 'A1', name: 'One', balance: 100 }],
    transactions: [],
  });
  assert.deepEqual(empty.detectedByRules, {
    flaggedAccounts: [],
    trailIds: [],
    flagCount: 0,
    hit: false,
  });
  assert.equal(empty.detectedByModel.hit, false);
  assert.ok(empty.notes.some((n) => /No transactions provided/i.test(n)));

  assert.throws(() => runGym(null), Error);
  assert.throws(() => runGym({ accounts: 'bad', transactions: [] }), Error);
  assert.throws(() => runGym({ accounts: [], transactions: [], threshold: 1.5 }), RangeError);
  assert.throws(() => runGym({ accounts: [], transactions: [], scores: { A1: 2 } }), RangeError);
});

test('cross-module: bankStore snapshot integrates cleanly with runGym', () => {
  bankStore.reset({ clock: () => Date.UTC(2026, 10, 21, 9, 0, 0) });
  const state = bankStore.getState();
  const res = runGym({
    id: 'bank-store-baseline',
    accounts: state.accounts,
    transactions: state.transactions,
    scores: { A01: 0.91, A05: 0.88 },
    expectedAccounts: ['A01', 'A05'],
  });

  assert.equal(res.detectedByRules.hit, true);
  assert.equal(res.detectedByModel.hit, true);
  assert.deepEqual(res.detectedByModel.flaggedAccounts, ['A01', 'A05']);
  bankStore.reset();
});

test('Fraud Gym evasion: Scenario A and B conserve money across accounts and transfers', () => {
  const scA = buildScenarioA({ seed: 101, size: 300 });
  assert.equal(scA.conservation.conserved, true);
  assert.equal(scA.conservation.splitSum, scA.originalTransfer.amount);
  assert.equal(totalSystemBalance(scA.before), totalSystemBalance(scA.after));
  assert.deepEqual(accountNetFlows(scA.before), accountNetFlows(scA.after));

  const scB = buildScenarioB({ seed: 102, size: 300 });
  assert.equal(scB.conservation.conserved, true);
  assert.equal(totalSystemBalance(scB.before), totalSystemBalance(scB.after));
  const netBefore = accountNetFlows(scB.before);
  const netAfter = accountNetFlows(scB.after);
  assert.equal(netAfter[scB.extraAccount.id], 0);
  for (const acc of scB.before.accounts) {
    assert.equal(netAfter[acc.id], netBefore[acc.id], `Net flow changed for ${acc.id}`);
  }
});

test('Fraud Gym evasion: deterministic per seed, matches contract, and never modifies baseline data.json', () => {
  const baselineBefore = fs.readFileSync(new URL('../src/data/data.json', import.meta.url), 'utf8');

  const r1 = runEvasionScenario({ type: 'A', seed: 101, variant: 'before' });
  const r2 = runEvasionScenario({ type: 'A', seed: 101, variant: 'before' });
  assert.deepEqual(r1, r2);
  assert.equal(r1.detectedByRules.hit, true);

  const aAfter = runEvasionScenario({ type: 'A', seed: 101, variant: 'after' });
  assert.equal(aAfter.detectedByRules.hit, false);

  const suite = runGymSuite({ seedsA: [101], seedsB: [102], size: 300 });
  assert.equal(suite.scenarios.length, 2);

  const baselineAfter = fs.readFileSync(new URL('../src/data/data.json', import.meta.url), 'utf8');
  assert.equal(baselineAfter, baselineBefore);
});

test('Fraud Gym: ml/gym-results.json contains before/after recall, precision, and FP delta', () => {
  const results = JSON.parse(fs.readFileSync(new URL('../ml/gym-results.json', import.meta.url)));
  assert.equal(results.scenarios.length, 2);
  for (const s of results.scenarios) {
    assert.ok(s.seeds.every(seed => seed >= 101));
    assert.ok(typeof s.before.rules.recall === 'number');
    assert.ok(typeof s.after.rules.precision === 'number');
    assert.ok(typeof s.delta.rules.fpChange === 'number');
    assert.ok(typeof s.delta.model.fpChange === 'number');
  }
});

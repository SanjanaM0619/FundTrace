import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { accountNetFlows, buildScenarioA, buildScenarioB, runGym, runGymSuite, totalSystemBalance } from '../src/gym.js';

test('Fraud Gym: Scenario A and B conserve money across accounts and transfers', () => {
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

test('Fraud Gym: deterministic for a given seed and does not modify baseline data.json', () => {
  const baselineBefore = fs.readFileSync(new URL('../src/data/data.json', import.meta.url), 'utf8');

  const r1 = runGym({ type: 'A', seed: 101, variant: 'before' });
  const r2 = runGym({ type: 'A', seed: 101, variant: 'before' });
  assert.deepEqual(r1, r2);

  const aAfter = runGym({ type: 'A', seed: 101, variant: 'after' });
  assert.equal(r1.detectedByRules, true);
  assert.equal(aAfter.detectedByRules, false);

  const b1 = runGym({ type: 'B', seed: 102, variant: 'after' });
  const b2 = runGym({ type: 'B', seed: 102, variant: 'after' });
  assert.deepEqual(b1, b2);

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

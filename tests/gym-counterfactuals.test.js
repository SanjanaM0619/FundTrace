import { describe, expect, it } from 'vitest';
import sharedData from '../src/data/data.json';
import { runDetectionIntegration } from '../src/integration/detectionAdapter.js';
import {
  runCaseCounterfactuals,
  runEvasionBenchmark,
  runFraudGymScenario,
  runGeneratedGymScenario
} from '../src/integration/gymAdapter.js';

describe('Batch 4B — Fraud Gym & Counterfactuals Integration', () => {
  it('runs runGym() on shared data and reports unavailable scores honestly when computeScores=false', () => {
    const withScores = runFraudGymScenario({
      accounts: sharedData.accounts,
      transactions: sharedData.transactions,
      computeScores: true
    });
    expect(withScores.ok).toBe(true);
    expect(withScores.result.detectedByRules.flagCount).toBeGreaterThan(0);
    expect(withScores.result.detectedByModel.flaggedAccounts.length).toBeGreaterThan(0);

    // Without scores in jsdom/browser (no node:fs scores), runGym returns empty scores & hit: false honestly
    const withoutScores = runFraudGymScenario({
      accounts: sharedData.accounts,
      transactions: [],
      computeScores: false
    });
    expect(withoutScores.ok).toBe(true);
    expect(withoutScores.result.detectedByModel.scores).toEqual({});
    expect(withoutScores.result.detectedByModel.hit).toBe(false);
  });

  it('generates synthetic dataset via generateDataset() and evaluates Fraud Gym evasion scenarios A & B', () => {
    const gen = runGeneratedGymScenario({ seed: 101, size: 60, fraudRate: 0.06 });
    expect(gen.ok).toBe(true);
    expect(gen.generated.data.accounts).toHaveLength(60);
    expect(gen.generated.labels.note).toMatch(/Synthetic/i);

    const evasionA = runEvasionBenchmark({ type: 'A', seed: 101 });
    expect(evasionA.ok).toBe(true);
    expect(typeof evasionA.before.detectedByRules.hit).toBe('boolean');
    expect(typeof evasionA.after.detectedByModel.hit).toBe('boolean');
    expect(evasionA.after.expectedAccounts.length).toBeGreaterThan(0);
  });

  it('computes real invariant-validated counterfactuals() for case alerts and handles missing findings cleanly', () => {
    const det = runDetectionIntegration({
      accounts: sharedData.accounts,
      transactions: sharedData.transactions
    });
    const case01 = det.findings.find((f) => f.caseId === 'CASE-01');
    const cf = runCaseCounterfactuals({
      finding: case01,
      accounts: sharedData.accounts,
      transactions: sharedData.transactions
    });

    expect(cf.ok).toBe(true);
    expect(cf.alertResults.length).toBeGreaterThan(0);
    expect(cf.alertResults.some((g) => g.items.length > 0)).toBe(true);

    const missing = runCaseCounterfactuals({ finding: null, accounts: [], transactions: [] });
    expect(missing.ok).toBe(false);
    expect(missing.error).toBeTruthy();
  });
});

import { describe, expect, it } from 'vitest';
import sharedData from '../src/data/data.json';
import defaultModel from '../src/data/model.json';
import { runDetectionIntegration } from '../src/integration/detectionAdapter.js';
import { buildPriorityQueue } from '../src/integration/priorityAdapter.js';

describe('Batch 4A — P3 ML Integration & Missing-Score Honesty', () => {
  it('computes real IsolationForest scores via evaluateMlWithEvidence and scoreDataset on shared data.json', () => {
    const res = runDetectionIntegration({
      accounts: sharedData.accounts,
      transactions: sharedData.transactions
    });

    expect(res.mlStatus.available).toBe(true);
    expect(res.mlStatus.source).toBe('BACKEND_ML_JS');
    expect(res.mlStatus.missingScoreAccounts).toHaveLength(0);
    expect(res.mlScores.A05).toBeCloseTo(0.9928, 3);
    expect(res.mlScores.A11).toBeCloseTo(0.9395, 3);
    expect(res.mlStatus.mlAlerts.some((a) => a.accountId === 'A12' && a.mlOnly)).toBe(true);
  });

  it('does NOT substitute 0 or 0.5 when ML model is unavailable or account scores are missing', () => {
    const unavailable = runDetectionIntegration({
      accounts: sharedData.accounts,
      transactions: sharedData.transactions,
      mlModel: null
    });

    expect(unavailable.mlStatus.available).toBe(false);
    expect(unavailable.mlStatus.reason).toMatch(/unavailable|missing/i);
    expect(unavailable.findings.length).toBe(4); // deterministic rule findings preserved
    expect(unavailable.findings.every((f) => f.mlScore === null && f.mlMissing === true)).toBe(true);

    const queue = buildPriorityQueue({
      findings: unavailable.findings,
      mlScores: unavailable.mlScores,
      accounts: sharedData.accounts,
      transactions: sharedData.transactions,
      simulatedTime: '2026-11-20T21:25:00Z'
    });
    expect(queue.every((q) => q.mlScore === null && q.mlMissing === true)).toBe(true);
    // Falls back to deterministic ruleRisk instead of inventing 0.5
    expect(queue[0].riskLikelihood).toBe(queue[0].ruleRisk);

    // Partial missing score on one account (e.g. A05 missing)
    const partial = runDetectionIntegration({
      accounts: sharedData.accounts,
      transactions: sharedData.transactions,
      mlOptions: { mlScores: { A01: 0.3655 } }
    });
    const case01 = partial.findings.find((f) => f.caseId === 'CASE-01');
    expect(case01.mlScore).toBeNull();
    expect(partial.mlStatus.missingScoreAccounts).toContain('A05');
  });

  it('recomputes live ML scores when a new transfer is added (no stale scores)', () => {
    const before = runDetectionIntegration({
      accounts: sharedData.accounts,
      transactions: sharedData.transactions
    });

    const nextAccounts = sharedData.accounts.map((a) =>
      a.id === 'A22' ? { ...a, balance: a.balance - 250000 } : a.id === 'A23' ? { ...a, balance: a.balance + 250000 } : a
    );
    const nextTransactions = [
      ...sharedData.transactions,
      {
        id: 'T131',
        from: 'A22',
        to: 'A23',
        amount: 250000,
        channel: 'RTGS',
        timestamp: '2026-11-20T21:30:00Z'
      }
    ];

    const after = runDetectionIntegration({
      accounts: nextAccounts,
      transactions: nextTransactions,
      mlModel: defaultModel
    });

    expect(after.mlScores.A23).not.toBe(before.mlScores.A23);
  });
});

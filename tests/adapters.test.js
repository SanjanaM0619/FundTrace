import { describe, expect, it } from 'vitest';
import accounts from '../sample_data/accounts.json';
import transactions from '../sample_data/transactions.json';
import scores from '../sample_data/scores.json';
import {
  DEFAULT_DETECTION_CONFIG,
  diffDetectionAlerts,
  runDetectionIntegration
} from '../src/integration/detectionAdapter.js';
import { buildPriorityQueue } from '../src/integration/priorityAdapter.js';
import { getTypologyLabel, maskAccountId } from '../src/utils/typology.js';

describe('Adapters, Priority Queue, Thresholds, Typology Labels & Masking', () => {
  it('sorts priority queue using Priority = Risk Likelihood × Amount at Risk × Urgency and tracks raw risk rank', () => {
    const { findings, mlScores } = runDetectionIntegration({
      accounts,
      transactions,
      config: DEFAULT_DETECTION_CONFIG,
      baselineTxIds: new Set(transactions.map((t) => t.txId)),
      simulatedTime: '2026-12-10T10:00:00Z'
    });

    const queue = buildPriorityQueue({
      findings,
      mlScores,
      accounts,
      transactions,
      simulatedTime: '2026-12-10T10:00:00Z'
    });

    expect(queue.length).toBe(4);
    for (let i = 1; i < queue.length; i += 1) {
      expect(queue[i - 1].priorityScore).toBeGreaterThanOrEqual(queue[i].priorityScore);
    }
    expect(queue[0]).toHaveProperty('rawRiskRank');
    expect(queue[0]).toHaveProperty('priorityRank', 1);
  });

  it('detects genuinely new alerts when a new suspicious transfer is added and updates on threshold changes', () => {
    const baselineIds = new Set(transactions.map((t) => t.txId));
    const before = runDetectionIntegration({
      accounts,
      transactions,
      config: DEFAULT_DETECTION_CONFIG,
      baselineTxIds: baselineIds,
      simulatedTime: '2026-12-10T10:00:00Z'
    });

    const nextTransactions = [
      ...transactions,
      {
        txId: 'TX-0099',
        from: 'ACC-1007',
        to: 'ACC-1005',
        amount: 85000,
        channel: 'RTGS',
        timestamp: '2026-12-10T10:01:00Z'
      }
    ];

    const after = runDetectionIntegration({
      accounts,
      transactions: nextTransactions,
      config: DEFAULT_DETECTION_CONFIG,
      baselineTxIds: baselineIds,
      simulatedTime: '2026-12-10T10:01:00Z'
    });

    const diffs = diffDetectionAlerts(before.findings, after.findings);
    expect(diffs.length).toBeGreaterThan(0);
    expect(diffs[0].firedRules).toContain('PASS_THROUGH_RATIO');

    const tightened = runDetectionIntegration({
      accounts,
      transactions,
      config: { ...DEFAULT_DETECTION_CONFIG, kycMismatchMinAmount: 95000 },
      baselineTxIds: baselineIds,
      simulatedTime: '2026-12-10T10:00:00Z'
    });
    expect(tightened.findings[0].ruleRisk).toBeLessThanOrEqual(before.findings[0].ruleRisk);
  });

  it('maps all 6 typology labels and masks account IDs consistently (S4)', () => {
    expect(getTypologyLabel('CYCLE_LOOP')).toBe('Cycle Loop');
    expect(getTypologyLabel('STRUCTURING_SMURFING')).toBe('Structuring / Smurfing');
    expect(getTypologyLabel('DORMANT_SPIKE')).toBe('Dormant Spike');
    expect(getTypologyLabel('KYC_MISMATCH')).toBe('KYC Mismatch');
    expect(getTypologyLabel('PASS_THROUGH_RATIO')).toBe('Pass-Through Ratio');
    expect(getTypologyLabel('HOP_SPEED')).toBe('Hop Speed');

    expect(maskAccountId('ACC-1002')).toBe('ACC-**02');
    expect(Object.keys(scores).length).toBeGreaterThanOrEqual(8);
  });
});

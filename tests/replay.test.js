import { describe, expect, it } from 'vitest';
import transactions from '../sample_data/transactions.json';
import findings from '../sample_data/detection_results.json';
import { buildTrailSteps, getNextReplayStep } from '../src/utils/trailReplay.js';

describe('Money Trail Pause & Replay', () => {
  it('orders case trail hops chronologically', () => {
    const reversedEdges = [...findings[0].graphEdges].reverse();
    const steps = buildTrailSteps({ edges: reversedEdges, transactions, mode: 'case' });

    expect(steps).toHaveLength(findings[0].graphEdges.length);
    for (let i = 1; i < steps.length; i += 1) {
      expect(Date.parse(steps[i - 1].timestamp)).toBeLessThanOrEqual(Date.parse(steps[i].timestamp));
    }
  });

  it('builds full ledger replay steps and clamps next replay step cleanly', () => {
    const ledgerSteps = buildTrailSteps({ edges: [], transactions, mode: 'ledger' });
    expect(ledgerSteps).toHaveLength(transactions.length);
    expect(ledgerSteps[0].txId).toBe('TX-0001');

    expect(getNextReplayStep(-1, 5)).toBe(0);
    expect(getNextReplayStep(2, 5)).toBe(3);
    expect(getNextReplayStep(4, 5)).toBe(4);
    expect(getNextReplayStep(0, 0)).toBe(-1);
  });
});

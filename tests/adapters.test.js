import { describe, expect, it } from 'vitest';
import sharedData from '../src/data/data.json';
import scores from '../sample_data/scores.json';
import sampleTransactions from '../sample_data/transactions.json';
import sampleAccounts from '../sample_data/accounts.json';
import { envelope as backendEnvelope } from '../src/attribution.js';
import { freezeAt as backendFreezeAt, minFreezeSet as backendMinFreezeSet } from '../src/freeze.js';
import { buildInterbankNotices as backendBuildInterbankNotices } from '../src/interbank.js';
import { buildTimeGraph as backendBuildTimeGraph } from '../src/timegraph.js';
import {
  DEFAULT_DETECTION_CONFIG,
  diffDetectionAlerts,
  runDetectionIntegration
} from '../src/integration/detectionAdapter.js';
import {
  getAttributionEnvelope,
  getMinimumFreezeSet,
  getTimeGraph,
  registerEnvelopeEngine,
  registerFreezeSimulator,
  registerMinFreezeEngine,
  registerTimeGraphEngine,
  runFreezeSimulation
} from '../src/integration/attributionAdapter.js';
import {
  normalizeNotice,
  registerNoticeEngine,
  runInterbankNotices
} from '../src/integration/noticeAdapter.js';
import { generateLienPacket } from '../src/packet.js';
import { buildPriorityQueue } from '../src/integration/priorityAdapter.js';
import { getTypologyLabel, maskAccountId } from '../src/utils/typology.js';

describe('Adapters, Priority Queue, Thresholds, Typology Labels & Masking', () => {
  it('sorts priority queue using Priority = Risk Likelihood × Amount at Risk × Urgency and tracks raw risk rank', () => {
    const { findings, mlScores } = runDetectionIntegration({
      accounts: sharedData.accounts,
      transactions: sharedData.transactions,
      config: DEFAULT_DETECTION_CONFIG
    });

    const queue = buildPriorityQueue({
      findings,
      mlScores,
      accounts: sharedData.accounts,
      transactions: sharedData.transactions,
      simulatedTime: '2026-11-20T21:25:00Z'
    });

    expect(queue.length).toBe(4);
    for (let i = 1; i < queue.length; i += 1) {
      expect(queue[i - 1].priorityScore).toBeGreaterThanOrEqual(queue[i].priorityScore);
    }
    expect(queue[0]).toHaveProperty('rawRiskRank');
    expect(queue[0]).toHaveProperty('priorityRank', 1);
  });

  it('detects genuinely new alerts when a new suspicious transfer is added and updates on threshold changes', () => {
    const before = runDetectionIntegration({
      accounts: sharedData.accounts,
      transactions: sharedData.transactions,
      config: DEFAULT_DETECTION_CONFIG
    });

    const nextTransactions = [
      ...sharedData.transactions,
      {
        id: 'T131',
        from: 'A19',
        to: 'A14',
        amount: 120000,
        channel: 'NEFT',
        timestamp: '2026-11-20T21:30:00Z'
      }
    ];

    const after = runDetectionIntegration({
      accounts: sharedData.accounts,
      transactions: nextTransactions,
      config: DEFAULT_DETECTION_CONFIG
    });

    const diffs = diffDetectionAlerts(before.findings, after.findings);
    expect(diffs.length).toBeGreaterThan(0);
    expect(diffs.some((d) => d.newTxIds.includes('T131'))).toBe(true);

    const tightened = runDetectionIntegration({
      accounts: sharedData.accounts,
      transactions: sharedData.transactions,
      config: { ...DEFAULT_DETECTION_CONFIG, hopSpeedMaxMinutes: 5 }
    });
    const avgBefore = before.findings.reduce((s, f) => s + f.ruleRisk, 0);
    const avgAfter = tightened.findings.reduce((s, f) => s + f.ruleRisk, 0);
    expect(avgAfter).toBeLessThanOrEqual(avgBefore);
  });

  it('maps all 6 typology labels (including detect.js rule strings) and masks account IDs consistently', () => {
    expect(getTypologyLabel('CYCLE_LOOP')).toBe('Cycle Loop');
    expect(getTypologyLabel('Cycle detection')).toBe('Cycle Loop');
    expect(getTypologyLabel('STRUCTURING_SMURFING')).toBe('Structuring / Smurfing');
    expect(getTypologyLabel('Structuring (smurfing)')).toBe('Structuring / Smurfing');
    expect(getTypologyLabel('DORMANT_SPIKE')).toBe('Dormant Spike');
    expect(getTypologyLabel('KYC_MISMATCH')).toBe('KYC Mismatch');
    expect(getTypologyLabel('PASS_THROUGH_RATIO')).toBe('Pass-Through Ratio');
    expect(getTypologyLabel('HOP_SPEED')).toBe('Hop Speed');

    expect(maskAccountId('ACC-1002')).toBe('ACC-**02');
    expect(Object.keys(scores).length).toBeGreaterThanOrEqual(8);
  });

  it('bridges Person 2 freezeAt, minFreezeSet, buildTimeGraph, and buildInterbankNotices contracts cleanly', () => {
    try {
      const mockFreezeAt = (txs, trailIds, frozen) => {
        expect(txs[0].id).toBe('TX-0001');
        expect(trailIds instanceof Set).toBe(true);
        expect(typeof frozen['ACC-1002']).toBe('number');
        return { saved: 92000, inFlight: 0, wronglyBlocked: 0 };
      };
      registerFreezeSimulator(mockFreezeAt);
      const sim = runFreezeSimulation({
        transactions: sampleTransactions,
        trailIds: ['TX-0003'],
        frozen: { 'ACC-1002': '2026-12-10T09:10:00Z' }
      });
      expect(sim).toEqual({ saved: 92000, inFlight: 0, wronglyBlocked: 0 });

      registerMinFreezeEngine((txs, trailIds, nowMs) => {
        expect(typeof nowMs).toBe('number');
        expect(trailIds.has('TX-0003')).toBe(true);
        return { accounts: ['ACC-1002'], cutValue: 92000, unsupported: false, reason: null };
      });
      const minCut = getMinimumFreezeSet(
        'CASE-2026-001',
        sampleAccounts,
        sampleTransactions,
        { evidenceTxIds: ['TX-0003'] },
        { nowMs: '2026-12-10T09:10:00Z' }
      );
      expect(minCut).toEqual({ accounts: ['ACC-1002'], cutValue: 92000, unsupported: false, reason: null });

      registerTimeGraphEngine((txs, trailIds) => ({
        nodes: [{ id: `ACC-1002@${Date.parse(txs[0].timestamp)}` }],
        edges: [{ id: txs[0].id, kind: 'transfer', fraud: trailIds.has(txs[0].id) }]
      }));
      const tg = getTimeGraph(sampleTransactions, ['TX-0001']);
      expect(tg.nodes.length).toBe(1);
      expect(tg.edges[0].fraud).toBe(true);

      registerNoticeEngine((opts) => {
        expect(opts.accounts[0].id).toBe('ACC-1001');
        expect(opts.transactions[0].id).toBe('TX-0001');
        expect(typeof opts.nowMs).toBe('number');
        return {
          caseId: opts.caseId,
          issuedAt: '2026-12-10T10:00:00.000Z',
          totalExposure: 92000,
          totalRecommendedHold: 68000,
          notices: [
            {
              noticeId: 'NTC-CASE-01-ACC-1002',
              accountId: 'ACC-1002',
              accountName: 'Vortex Traders LLP',
              branch: 'Bengaluru Indiranagar',
              bankId: 'MERIDIAN',
              bankName: 'Meridian Simulated Bank',
              action: 'HOLD_REQUEST',
              priority: 'high',
              amount: 92000,
              holdAmount: 68000,
              txIds: ['TX-0003'],
              summary: 'HOLD_REQUEST for ACC-1002: inbound trail exposure 92000.'
            }
          ]
        };
      });

      const noticeBatch = runInterbankNotices({
        accounts: sampleAccounts,
        transactions: sampleTransactions,
        trailIds: ['TX-0003'],
        nowMs: '2026-12-10T10:00:00Z',
        caseId: 'CASE-01'
      });
      expect(noticeBatch.totalExposure).toBe(92000);
      expect(noticeBatch.totalRecommendedHold).toBe(68000);
      expect(noticeBatch.notices[0].fromBank).toBeNull();
      expect(noticeBatch.notices[0].provable).toBeNull();
      expect(noticeBatch.notices[0].holdAmount).toBe(68000);

      const packet = generateLienPacket(normalizeNotice(noticeBatch.notices[0]));
      expect(packet.sendingBank).toBeNull();
      expect(packet.provableAmount).toBeNull();
      expect(packet.holdAmount).toBe(68000);
      expect(packet.maskedAccountId).toBe('ACC-**02');

      registerEnvelopeEngine((ledger, trailIds, accountId, atMs) => {
        expect(typeof atMs).toBe('number');
        return {
          min: 50000,
          max: 90000,
          balance: 120000,
          bands: [{ t: atMs, provable: 50000 }],
          witnessMin: { policy: 'fraudFirst', amount: 50000, steps: [{ id: 'TX-0001' }] },
          witnessMax: { policy: 'libr', amount: 90000, steps: [{ id: 'TX-0001' }, { id: 'TX-0002' }] },
          policies: { fifo: 60000, lifo: 70000, proRata: 65000, libr: 90000, fraudFirst: 50000 }
        };
      });
      const env = getAttributionEnvelope(
        'CASE-EXT',
        sampleAccounts,
        sampleTransactions,
        { accountId: 'ACC-1002', evidenceTxIds: ['TX-0001'] },
        { ledger: { 'ACC-1002': { opening: 0, events: [] } }, simulatedTime: '2026-12-10T10:00:00Z' }
      );
      expect(env.bands).toEqual({ provable: 50000, contested: 40000, unlinked: 30000 });
      expect(env.witnessMin.policy).toBe('fraudFirst');
    } finally {
      registerFreezeSimulator(backendFreezeAt);
      registerMinFreezeEngine(backendMinFreezeSet);
      registerTimeGraphEngine(backendBuildTimeGraph);
      registerNoticeEngine(backendBuildInterbankNotices);
      registerEnvelopeEngine(backendEnvelope);
    }
  });
});

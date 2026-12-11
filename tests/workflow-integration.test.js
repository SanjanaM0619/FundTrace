import { describe, expect, it } from 'vitest';
import { createBankStore } from '../src/bankStore.js';
import { verifyAuditLog } from '../src/audit.js';
import {
  getAttributionEnvelope,
  getMinimumFreezeSet,
  getTimeGraph,
  runFreezeSimulation
} from '../src/integration/attributionAdapter.js';
import { runDetectionIntegration } from '../src/integration/detectionAdapter.js';
import { runInterbankNotices } from '../src/integration/noticeAdapter.js';
import { buildPriorityQueue } from '../src/integration/priorityAdapter.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k)
  };
}

describe('End-to-End Integration Workflow (Real Shared data.json + Person 1 + Person 2 Engines)', () => {
  it('runs detection -> attribution -> minFreezeSet -> freezeAt -> buildInterbankNotices -> simulated hold', async () => {
    const store = createBankStore({
      storage: createMemoryStorage(),
      storageKey: 'e2e_workflow',
      enableBroadcast: false
    });

    const state0 = store.getState();
    expect(state0.accounts).toHaveLength(28);
    expect(state0.transactions).toHaveLength(130);

    // 1. Detection (src/detect.js via detectionAdapter)
    const det = runDetectionIntegration({
      accounts: state0.accounts,
      transactions: state0.transactions,
      config: state0.thresholdConfig
    });
    expect(det.source).toBe('BACKEND_DETECT_JS');
    expect(det.findings.length).toBe(4);

    // 2. TimeGraph (src/timegraph.js via attributionAdapter)
    const cycleCase = det.findings.find((f) => f.caseId === 'CASE-02');
    expect(cycleCase).toBeTruthy();
    const graph = getTimeGraph(state0.transactions, cycleCase.trailIds);
    expect(graph.nodes.length).toBeGreaterThan(0);
    expect(graph.edges.some((e) => e.kind === 'transfer' && e.fraud)).toBe(true);

    // 3. Attribution Envelope (src/attribution.js via attributionAdapter)
    const env = getAttributionEnvelope('CASE-02', state0.accounts, state0.transactions, cycleCase, {
      simulatedTime: state0.simulatedTime
    });
    expect(env.min).toBeGreaterThanOrEqual(0);
    expect(env.max).toBeGreaterThanOrEqual(env.min);
    expect(env.bands.provable).toBe(env.min);
    expect(env.bands.contested).toBe(env.max - env.min);

    // 4. Priority Queue (priorityAdapter)
    const queue = buildPriorityQueue({
      findings: det.findings,
      mlScores: det.mlScores,
      accounts: state0.accounts,
      transactions: state0.transactions,
      simulatedTime: state0.simulatedTime
    });
    expect(queue).toHaveLength(4);
    expect(queue[0].priorityScore).toBeGreaterThanOrEqual(queue[1].priorityScore);

    // 5. Minimum Freeze Set (src/freeze.js -> minFreezeSet)
    const minCut = getMinimumFreezeSet('CASE-02', state0.accounts, state0.transactions, cycleCase);
    expect(minCut.unsupported).toBe(false);
    expect(minCut.accounts.length).toBeGreaterThan(0);
    expect(minCut.cutValue).toBeGreaterThan(0);

    // 6. Freeze Simulation (src/freeze.js -> freezeAt)
    const earliestCutMs = Math.min(
      ...state0.transactions
        .filter((t) => cycleCase.trailIds.has(t.txId))
        .map((t) => Date.parse(t.timestamp))
    );
    const frozen = Object.fromEntries(minCut.accounts.map((accId) => [accId, earliestCutMs]));
    const sim = runFreezeSimulation({
      transactions: state0.transactions,
      trailIds: cycleCase.trailIds,
      frozen
    });
    expect(sim.saved).toBeGreaterThan(0);
    expect(sim.inFlight).toBe(0);

    // 7. Inter-Bank Notices (src/interbank.js -> buildInterbankNotices)
    const noticeBatch = runInterbankNotices({
      accounts: state0.accounts,
      transactions: state0.transactions,
      trailIds: cycleCase.globalTrailIds,
      holds: cycleCase.holds,
      frozen: {},
      nowMs: state0.simulatedTime
    });
    expect(noticeBatch.notices.length).toBeGreaterThan(0);

    // 8. Simulated Hold via bankStore & audit verification
    const targetNotice = state0.notices.find((n) => n.accountId === 'A05') || state0.notices[0];
    const holdResult = store.respondToNotice({
      noticeId: targetNotice.noticeId,
      action: 'SIMULATED_HOLD',
      actingBank: targetNotice.branch || 'Hosanagara',
      note: 'End-to-end integration test hold'
    });
    expect(holdResult.status).toBe('SIMULATED_HOLD');

    const heldAccount = store.getState().accounts.find((a) => a.accountId === targetNotice.accountId);
    expect(heldAccount.status).toBe('SIMULATED_HOLD');
    // Subsequent transfer out of held account is blocked by bankStore
    const blockedTransfer = store.submitTransfer({
      from: targetNotice.accountId,
      to: 'A02',
      amount: 1000,
      channel: 'UPI'
    });
    expect(blockedTransfer.ok).toBe(false);

    await store.flushAuditQueue();
    const auditVerification = await verifyAuditLog(store.getState().auditLog);
    expect(auditVerification.valid).toBe(true);
  });
});

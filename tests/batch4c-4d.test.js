import { describe, expect, it } from 'vitest';
import sharedData from '../src/data/data.json';
import { createBankStore } from '../src/bankStore.js';
import { DEFAULT_DETECTION_CONFIG, runDetectionIntegration } from '../src/integration/detectionAdapter.js';
import { fetchFollowUpNotices } from '../src/integration/noticeAdapter.js';
import { maskAccountId } from '../src/utils/typology.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k)
  };
}

describe('Batch 4C & 4D — Bug Fixes & BankStore Compatibility', () => {
  it('masks 3-character account IDs distinguishably (A01, A02, A28)', () => {
    expect(maskAccountId('A01')).toBe('*01');
    expect(maskAccountId('A02')).toBe('*02');
    expect(maskAccountId('A28')).toBe('*28');
    expect(new Set([maskAccountId('A01'), maskAccountId('A02'), maskAccountId('A28')]).size).toBe(3);
    expect(maskAccountId('ACC-1002')).toBe('ACC-**02');
  });

  it('builds follow-up notices safely with full context and never throws TypeError on incomplete context', () => {
    expect(() => fetchFollowUpNotices({ notices: [], actingBank: 'Hosanagara' })).not.toThrow();
    expect(fetchFollowUpNotices({ notices: [], actingBank: 'Hosanagara' })).toEqual([]);

    const store = createBankStore({
      storage: createMemoryStorage(),
      storageKey: 'test_followup',
      enableBroadcast: false
    });
    const state = store.getState();
    const det = runDetectionIntegration({ accounts: state.accounts, transactions: state.transactions });
    const followUps = fetchFollowUpNotices({
      accounts: state.accounts,
      transactions: state.transactions,
      trailIds: det.mlStatus.ruleTrailIds,
      holds: det.findings.flatMap((f) => f.holds || []),
      frozen: state.frozenAccounts,
      nowMs: state.simulatedTime,
      notices: state.notices,
      actingBank: 'Hosanagara'
    });

    expect(followUps.length).toBeGreaterThan(0);
    expect(followUps[0].parentNoticeId).toBeTruthy();
  });

  it('reflects supported detect.js CONFIG parameters (hopSpeedMaxMinutes, hopMaxBonus)', () => {
    const base = runDetectionIntegration({
      accounts: sharedData.accounts,
      transactions: sharedData.transactions,
      config: DEFAULT_DETECTION_CONFIG
    });
    const zeroBonus = runDetectionIntegration({
      accounts: sharedData.accounts,
      transactions: sharedData.transactions,
      config: { hopSpeedMaxMinutes: 5, hopMaxBonus: 0 }
    });

    const baseCase02 = base.findings.find((f) => f.caseId === 'CASE-02');
    const zeroCase02 = zeroBonus.findings.find((f) => f.caseId === 'CASE-02');
    expect(zeroCase02.ruleRisk).toBeLessThan(baseCase02.ruleRisk);
  });

  it('distinguishes dashboard SIMULATED_HOLD from real P2 frozen status and supports P2 reset(initialState)', () => {
    const store = createBankStore({
      storage: createMemoryStorage(),
      storageKey: 'test_hold_vs_freeze',
      enableBroadcast: false
    });
    const firstNotice = store.getState().notices[0];

    // 1. Place dashboard SIMULATED_HOLD
    store.respondToNotice({
      noticeId: firstNotice.noticeId,
      action: 'SIMULATED_HOLD',
      actingBank: firstNotice.branch || 'Hosanagara',
      note: 'Demo hold'
    });

    const afterSimHold = store.getState();
    const simAcc = afterSimHold.accounts.find((a) => a.accountId === firstNotice.accountId);
    const simNotice = afterSimHold.notices.find((n) => n.noticeId === firstNotice.noticeId);

    expect(simAcc.status).toBe('SIMULATED_HOLD');
    expect(simAcc.simulatedHold).toBe(true);
    expect(Object.keys(afterSimHold.frozenAccounts)).toHaveLength(0);
    expect(simNotice.frozenAtMs).toBeNull(); // NOT misrepresented as a P2 engine freeze!
    expect(simNotice.simulatedHoldAtMs).not.toBeNull();

    const blockedBySim = store.submitTransfer({
      from: firstNotice.accountId,
      to: 'A02',
      amount: 1000,
      channel: 'UPI'
    });
    expect(blockedBySim.ok).toBe(false);
    expect(blockedBySim.reason).toMatch(/simulated dashboard hold/i);

    // 2. Apply explicit P2 engine freeze on A02
    store.applyEngineFreeze('A02');
    const afterP2Freeze = store.getState();
    const frozenNotice = afterP2Freeze.notices.find((n) => n.accountId === 'A02');
    expect(afterP2Freeze.accounts.find((a) => a.accountId === 'A02').status).toBe('frozen');
    expect(frozenNotice.frozenAtMs).not.toBeNull();
    expect(frozenNotice.action).toBe('FREEZE_AND_HOLD');
    expect(frozenNotice.status).toBe('ENGINE_FROZEN');
    expect(frozenNotice.status).not.toBe('SIMULATED_HOLD');

    const blockedByP2 = store.submitTransfer({ from: 'A02', to: 'A03', amount: 1000, channel: 'UPI' });
    expect(blockedByP2.ok).toBe(false);
    expect(blockedByP2.reason).toMatch(/P2 engine freeze/i);

    // 3. P2-compatible reset(initialState)
    const custom = store.reset({
      accounts: [
        { id: 'X1', name: 'One', balance: 5000, status: 'active' },
        { id: 'X2', name: 'Two', balance: 1000, status: 'active' }
      ],
      transactions: []
    });
    expect(custom.accounts).toHaveLength(2);
    expect(custom.totalSystemMoney).toBe(6000);
  });
});

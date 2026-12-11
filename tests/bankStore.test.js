import { beforeEach, describe, expect, it } from 'vitest';
import { createBankStore } from '../src/bankStore.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k)
  };
}

describe('bankStore (Shared data.json + BroadcastChannel + Inter-Bank Inbox)', () => {
  let store;

  beforeEach(() => {
    store = createBankStore({
      storage: createMemoryStorage(),
      storageKey: 'test_store',
      enableBroadcast: false
    });
  });

  it('executes valid transfer, updates both accounts, appends ledger, and conserves total money', async () => {
    const before = store.getState();
    const initialTotal = before.totalSystemMoney;
    const senderBefore = before.accounts.find((a) => a.accountId === 'A01').balance;
    const receiverBefore = before.accounts.find((a) => a.accountId === 'A02').balance;

    const result = store.submitTransfer({
      from: 'A01',
      to: 'A02',
      amount: 10000,
      channel: 'IMPS'
    });

    expect(result.ok).toBe(true);
    expect(result.tx.txId).toBe('T131');
    expect(result.tx.amount).toBe(10000);

    const after = store.getState();
    const senderAfter = after.accounts.find((a) => a.accountId === 'A01').balance;
    const receiverAfter = after.accounts.find((a) => a.accountId === 'A02').balance;

    expect(senderAfter).toBe(senderBefore - 10000);
    expect(receiverAfter).toBe(receiverBefore + 10000);
    expect(after.totalSystemMoney).toBe(initialTotal);
    expect(after.transactions.length).toBe(before.transactions.length + 1);

    await store.flushAuditQueue();
    expect(store.getState().auditLog.length).toBe(1);
  });

  it('rejects invalid amounts, unknown accounts, self-transfers, unsupported channels, and overdrafts', () => {
    const initialTotal = store.getState().totalSystemMoney;
    const initialTxCount = store.getState().transactions.length;

    expect(store.submitTransfer({ from: 'A01', to: 'A02', amount: 0, channel: 'UPI' }).ok).toBe(false);
    expect(store.submitTransfer({ from: 'A01', to: 'A02', amount: -500, channel: 'UPI' }).ok).toBe(false);
    expect(store.submitTransfer({ from: 'A999', to: 'A02', amount: 100, channel: 'UPI' }).ok).toBe(false);
    expect(store.submitTransfer({ from: 'A01', to: 'A999', amount: 100, channel: 'UPI' }).ok).toBe(false);
    expect(store.submitTransfer({ from: 'A01', to: 'A01', amount: 100, channel: 'UPI' }).ok).toBe(false);
    expect(store.submitTransfer({ from: 'A01', to: 'A02', amount: 100, channel: 'WIRE' }).ok).toBe(false);
    expect(
      store.submitTransfer({ from: 'A01', to: 'A02', amount: 99999999, channel: 'RTGS' }).ok
    ).toBe(false);

    const after = store.getState();
    expect(after.transactions.length).toBe(initialTxCount);
    expect(after.totalSystemMoney).toBe(initialTotal);
  });

  it('notifies subscribers and restores original data on resetDemo()', () => {
    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications += 1;
    });

    const originalCount = store.getState().transactions.length;
    store.submitTransfer({ from: 'A01', to: 'A02', amount: 5000, channel: 'UPI' });
    expect(notifications).toBeGreaterThan(0);
    expect(store.getState().transactions.length).toBe(originalCount + 1);

    const resetState = store.resetDemo();
    expect(resetState.transactions.length).toBe(originalCount);
    unsubscribe();
  });

  it('synchronizes two browser windows via BroadcastChannel', () => {
    const listeners = new Set();
    class MockBroadcastChannel {
      constructor(name) {
        this.name = name;
        this.onmessage = null;
        listeners.add(this);
      }
      postMessage(data) {
        for (const peer of listeners) {
          if (peer !== this && peer.name === this.name && typeof peer.onmessage === 'function') {
            peer.onmessage({ data });
          }
        }
      }
      close() {
        listeners.delete(this);
      }
    }

    const originalBC = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = MockBroadcastChannel;

    try {
      const customerWindow = createBankStore({
        storage: createMemoryStorage(),
        storageKey: 'win1',
        enableBroadcast: true
      });
      const investigatorWindow = createBankStore({
        storage: createMemoryStorage(),
        storageKey: 'win2',
        enableBroadcast: true
      });

      const res = customerWindow.submitTransfer({
        from: 'A01',
        to: 'A02',
        amount: 12500,
        channel: 'NEFT'
      });

      expect(res.ok).toBe(true);
      const syncedTxs = investigatorWindow.getState().transactions;
      expect(syncedTxs.some((t) => t.txId === res.tx.txId)).toBe(true);

      customerWindow.close();
      investigatorWindow.close();
    } finally {
      globalThis.BroadcastChannel = originalBC;
    }
  });

  it('records Bank Inbox responses (Acknowledge, Request Info, Simulated Hold) on real notices', async () => {
    const firstNotice = store.getState().notices[0];
    expect(firstNotice).toBeTruthy();

    const updated = store.respondToNotice({
      noticeId: firstNotice.noticeId,
      action: 'SIMULATED_HOLD',
      actingBank: firstNotice.branch || 'Hosanagara',
      note: 'Hold placed via integration workflow'
    });

    expect(updated.status).toBe('SIMULATED_HOLD');
    expect(updated.responses.length).toBe(1);
    const acc = store.getState().accounts.find((a) => a.accountId === firstNotice.accountId);
    expect(acc.status).toBe('SIMULATED_HOLD');

    await store.flushAuditQueue();
    const lastAudit = store.getState().auditLog.at(-1);
    expect(lastAudit.action).toBe('SIMULATED_HOLD_PLACED');
  });
});

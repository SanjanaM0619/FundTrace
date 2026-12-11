import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bankStore } from '../src/bankStore.js';

const baseData = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url), 'utf8'));

test('bankStore.js exports bankStore with contract methods and signatures', () => {
  assert.equal(typeof bankStore, 'object');
  assert.notEqual(bankStore, null);
  assert.equal(typeof bankStore.getState, 'function');
  assert.equal(bankStore.getState.length, 0);
  assert.equal(typeof bankStore.submitTransfer, 'function');
  assert.equal(bankStore.submitTransfer.length, 1);
  assert.equal(typeof bankStore.subscribe, 'function');
  assert.equal(bankStore.subscribe.length, 1);
  assert.equal(typeof bankStore.reset, 'function');
  assert.equal(bankStore.reset.length, 1);
});

test('bankStore initializes from data.json and returns defensive snapshots', () => {
  bankStore.reset();
  const s1 = bankStore.getState();
  assert.equal(s1.accounts.length, baseData.accounts.length);
  assert.equal(s1.transactions.length, baseData.transactions.length);

  // Mutating returned snapshot must not affect internal store state
  s1.accounts[0].balance = -999999;
  s1.transactions.push({ id: 'FAKE' });
  const s2 = bankStore.getState();
  assert.equal(s2.accounts[0].balance, baseData.accounts[0].balance);
  assert.equal(s2.transactions.length, baseData.transactions.length);
});

test('bankStore.submitTransfer validates, updates balances, assigns monotonic UTC timestamps and unique IDs', () => {
  const fixedMs = Date.UTC(2026, 10, 21, 9, 0, 0);
  bankStore.reset({ clock: () => fixedMs });

  const before = bankStore.getState();
  const a01Before = before.accounts.find((a) => a.id === 'A01').balance;
  const a02Before = before.accounts.find((a) => a.id === 'A02').balance;

  const r1 = bankStore.submitTransfer({ from: 'A01', to: 'A02', amount: 5000, channel: 'UPI' });
  assert.equal(r1.ok, true);
  assert.equal(r1.reason, null);
  assert.equal(r1.tx.id, 'T131');
  assert.equal(r1.tx.status, 'settled');
  assert.equal(r1.tx.timestamp, new Date(fixedMs).toISOString());

  // Second transfer under the SAME fixed clock must still strictly advance timestamp by +1ms
  const r2 = bankStore.submitTransfer({ from: 'A01', to: 'A02', amount: 1000, channel: 'IMPS' });
  assert.equal(r2.ok, true);
  assert.equal(r2.tx.id, 'T132');
  assert.equal(Date.parse(r2.tx.timestamp), fixedMs + 1);

  const after = bankStore.getState();
  assert.equal(after.transactions.length, baseData.transactions.length + 2);
  assert.equal(after.accounts.find((a) => a.id === 'A01').balance, a01Before - 6000);
  assert.equal(after.accounts.find((a) => a.id === 'A02').balance, a02Before + 6000);
});

test('bankStore.submitTransfer generates collision-safe IDs even with pre-existing T131', () => {
  const customTxs = [
    ...baseData.transactions,
    { id: 'T131', from: 'A01', to: 'A02', amount: 100, timestamp: '2026-11-20T23:00:00.000Z', channel: 'UPI', status: 'settled' },
  ];
  bankStore.reset({
    accounts: baseData.accounts,
    transactions: customTxs,
    clock: () => Date.UTC(2026, 10, 21, 10, 0, 0),
  });
  const r = bankStore.submitTransfer({ from: 'A01', to: 'A02', amount: 250, channel: 'NEFT' });
  assert.equal(r.ok, true);
  assert.equal(r.tx.id, 'T132');
});

test('bankStore.submitTransfer rejects invalid transfers without mutating state or notifying subscribers', () => {
  bankStore.reset({
    accounts: [
      { id: 'A1', name: 'Sender', balance: 500, status: 'active', lastActiveDate: '2026-11-20' },
      { id: 'A2', name: 'Receiver', balance: 100, status: 'active', lastActiveDate: '2026-11-20' },
      { id: 'A3', name: 'Frozen', balance: 1000, status: 'frozen', lastActiveDate: '2026-11-20' },
    ],
    transactions: [],
    clock: () => Date.UTC(2026, 10, 20, 12, 0, 0),
  });

  let notifications = 0;
  const unsub = bankStore.subscribe(() => {
    notifications += 1;
  });

  const badCases = [
    null,
    { from: 'A1', to: 'A1', amount: 50, channel: 'UPI' },
    { from: 'A1', to: 'A2', amount: 600, channel: 'UPI' },
    { from: 'A3', to: 'A2', amount: 100, channel: 'RTGS' },
    { from: 'A1', to: 'A2', amount: 0, channel: 'UPI' },
    { from: 'A1', to: 'A2', amount: -10, channel: 'UPI' },
    { from: 'A1', to: 'A2', amount: 50, channel: 'CASH' },
    { from: 'MISSING', to: 'A2', amount: 50, channel: 'UPI' },
  ];

  for (const payload of badCases) {
    const res = bankStore.submitTransfer(payload);
    assert.equal(res.ok, false);
    assert.equal(res.tx, null);
    assert.equal(typeof res.reason, 'string');
  }

  assert.equal(notifications, 0);
  const state = bankStore.getState();
  assert.equal(state.transactions.length, 0);
  assert.equal(state.accounts.find((a) => a.id === 'A1').balance, 500);
  unsub();
});

test('bankStore.subscribe notifies on transfer and reset, and unsubscribe stops notifications', () => {
  bankStore.reset({ clock: () => Date.UTC(2026, 10, 21, 8, 0, 0) });
  const events = [];
  const unsub = bankStore.subscribe((st) => events.push(st.transactions.length));

  bankStore.submitTransfer({ from: 'A01', to: 'A02', amount: 100, channel: 'UPI' });
  assert.deepEqual(events, [baseData.transactions.length + 1]);

  unsub();
  bankStore.submitTransfer({ from: 'A01', to: 'A02', amount: 100, channel: 'UPI' });
  assert.deepEqual(events, [baseData.transactions.length + 1]);

  const eventsAfterResub = [];
  const unsub2 = bankStore.subscribe((st) => eventsAfterResub.push(st.transactions.length));
  bankStore.reset();
  assert.deepEqual(eventsAfterResub, [baseData.transactions.length]);
  unsub2();
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { detect, ledgerFor } from '../src/detect.js';

const acc = (id, overrides = {}) => ({
  id,
  name: id,
  branch: 'Mysuru Main',
  declaredMonthlyIncome: 100000,
  balance: 500000,
  lastActiveDate: '2026-11-20',
  status: 'active',
  ...overrides,
});

test('detect() sorts transactions by timestamp then transaction ID', () => {
  const ts = '2026-11-20T10:00:00.000Z';
  const accounts = [acc('A01'), acc('A02'), acc('A03')];
  const txReversed = [
    { id: 'T003', from: 'A02', to: 'A03', amount: 150000, timestamp: ts, channel: 'IMPS' },
    { id: 'T001', from: 'A01', to: 'A02', amount: 150000, timestamp: ts, channel: 'IMPS' },
    { id: 'T002', from: 'A01', to: 'A03', amount: 150000, timestamp: ts, channel: 'IMPS' },
  ];
  const txOrdered = [txReversed[1], txReversed[2], txReversed[0]];

  const r1 = detect({ accounts, transactions: txReversed });
  const r2 = detect({ accounts, transactions: txOrdered });

  assert.deepEqual(r1.tx.map(t => t.id), ['T001', 'T002', 'T003']);
  assert.deepEqual(r2.tx.map(t => t.id), ['T001', 'T002', 'T003']);
  assert.deepEqual(r1.flags, r2.flags);
});

test('detect() dormant spike sorts combined in/out transactions by timestamp then ID', () => {
  const ts = '2026-11-20T14:00:00.000Z';
  const accounts = [
    acc('A11', { lastActiveDate: '2026-04-20', status: 'dormant' }),
    acc('A12'),
    acc('A13'),
  ];
  const txA = [
    { id: 'T002', from: 'A11', to: 'A13', amount: 250000, timestamp: ts, channel: 'RTGS' },
    { id: 'T001', from: 'A12', to: 'A11', amount: 300000, timestamp: ts, channel: 'RTGS' },
  ];
  const txB = [txA[1], txA[0]];

  const rA = detect({ accounts, transactions: txA });
  const rB = detect({ accounts, transactions: txB });

  assert.deepEqual(rA.flags, rB.flags);
  assert.equal(rA.flags.some(f => f.rule === 'Dormant spike'), true);
});

test('ledgerFor() keeps credits before debits on equal timestamps and tie-breaks by ID', () => {
  const ts = '2026-11-20T10:00:00.000Z';
  const txs = [
    { id: 'T004', from: 'A01', to: 'A03', amount: 50, timestamp: ts, channel: 'UPI' },
    { id: 'T002', from: 'A02', to: 'A01', amount: 200, timestamp: ts, channel: 'UPI' },
    { id: 'T003', from: 'A01', to: 'A04', amount: 25, timestamp: ts, channel: 'UPI' },
    { id: 'T001', from: 'A05', to: 'A01', amount: 100, timestamp: ts, channel: 'UPI' },
  ];

  const L = ledgerFor('A01', 225, txs, new Set(['T001', 'T002']));
  assert.deepEqual(L.events.map(e => e.id), ['T001', 'T002', 'T003', 'T004']);
});

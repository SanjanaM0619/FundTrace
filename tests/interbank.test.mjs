import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { detect } from '../src/detect.js';
import { bankStore } from '../src/bankStore.js';
import { freezeAt } from '../src/freeze.js';
import { buildInterbankNotices } from '../src/interbank.js';

const at = (h, m = 0) => `2026-11-20T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`;
const ms = (h, m = 0) => Date.parse(at(h, m));

test('interbank.js exports buildInterbankNotices with contract signature', () => {
  assert.equal(typeof buildInterbankNotices, 'function');
  assert.equal(buildInterbankNotices.length, 1);
});

test('buildInterbankNotices handles empty transactions and omitted nowMs deterministically', () => {
  const res = buildInterbankNotices({
    accounts: [],
    transactions: [],
    trailIds: new Set(),
  });
  assert.deepEqual(res, {
    caseId: null,
    issuedAt: null,
    totalExposure: 0,
    totalRecommendedHold: 0,
    notices: [],
  });

  const withNow = buildInterbankNotices({
    accounts: [],
    transactions: [],
    trailIds: [],
    nowMs: ms(10, 0),
    caseId: 'CASE-01',
  });
  assert.deepEqual(withNow, {
    caseId: 'CASE-01',
    issuedAt: at(10, 0),
    totalExposure: 0,
    totalRecommendedHold: 0,
    notices: [],
  });
});

test('buildInterbankNotices covers all 4 mutually exclusive actions, mixed/missing holds, bank identity, and sorting', () => {
  const accounts = [
    { id: 'A1', name: 'Frozen Separable', branch: 'Mysuru Main', balance: 300000, status: 'active' },
    { id: 'A2', name: 'Hold Request', branch: 'Bantwal', balance: 120000, status: 'active', bankId: 'BNK2', bankName: 'Partner Bank' },
    { id: 'A3', name: 'Mixed Account', branch: 'Shivamogga', balance: 600000, status: 'active' },
    { id: 'A4', name: 'Zero Balance Alert', branch: 'Hosanagara', balance: 0, status: 'active' },
    { id: 'A5', name: 'Missing Hold Info', branch: 'Mangaluru Central', balance: 80000, status: 'active' },
    { id: 'SRC', name: 'Source', branch: 'Hosanagara', balance: 1000000, status: 'active' },
  ];

  const txs = [
    { id: 'T1', from: 'SRC', to: 'A1', amount: 400000, timestamp: at(9, 0), channel: 'RTGS' },
    { id: 'T2', from: 'SRC', to: 'A2', amount: 150000, timestamp: at(9, 10), channel: 'NEFT' },
    { id: 'T3', from: 'SRC', to: 'A3', amount: 250000, timestamp: at(9, 20), channel: 'IMPS' },
    { id: 'T4', from: 'SRC', to: 'A4', amount: 50000, timestamp: at(9, 30), channel: 'UPI' },
    { id: 'T5', from: 'SRC', to: 'A5', amount: 60000, timestamp: at(9, 40), channel: 'UPI' },
    { id: 'T6', from: 'SRC', to: 'A4', amount: 10000, timestamp: at(9, 45), channel: 'UPI', status: 'rejected' }, // excluded
    { id: 'T7', from: 'A1', to: 'A1', amount: 10000, timestamp: at(9, 50), channel: 'UPI' }, // self-transfer excluded
  ];

  const holds = [
    { id: 'A1', mixed: false, hold: 400000 }, // clamped to balance 300000
    { id: 'A2', mixed: false, hold: 100000 },
    { id: 'A3', mixed: true, hold: 0 },
    { id: 'A4', mixed: false, hold: 0 },
    // A5 intentionally omitted from holds
  ];

  const res = buildInterbankNotices({
    accounts,
    transactions: txs,
    trailIds: new Set(['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']),
    holds,
    frozen: { A1: ms(9, 0), A2: ms(12, 0) }, // A2 freeze is in the future relative to 10:00
    nowMs: ms(10, 0),
    caseId: 'CASE-09',
  });

  assert.equal(res.caseId, 'CASE-09');
  assert.equal(res.issuedAt, at(10, 0));
  assert.equal(res.totalExposure, 400000 + 150000 + 250000 + 50000 + 60000);
  assert.equal(res.totalRecommendedHold, 300000 + 100000);

  const byId = Object.fromEntries(res.notices.map((n) => [n.accountId, n]));

  // A1: FREEZE_AND_HOLD, high priority, hold clamped at balance 300k, null bankId/bankName
  assert.equal(byId.A1.noticeId, 'NTC-CASE-09-A1');
  assert.equal(byId.A1.action, 'FREEZE_AND_HOLD');
  assert.equal(byId.A1.priority, 'high');
  assert.equal(byId.A1.holdAmount, 300000);
  assert.equal(byId.A1.bankId, null);
  assert.equal(byId.A1.bankName, null);
  assert.equal(byId.A1.branch, 'Mysuru Main');

  // A3: mixed -> ACCOUNT_LEVEL_REVIEW, holdAmount: null, reviewRequired: true, high priority (>=200k review)
  assert.equal(byId.A3.action, 'ACCOUNT_LEVEL_REVIEW');
  assert.equal(byId.A3.priority, 'high');
  assert.equal(byId.A3.holdAmount, null);
  assert.equal(byId.A3.mixed, true);
  assert.equal(byId.A3.reviewRequired, true);

  // A2: future freeze ignored -> HOLD_REQUEST, med priority, preserves provided bankId/bankName
  assert.equal(byId.A2.action, 'HOLD_REQUEST');
  assert.equal(byId.A2.priority, 'med');
  assert.equal(byId.A2.holdAmount, 100000);
  assert.equal(byId.A2.frozenAtMs, null);
  assert.equal(byId.A2.bankId, 'BNK2');
  assert.equal(byId.A2.bankName, 'Partner Bank');

  // A5: missing from holds -> ACCOUNT_LEVEL_REVIEW, holdAmount: null, med priority
  assert.equal(byId.A5.action, 'ACCOUNT_LEVEL_REVIEW');
  assert.equal(byId.A5.priority, 'med');
  assert.equal(byId.A5.holdAmount, null);
  assert.equal(byId.A5.mixed, false);
  assert.equal(byId.A5.reviewRequired, true);

  // A4: holdAmount === 0 -> ALERT_ONLY, low priority (< 100k)
  assert.equal(byId.A4.action, 'ALERT_ONLY');
  assert.equal(byId.A4.priority, 'low');
  assert.equal(byId.A4.holdAmount, 0);

  // Sorting order: high (A1 400k, A3 250k) -> med (A2 150k, A5 60k) -> low (A4 50k)
  assert.deepEqual(
    res.notices.map((n) => n.accountId),
    ['A1', 'A3', 'A2', 'A5', 'A4']
  );
});

test('buildInterbankNotices validates inputs and works cleanly on data.json + detect()', () => {
  const data = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url), 'utf8'));
  const R = detect(data);
  const res = buildInterbankNotices({
    accounts: data.accounts,
    transactions: data.transactions,
    trailIds: R.trailIds,
    holds: R.holds,
  });

  assert.equal(res.issuedAt, data.transactions[data.transactions.length - 1].timestamp);
  assert.equal(res.totalRecommendedHold, 3619664);
  for (const n of res.notices) {
    assert.equal(n.bankId, null);
    assert.equal(n.bankName, null);
    if (n.mixed) assert.equal(n.holdAmount, null);
  }

  assert.throws(() => buildInterbankNotices({ accounts: null, transactions: [], trailIds: [] }), TypeError);
  assert.throws(() => buildInterbankNotices({ accounts: [], transactions: [], trailIds: 'bad' }), TypeError);
  assert.throws(() => buildInterbankNotices({ accounts: [], transactions: [], trailIds: [], nowMs: NaN }), TypeError);
  assert.throws(
    () => buildInterbankNotices({ accounts: [], transactions: [], trailIds: [], frozen: { A1: 'bad' } }),
    TypeError
  );
  assert.throws(
    () =>
      buildInterbankNotices({
        accounts: [{ id: 'A1', name: 'One', balance: 100 }],
        transactions: [{ id: 'T1', from: 'A1', to: 'UNKNOWN', amount: 50, timestamp: at(9, 0), channel: 'UPI' }],
        trailIds: ['T1'],
      }),
    /Unknown destination account/
  );
});

test('cross-module: bankStore -> detect() -> freezeAt() -> buildInterbankNotices() integration', () => {
  const fixedMs = Date.UTC(2026, 10, 20, 15, 0, 0);
  bankStore.reset({ clock: () => fixedMs });
  const txRes = bankStore.submitTransfer({ from: 'A12', to: 'A13', amount: 50000, channel: 'NEFT' });
  assert.equal(txRes.ok, true);

  const state = bankStore.getState();
  const R = detect(state);
  const frozen = { A11: ms(14, 0), A05: ms(10, 10) };
  const sim = freezeAt(state.transactions, R.trailIds, frozen);
  assert.ok(sim.saved > 0);

  const noticesRes = buildInterbankNotices({
    accounts: state.accounts,
    transactions: state.transactions,
    trailIds: R.trailIds,
    holds: R.holds,
    frozen,
    nowMs: fixedMs,
  });

  const a11Notice = noticesRes.notices.find((n) => n.accountId === 'A11');
  assert.equal(a11Notice.action, 'FREEZE_AND_HOLD');
  assert.equal(a11Notice.frozenAtMs, ms(14, 0));
  for (const n of noticesRes.notices) {
    if (n.holdAmount !== null) {
      const acc = state.accounts.find((a) => a.id === n.accountId);
      assert.ok(n.holdAmount >= 0 && n.holdAmount <= acc.balance);
    }
  }
  bankStore.reset();
});

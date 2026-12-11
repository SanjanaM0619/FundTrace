import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { detect } from '../src/detect.js';
import { buildTimeGraph } from '../src/timegraph.js';
import { envelope } from '../src/attribution.js';
import { freezeAt, minFreezeSet } from '../src/freeze.js';
import { bankStore } from '../src/bankStore.js';
import { counterfactuals, evaluateCounterfactual, validateDatasetChange } from '../src/counterfactual.js';

const loadBaseline = () => JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url)));

test('Counterfactuals: structuring rule turns off when sub-limit transfers are consolidated or staggered', () => {
  const data = loadBaseline();
  const R = detect(data);
  const structuringAlert = R.flags.find(f => f.rule === 'Structuring (smurfing)');
  assert.ok(structuringAlert);

  const results = counterfactuals(structuringAlert, data);
  assert.ok(results.length >= 2);
  for (const r of results) {
    assert.equal(r.alertId, structuringAlert.id);
    assert.equal(typeof r.change, 'string');
    assert.equal(typeof r.stillFires, 'boolean');
    assert.equal(typeof r.explanation, 'string');
  }
  assert.ok(results.some(r => r.stillFires === false), 'Expected at least one counterfactual to turn off structuring');
  assert.ok(results.some(r => r.stillFires === true), 'Expected boundary case with 5 sub-limit transfers to still fire');
});

test('Counterfactuals: hop-speed rule turns off when hop time is lengthened >= 30 min', () => {
  const data = loadBaseline();
  const R = detect(data);
  const hopAlert = R.flags.find(f => f.rule === 'Hop speed' && f.accounts.includes('A02'));
  assert.ok(hopAlert);

  const results = counterfactuals(hopAlert, data);
  assert.ok(results.length >= 2);
  assert.equal(results[0].stillFires, false);
  assert.equal(results[1].stillFires, true);
});

test('Counterfactuals: KYC mismatch, dormant spike, cycle, and pass-through counterfactuals work cleanly', () => {
  const data = loadBaseline();
  const R = detect(data);

  for (const rule of ['KYC mismatch', 'Dormant spike', 'Cycle detection', 'Pass-through ratio']) {
    const alert = R.flags.find(f => f.rule === rule && (rule !== 'KYC mismatch' || f.accounts.includes('A14')));
    assert.ok(alert, `Missing baseline alert for ${rule}`);
    const results = counterfactuals(alert, data);
    assert.ok(results.length >= 1, `No counterfactuals returned for ${rule}`);
    assert.ok(results.some(r => r.stillFires === false), `Expected ${rule} counterfactual to turn off alert`);
  }
});

test('Counterfactuals: rejects negative amounts, overdrafts, out-of-order timestamps, and broken conservation', () => {
  const data = loadBaseline();
  const R = detect(data);
  const hopAlert = R.flags.find(f => f.rule === 'Hop speed' && f.accounts.includes('A11'));
  assert.ok(hopAlert);

  // 1. Negative amount
  const neg = evaluateCounterfactual(hopAlert, data, {
    kind: 'setAmount',
    txId: 'T119',
    amount: -5000,
    label: 'Negative transfer test',
  });
  assert.equal(neg.accepted, false);
  assert.match(neg.explanation, /non-positive/i);

  // 2. Broken conservation (amount changed without adjusting balances)
  const unbal = evaluateCounterfactual(hopAlert, data, {
    kind: 'setAmount',
    txId: 'T119',
    amount: 100000,
    conserve: false,
    label: 'Broken conservation test',
  });
  assert.equal(unbal.accepted, false);
  assert.match(unbal.explanation, /Conservation violated/i);

  // 3. Overdraft (lowering A12->A11 inflow while A11 still sends 595k)
  const inToA11 = data.transactions.find(t => t.to === 'A11');
  const overdraft = evaluateCounterfactual(hopAlert, data, {
    kind: 'setAmount',
    txId: inToA11.id,
    amount: 50000,
    label: 'Overdraft test',
  });
  assert.equal(overdraft.accepted, false);
  assert.match(overdraft.explanation, /Overdraft/i);

  // 4. Out-of-order timestamp (leaving array unsorted)
  const outOfOrder = evaluateCounterfactual(hopAlert, data, {
    kind: 'shiftTimestamp',
    txId: 'T130',
    minutes: -500,
    preserveArrayOrder: true,
    label: 'Out-of-order timestamp test',
  });
  assert.equal(outOfOrder.accepted, false);
  assert.match(outOfOrder.explanation, /Timestamps out of order/i);

  // 5. Out-of-order causal hop (outbound moved before its inbound transfer)
  const outFromA11 = data.transactions.find(t => t.from === 'A11');
  const causalBad = evaluateCounterfactual(hopAlert, data, {
    kind: 'shiftTimestamp',
    txId: outFromA11.id,
    minutes: -30,
    minTimestampMs: new Date(inToA11.timestamp).getTime(),
    label: 'Causal reversal test',
  });
  assert.equal(causalBad.accepted, false);
  assert.match(causalBad.explanation, /before its funding/i);
});

test('Counterfactuals: never mutates baseline data.json on disk or in memory', () => {
  const beforeStr = fs.readFileSync(new URL('../src/data/data.json', import.meta.url), 'utf8');
  const data = JSON.parse(beforeStr);
  const snapshot = JSON.stringify(data);
  const R = detect(data);

  for (const flag of R.flags) {
    counterfactuals(flag, data);
  }

  assert.equal(JSON.stringify(data), snapshot);
  const afterStr = fs.readFileSync(new URL('../src/data/data.json', import.meta.url), 'utf8');
  assert.equal(afterStr, beforeStr);
});

test('Fix 1: validateDatasetChange ignores pending, rejected, and self-transfer records consistently', () => {
  const base = loadBaseline();
  const R = detect(base);
  const hopAlert = R.flags.find(f => f.rule === 'Hop speed' && f.accounts.includes('A02'));
  assert.ok(hopAlert);

  const origWithExtras = {
    accounts: base.accounts.map(a => ({ ...a })),
    transactions: [
      ...base.transactions.map(t => ({ ...t })),
      { id: 'T901', from: 'A02', to: 'A03', amount: 900000, timestamp: '2026-11-20T08:00:00.000Z', channel: 'RTGS', status: 'pending' },
      { id: 'T902', from: 'A02', to: 'A03', amount: 900000, timestamp: '2026-11-20T07:00:00.000Z', channel: 'RTGS', status: 'rejected' },
      { id: 'T903', from: 'A02', to: 'A02', amount: 150000, timestamp: '2026-11-20T06:00:00.000Z', channel: 'UPI', status: 'settled' },
    ],
  };

  // Validate directly and via counterfactuals() — pending/rejected/self-transfer records must not fail conservation/overdraft/order
  const directCheck = validateDatasetChange(origWithExtras, origWithExtras);
  assert.equal(directCheck.valid, true);

  const results = counterfactuals(hopAlert, origWithExtras);
  assert.ok(results.length >= 2);
  assert.equal(results[0].stillFires, false);
});

test('Fix 2: counterfactuals() modifiedDataset snapshot integrates with detect, TimeGraph, envelope, freezeAt, and minFreezeSet', () => {
  const base = loadBaseline();
  const snapshotBefore = JSON.stringify(base);
  const R = detect(base);

  const structAlert = R.flags.find(f => f.rule === 'Structuring (smurfing)');
  const hopAlert = R.flags.find(f => f.rule === 'Hop speed' && f.accounts.includes('A02'));

  for (const [alert, accId] of [[structAlert, 'A07'], [hopAlert, 'A02']]) {
    const cfs = counterfactuals(alert, base);
    const turnedOff = cfs.find(c => c.stillFires === false);
    assert.ok(turnedOff && turnedOff.modifiedDataset);

    const mod = turnedOff.modifiedDataset;
    const R2 = detect(mod);
    const graph = buildTimeGraph(mod.transactions, R2.trailIds);
    assert.ok(graph.nodes.length > 0);
    assert.ok(graph.edges.some(e => e.kind === 'transfer'));

    const endMs = Math.max(...mod.transactions.map(t => Date.parse(t.timestamp)));
    const env = envelope(R2.ledger, R2.trailIds, accId, endMs);
    const targetAcc = mod.accounts.find(a => a.id === accId);
    assert.equal(env.balance, targetAcc.balance);
    assert.ok(env.min >= 0 && env.min <= env.max && env.max <= Math.max(env.balance, 0));

    const dayStart = Date.UTC(2026, 10, 20);
    const sim = freezeAt(mod.transactions, R2.trailIds, { A01: dayStart + 9 * 36e5, A05: dayStart + 10 * 36e5 });
    assert.ok(typeof sim.saved === 'number' && sim.saved >= 0);

    const cut = minFreezeSet(mod.transactions, R2.trailIds, dayStart + 9 * 36e5);
    assert.equal(cut.unsupported, false);
    assert.ok(Array.isArray(cut.accounts));
  }

  // Verify modifiedDataset also integrates cleanly with BankStore reset + live submitTransfer
  const hopOff = counterfactuals(hopAlert, base).find(c => c.stillFires === false);
  bankStore.reset({ ...hopOff.modifiedDataset, clock: () => Date.UTC(2026, 10, 21, 9, 0, 0) });
  try {
    const postTx = bankStore.submitTransfer({ from: 'A01', to: 'A02', amount: 10000, channel: 'NEFT' });
    assert.equal(postTx.ok, true);
  } finally {
    bankStore.reset();
  }

  assert.equal(JSON.stringify(base), snapshotBefore);
});

test('Regression: counterfactuals & validation reject invalid non-settled records, skip balance adjustment on non-settled edits, and guard empty datasets', () => {
  const accs = [
    { id: 'A1', name: 'One', declaredMonthlyIncome: 100000, balance: 500000, lastActiveDate: '2026-11-20', status: 'active' },
    { id: 'A2', name: 'Two', declaredMonthlyIncome: 100000, balance: 500000, lastActiveDate: '2026-11-20', status: 'active' },
  ];
  const pendingOnly = {
    accounts: accs,
    transactions: [{ id: 'TP1', from: 'A1', to: 'A2', amount: 50000, timestamp: '2026-11-20T10:00:00.000Z', channel: 'UPI', status: 'pending' }],
  };
  const rejectedOnly = {
    accounts: accs,
    transactions: [{ id: 'TR1', from: 'A1', to: 'A2', amount: 50000, timestamp: '2026-11-20T10:00:00.000Z', channel: 'UPI', status: 'rejected' }],
  };
  const selfOnly = {
    accounts: accs,
    transactions: [{ id: 'TS1', from: 'A1', to: 'A1', amount: 50000, timestamp: '2026-11-20T10:00:00.000Z', channel: 'UPI', status: 'settled' }],
  };
  const alert = { id: 0, rule: 'KYC mismatch', accounts: ['A2'], txIds: ['TP1'] };

  // 1. Empty / pending-only / rejected-only / self-only datasets never crash detect()
  for (const ds of [
    { accounts: [], transactions: [] },
    { accounts: accs, transactions: [] },
    pendingOnly,
    rejectedOnly,
    selfOnly,
  ]) {
    const snap = JSON.stringify(ds);
    assert.deepEqual(validateDatasetChange(ds, ds), { valid: true, reason: null });
    const ev = evaluateCounterfactual(alert, ds, { kind: 'setLastActiveDate', accountId: 'A2', lastActiveDate: '2026-11-19', label: 'Empty/non-settled guard' });
    if (ds.accounts.length > 0) {
      assert.equal(ev.accepted, true);
      assert.equal(ev.stillFires, false);
    }
    assert.equal(JSON.stringify(ds), snap);
  }

  // 2. Invalid amounts and malformed timestamps in pending, rejected, and self-transfer records MUST be rejected
  const badPendingAmt = { accounts: accs, transactions: [{ id: 'TP_BAD', from: 'A1', to: 'A2', amount: -100, timestamp: '2026-11-20T10:00:00.000Z', status: 'pending' }] };
  assert.equal(validateDatasetChange({ accounts: accs, transactions: [] }, badPendingAmt).valid, false);
  const badRejectedTs = { accounts: accs, transactions: [{ id: 'TR_BAD', from: 'A1', to: 'A2', amount: 1000, timestamp: 'not-a-date', status: 'rejected' }] };
  assert.equal(validateDatasetChange({ accounts: accs, transactions: [] }, badRejectedTs).valid, false);
  const badSelfAmt = { accounts: accs, transactions: [{ id: 'TS_BAD', from: 'A1', to: 'A1', amount: NaN, timestamp: '2026-11-20T10:00:00.000Z', status: 'settled' }] };
  assert.equal(validateDatasetChange({ accounts: accs, transactions: [] }, badSelfAmt).valid, false);

  // 3. setAmount & scaleTransactions on non-settled/self-transfer records must NOT adjust account balances
  const setNonSettled = evaluateCounterfactual(alert, pendingOnly, { kind: 'setAmount', txId: 'TP1', amount: 80000, label: 'Edit pending tx' });
  assert.equal(setNonSettled.accepted, true);
  assert.deepEqual(setNonSettled.modifiedDataset.accounts.map(a => a.balance), [500000, 500000]);

  const scaleSelf = evaluateCounterfactual(alert, selfOnly, { kind: 'scaleTransactions', txIds: ['TS1'], factor: 0.5, label: 'Scale self tx' });
  assert.equal(scaleSelf.accepted, true);
  assert.deepEqual(scaleSelf.modifiedDataset.accounts.map(a => a.balance), [500000, 500000]);

  const scaleRejected = evaluateCounterfactual(alert, rejectedOnly, { kind: 'scaleTransactions', txIds: ['TR1'], factor: 0.5, label: 'Scale rejected tx' });
  assert.equal(scaleRejected.accepted, true);
  assert.deepEqual(scaleRejected.modifiedDataset.accounts.map(a => a.balance), [500000, 500000]);
});

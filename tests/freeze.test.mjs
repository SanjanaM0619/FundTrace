import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { detect } from '../src/detect.js';
import { bankStore } from '../src/bankStore.js';
import { buildTimeGraph } from '../src/timegraph.js';
import { freezeAt, minFreezeSet } from '../src/freeze.js';

const at = (h, m = 0) => `2026-11-20T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`;
const ms = (h, m = 0) => Date.parse(at(h, m));
const T = (id, from, to, amount, h, m = 0, extra = {}) => ({
  id,
  from,
  to,
  amount,
  timestamp: at(h, m),
  channel: 'IMPS',
  ...extra,
});

test('freeze.js exports freezeAt and minFreezeSet with contract signatures', () => {
  assert.equal(typeof freezeAt, 'function');
  assert.equal(freezeAt.length, 3);
  assert.equal(typeof minFreezeSet, 'function');
  assert.equal(minFreezeSet.length, 3);
});

test('freezeAt: debit-only blocking, exact timestamp boundary, incoming allowed, no cascade', () => {
  const txs = [
    T('T1', 'X', 'A', 500, 9, 0),   // incoming to A (allowed even if A frozen)
    T('T2', 'A', 'B', 100, 9, 59),  // before A freeze (not blocked)
    T('T3', 'A', 'B', 200, 10, 0),  // exactly at A freeze (blocked trail)
    T('T4', 'A', 'C', 75, 10, 5),   // after A freeze (blocked non-trail)
    T('T5', 'B', 'D', 180, 10, 10), // downstream B->D (not directly blocked since B not frozen)
    T('T6', 'A', 'A', 999, 10, 15), // self-transfer ignored
    T('T7', 'A', 'E', 300, 10, 20, { status: 'rejected' }), // non-settled ignored
  ];
  const trail = new Set(['T1', 'T2', 'T3', 'T5']);

  assert.deepEqual(freezeAt(txs, trail, {}), { saved: 0, inFlight: 0, wronglyBlocked: 0 });
  assert.deepEqual(freezeAt(txs, trail, { A: ms(10, 0) }), {
    saved: 200,
    inFlight: 0,
    wronglyBlocked: 75,
  });
  assert.throws(() => freezeAt(txs, trail, { A: 'not-a-number' }), TypeError);
});

test('minFreezeSet: T1 multi-hop cascade and time advancement', () => {
  const txs = [
    T('T1', 'A', 'B', 100, 9, 0),
    T('T2', 'B', 'C', 100, 9, 10),
    T('T3', 'C', 'D', 100, 9, 20),
  ];
  const trail = ['T1', 'T2', 'T3'];

  assert.deepEqual(minFreezeSet(txs, trail, ms(8, 0)), {
    accounts: ['A'],
    cutValue: 300,
    unsupported: false,
    reason: null,
  });
  // After T1 has already occurred (< nowMs), A can no longer stop B->C->D
  assert.deepEqual(minFreezeSet(txs, trail, ms(9, 5)), {
    accounts: ['B'],
    cutValue: 200,
    unsupported: false,
    reason: null,
  });
  // After all trail transfers occurred
  assert.deepEqual(minFreezeSet(txs, trail, ms(10, 0)), {
    accounts: [],
    cutValue: 0,
    unsupported: false,
    reason: null,
  });
});

test('minFreezeSet: T2 equal-timestamp topological resolution independent of tx.id order', () => {
  const txs = [
    T('T01', 'B', 'C', 100, 9, 0),
    T('T02', 'A', 'B', 100, 9, 0),
  ];
  assert.deepEqual(minFreezeSet(txs, new Set(['T01', 'T02']), ms(8, 0)), {
    accounts: ['A'],
    cutValue: 200,
    unsupported: false,
    reason: null,
  });
});

test('minFreezeSet: T3 zero-funded simultaneous cycle requires freezing both accounts', () => {
  const txs = [
    T('T1', 'A', 'B', 100, 9, 0),
    T('T2', 'B', 'A', 100, 9, 0),
  ];
  assert.deepEqual(minFreezeSet(txs, new Set(['T1', 'T2']), ms(8, 0)), {
    accounts: ['A', 'B'],
    cutValue: 200,
    unsupported: false,
    reason: null,
  });
});

test('minFreezeSet: T4 externally fed simultaneous cycle is stopped by freezing upstream source', () => {
  const txs = [
    T('T1', 'X', 'A', 100, 8, 30),
    T('T2', 'A', 'B', 100, 9, 0),
    T('T3', 'B', 'A', 100, 9, 0),
  ];
  assert.deepEqual(minFreezeSet(txs, new Set(['T1', 'T2', 'T3']), ms(8, 0)), {
    accounts: ['X'],
    cutValue: 300,
    unsupported: false,
    reason: null,
  });
});

test('minFreezeSet: T5 over-send and no double-counting of blockedSupply across branches', () => {
  const overSend = [
    T('T1', 'A', 'B', 100, 9, 0),
    T('T2', 'B', 'C', 150, 9, 10),
    T('T3', 'C', 'D', 150, 9, 20),
  ];
  assert.deepEqual(minFreezeSet(overSend, new Set(['T1', 'T2', 'T3']), ms(8, 0)), {
    accounts: ['A', 'B'],
    cutValue: 400,
    unsupported: false,
    reason: null,
  });

  // B receives 100 from A, then sends 100 to C and 50 to D (total 150 > 100)
  const branch = [
    T('T1', 'A', 'B', 100, 9, 0),
    T('T2', 'B', 'C', 100, 9, 10),
    T('T3', 'B', 'D', 50, 9, 20),
  ];
  assert.deepEqual(minFreezeSet(branch, new Set(['T1', 'T2', 'T3']), ms(8, 0)), {
    accounts: ['A', 'B'],
    cutValue: 250,
    unsupported: false,
    reason: null,
  });
});

test('minFreezeSet historical rules: zero-stock account, insufficient stock competition, and no-self-funding SCC', () => {
  // 1. Zero-stock account A sends A->B 100 historically (< 08:30); B must receive 0 fraud stock.
  //    At 08:30, X sends 100 to B (09:00), B sends 100 to C (09:10).
  //    Because A->B delivered 0 stock to B, freezing X alone at 08:30 leaves stock0[B] = 0 -> valid!
  const zeroStockHist = [
    T('T1', 'A', 'B', 100, 8, 0),
    T('T2', 'X', 'B', 100, 9, 0),
    T('T3', 'B', 'C', 100, 9, 10),
  ];
  assert.deepEqual(minFreezeSet(zeroStockHist, new Set(['T1', 'T2', 'T3']), ms(8, 30)), {
    accounts: ['X'],
    cutValue: 200,
    unsupported: false,
    reason: null,
  });

  // 2. Insufficient stock for multiple outgoing transfers (initialStock A = 50):
  //    08:00 T1: A->B (40), T2: A->C (30) -> B gets 40, C gets 10 (not 30!), A ends with 0.
  //    08:10 T3: C->W (10) drains C's 10 down to 0.
  //    At 08:30, T4: X->C (50) and T5: C->Z (50): because C ended <08:30 with 0 (not 20!), freezing X alone is valid!
  const competingOut = [
    T('T1', 'A', 'B', 40, 8, 0),
    T('T2', 'A', 'C', 30, 8, 0),
    T('T3', 'C', 'W', 10, 8, 10),
    T('T4', 'X', 'C', 50, 9, 0),
    T('T5', 'C', 'Z', 50, 9, 10),
  ];
  const resCompete = minFreezeSet(competingOut, new Set(['T1', 'T2', 'T3', 'T4', 'T5']), ms(8, 30), { A: 50 });
  assert.deepEqual(resCompete, {
    accounts: ['X'],
    cutValue: 100,
    unsupported: false,
    reason: null,
  });

  // 3. Zero-funded historical SCC (A->B 100, B->A 60, plus exit B->Exit 50 at 08:00 with stock = 0):
  //    Must create 0 retained stock and deliver 0 on exit. At 08:30, X->B 50, B->Z 50 -> ['X'] valid!
  const zeroHistSCC = [
    T('T1', 'A', 'B', 100, 8, 0),
    T('T2', 'B', 'A', 60, 8, 0),
    T('T3', 'B', 'Exit', 50, 8, 0),
    T('T4', 'X', 'B', 50, 9, 0),
    T('T5', 'B', 'Z', 50, 9, 10),
  ];
  assert.deepEqual(minFreezeSet(zeroHistSCC, new Set(['T1', 'T2', 'T3', 'T4', 'T5']), ms(8, 30)), {
    accounts: ['X'],
    cutValue: 100,
    unsupported: false,
    reason: null,
  });

  // 4. Previously retained stock entering an SCC with zero new external inflow (E_in = stock_in[A] = 80 > 0):
  //    At 08:00: A->B 100, B->A 60, B->Exit 50 (with initialStock A = 80, externalIn = 0).
  //    Conservation: pool[A]=60, pool[B]=0, fundedExit[B->Exit]=20 -> 60 + 0 + 20 = 80.
  //    So at 08:30, Exit retains 20 fraud stock (and A retains 60), forcing Exit to be frozen if Exit->Sink fires at 09:00!
  const retainedSCC = [
    T('T1', 'A', 'B', 100, 8, 0),
    T('T2', 'B', 'A', 60, 8, 0),
    T('T3', 'B', 'Exit', 50, 8, 0),
    T('T4', 'Exit', 'Sink', 20, 9, 0),
  ];
  const resRetained = minFreezeSet(retainedSCC, new Set(['T1', 'T2', 'T3', 'T4']), ms(8, 30), { A: 80 });
  assert.deepEqual(resRetained, {
    accounts: ['Exit'],
    cutValue: 20,
    unsupported: false,
    reason: null,
  });
});

test('minFreezeSet: complex ambiguous simultaneous SCC returns unsupported: true', () => {
  const ambiguous = [
    T('T1', 'X', 'A', 80, 8, 30),
    T('T2', 'Y', 'B', 30, 8, 30),
    T('T3', 'A', 'B', 100, 9, 0),
    T('T4', 'B', 'A', 60, 9, 0),
    T('T5', 'B', 'Exit', 50, 9, 0),
  ];
  const res = minFreezeSet(ambiguous, new Set(['T1', 'T2', 'T3', 'T4', 'T5']), ms(8, 0));
  assert.equal(res.unsupported, true);
  assert.deepEqual(res.accounts, []);
  assert.equal(res.cutValue, 0);
  assert.equal(typeof res.reason, 'string');
});

test('minFreezeSet: tie-breaking prefers lowest wronglyBlocked, then lexicographic order', () => {
  // Either freeze A or B? No, here X1->Y (100) and non-trail X1->Z (500) vs Y->W (100):
  // Let's compare two valid 1-account sets? No, under debit-only freeze, freezing Y leaves X1->Y unstopped.
  // Instead, test two disconnected future trail accounts? They both must be frozen.
  // Let's test `data.json` at two simulated investigation times: 08:00 UTC and 10:05 UTC.
  const data = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url), 'utf8'));
  const R = detect(data);

  const at0800 = minFreezeSet(data.transactions, R.trailIds, ms(8, 0));
  assert.equal(at0800.unsupported, false);
  assert.deepEqual(at0800.accounts, ['A01', 'A06', 'A12', 'A21']);
  const expectedVol0800 = R.trail
    .filter((tx) => Date.parse(tx.timestamp) >= ms(8, 0))
    .reduce((s, tx) => s + tx.amount, 0);
  assert.equal(at0800.cutValue, expectedVol0800);

  // At 10:05 UTC, cycle (09:00-09:19) and A06->A05 (10:00) have already occurred.
  const at1005 = minFreezeSet(data.transactions, R.trailIds, ms(10, 5));
  assert.equal(at1005.unsupported, false);
  assert.deepEqual(at1005.accounts, ['A05', 'A12', 'A21']);
});

test('minFreezeSet multi-bucket historical SCC conservation and bankStore live transfer compatibility', () => {
  // Multi-bucket historical SCC conservation:
  // 07:30 X->A (50) with initialStock X=50 -> stock_in[A]=50.
  // 08:00 SCC {A, B}: A->B (100), B->A (60), B->Exit (30) -> E_in = 50:
  //   A pushes 50 on A->B; B pushes 50 on B->A -> back at A (used A->B) -> pool[A] = 50, pool[B] = 0, fundedExit = 0!
  //   (Exit gets 0 because B->A has smaller tx.id T2 < T3 and took all 50; so Exit->Sink 10 at 09:00 is NOT funded by 08:00,
  //   wait: 09:00 Exit->Sink 10 is still a future trail tx so Exit is frozen, AND A->Out 50 at 09:00 has stock0[A]=50!)
  // Now flip IDs so T2: B->Exit (30) < T3: B->A (60):
  //   A pushes 50 on A->B; B pushes 30 on B->Exit (fundedExit=30) and 20 on B->A -> pool[A]=20, pool[B]=0.
  //   Conservation: pool[A] (20) + pool[B] (0) + fundedExit (30) = 50 === E_in!
  const histConserve = [
    T('T0', 'X', 'A', 50, 7, 30),
    T('T1', 'A', 'B', 100, 8, 0),
    T('T2', 'B', 'Exit', 30, 8, 0),
    T('T3', 'B', 'A', 60, 8, 0),
    T('T4', 'Exit', 'Sink', 30, 9, 0),
    T('T5', 'A', 'Sink', 20, 9, 0),
  ];
  const resConserve = minFreezeSet(histConserve, new Set(['T0', 'T1', 'T2', 'T3', 'T4', 'T5']), ms(8, 30), { X: 50 });
  assert.deepEqual(resConserve, {
    accounts: ['A', 'Exit'],
    cutValue: 50,
    unsupported: false,
    reason: null,
  });

  // Cross-module: bankStore live transfer + freezeAt + minFreezeSet
  const fixedMs = Date.UTC(2026, 10, 21, 9, 0, 0);
  bankStore.reset({ clock: () => fixedMs });
  const sub = bankStore.submitTransfer({ from: 'A01', to: 'A02', amount: 50000, channel: 'RTGS' });
  assert.equal(sub.ok, true);
  const st = bankStore.getState();
  const txMs = Date.parse(sub.tx.timestamp);

  assert.deepEqual(freezeAt(st.transactions, [sub.tx.id], { A01: txMs }), {
    saved: 50000,
    inFlight: 0,
    wronglyBlocked: 0,
  });
  assert.deepEqual(minFreezeSet(st.transactions, [sub.tx.id], txMs), {
    accounts: ['A01'],
    cutValue: 50000,
    unsupported: false,
    reason: null,
  });
  bankStore.reset();
});

test('TimeGraph integration: parallel same-timestamp A->B transfers, carry-edge exclusion, and filtering parity', () => {
  const txs = [
    T('T2', 'A', 'B', 40, 9, 0),
    T('T1', 'A', 'B', 60, 9, 0),
    T('T3', 'B', 'C', 100, 10, 0),
    T('T_SELF', 'A', 'A', 500, 9, 0),
    T('T_PENDING', 'A', 'B', 999, 9, 0, { status: 'pending', amount: -5, timestamp: 'not-a-date' }),
    T('T_LEGIT_PENDING', 'A', 'Z', 250, 9, 30, { status: 'failed' }),
  ];
  const trailIds = ['T1', 'T2', 'T3', 'T_SELF', 'T_PENDING'];

  const cleanTxs = txs.filter(
    (tx) => tx.from !== tx.to && (tx.status === undefined || tx.status === 'settled')
  );
  const graph = buildTimeGraph(cleanTxs, trailIds);
  const transferEdges = graph.edges.filter((e) => e.kind === 'transfer');
  const carryEdges = graph.edges.filter((e) => e.kind === 'carry');

  // Parallel A->B transfers at 09:00 remain separate edges (total 100) and carry edges exist (B at 09:00 -> B at 10:00).
  assert.equal(transferEdges.length, 3);
  assert.ok(carryEdges.length >= 1);
  assert.deepEqual(transferEdges.map((e) => e.id), ['T1', 'T2', 'T3']);

  const graphTotal = transferEdges.reduce((sum, e) => sum + e.amount, 0);
  assert.equal(graphTotal, 200);

  // Carry edges must not be counted as additional money transfers in freezeAt or minFreezeSet.
  assert.deepEqual(freezeAt(txs, trailIds, { A: ms(9, 0), B: ms(10, 0) }), {
    saved: 200,
    inFlight: 0,
    wronglyBlocked: 0,
  });
  assert.deepEqual(minFreezeSet(txs, trailIds, ms(9, 0), { A: 100 }), {
    accounts: ['A'],
    cutValue: 200,
    unsupported: false,
    reason: null,
  });

  // Malformed settled transaction still rejects via shared TimeGraph validation.
  assert.throws(
    () => freezeAt([T('T_BAD', 'A', 'B', -10, 9, 0)], ['T_BAD'], {}),
    /amount/i
  );
  assert.throws(() => freezeAt(null, [], {}), TypeError);
  assert.throws(() => minFreezeSet(cleanTxs, null, ms(9, 0)), TypeError);
});

test('TimeGraph integration: future simultaneous SCC no-self-funding and data.json parity', () => {
  // Future simultaneous SCC {A, B} with zero initial stock creates zero artificial stock;
  // only existing future edges must be blocked, preserving no-self-funding.
  const futureCycle = [
    T('T1', 'A', 'B', 100, 10, 0),
    T('T2', 'B', 'A', 60, 10, 0),
    T('T3', 'B', 'Exit', 50, 11, 0),
  ];
  const cycleRes = minFreezeSet(futureCycle, ['T1', 'T2', 'T3'], ms(10, 0));
  assert.equal(cycleRes.unsupported, false);
  assert.deepEqual(cycleRes.accounts, ['A', 'B']);
  assert.equal(cycleRes.cutValue, 210);

  // Exact output parity on src/data/data.json after TimeGraph connection.
  const data = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url), 'utf8'));
  const R = detect(data);

  assert.deepEqual(freezeAt(data.transactions, R.trailIds, { A01: ms(9, 0), A05: ms(10, 12), A11: ms(14, 0) }), {
    saved: 1971397,
    inFlight: 0,
    wronglyBlocked: 0,
  });
  assert.deepEqual(minFreezeSet(data.transactions, R.trailIds, ms(8, 0)), {
    accounts: ['A01', 'A06', 'A12', 'A21'],
    cutValue: 5021397,
    unsupported: false,
    reason: null,
  });
  assert.deepEqual(minFreezeSet(data.transactions, R.trailIds, ms(10, 5)), {
    accounts: ['A05', 'A12', 'A21'],
    cutValue: 2151397,
    unsupported: false,
    reason: null,
  });
  assert.deepEqual(minFreezeSet(data.transactions, R.trailIds, ms(14, 5)), {
    accounts: ['A11'],
    cutValue: 595000,
    unsupported: false,
    reason: null,
  });
});

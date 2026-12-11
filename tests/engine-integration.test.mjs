import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { detect, reconcileHolds, headlineTotals } from '../src/detect.js';
import { buildTimeGraph } from '../src/timegraph.js';
import { envelope } from '../src/attribution.js';
import { freezeAt, minFreezeSet } from '../src/freeze.js';
import { bankStore } from '../src/bankStore.js';
import { buildInterbankNotices } from '../src/interbank.js';
import { runGym } from '../src/gym.js';

const at = (h, m = 0) => `2026-11-20T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`;
const ms = (h, m = 0) => Date.parse(at(h, m));

test('Scenario A: Shared data.json runs cleanly across detect, timegraph, envelope, freeze, interbank, and gym without mutating input', () => {
  const data = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url), 'utf8'));
  const snapshotBefore = JSON.stringify(data);

  const R = detect(data);
  assert.equal(R.tx.length, data.transactions.length);
  assert.ok(R.trailIds.size > 0);
  assert.deepEqual(reconcileHolds(R.holds), []);

  const graph = buildTimeGraph(data.transactions, R.trailIds);
  const transferEdges = graph.edges.filter((e) => e.kind === 'transfer');
  assert.equal(transferEdges.length, data.transactions.length);
  assert.equal(transferEdges.filter((e) => e.fraud).length, R.trailIds.size);

  const endMs = Math.max(...R.tx.map((x) => Date.parse(x.timestamp)));
  for (const acc of data.accounts) {
    const env = envelope(R.ledger, R.trailIds, acc.id, endMs);
    const posBal = Math.max(env.balance, 0);
    assert.equal(env.balance, acc.balance);
    assert.ok(env.min >= 0 && env.min <= env.max && env.max <= posBal);
    assert.ok(Math.abs(env.min + (env.max - env.min) + (posBal - env.max) - posBal) <= 1e-9);
  }

  const dayStart = Date.UTC(2026, 10, 20);
  const sim = freezeAt(data.transactions, R.trailIds, { A01: dayStart + 9 * 36e5, A05: dayStart + 10 * 36e5 });
  assert.ok(sim.saved > 0);
  assert.equal(sim.inFlight, 0);

  const minCut = minFreezeSet(data.transactions, R.trailIds, dayStart + 10 * 36e5);
  assert.equal(minCut.unsupported, false);
  assert.ok(minCut.accounts.length > 0);
  assert.ok(minCut.cutValue > 0);

  const noticesRes = buildInterbankNotices({
    accounts: data.accounts,
    transactions: data.transactions,
    trailIds: R.trailIds,
    holds: R.holds,
  });
  const totals = headlineTotals(R.holds);
  assert.equal(noticesRes.totalRecommendedHold, totals.hold);
  assert.ok(noticesRes.notices.length > 0);

  const scoresJson = JSON.parse(fs.readFileSync(new URL('../src/data/scores.json', import.meta.url), 'utf8'));
  const expectedModelFlagged = Object.entries(scoresJson)
    .filter(([, s]) => s >= 0.5)
    .map(([id]) => id)
    .sort();
  const gymRes = runGym({ accounts: data.accounts, transactions: data.transactions });
  assert.equal(gymRes.detectedByRules.flagCount, R.flags.length);
  assert.deepEqual(gymRes.detectedByRules.trailIds, [...R.trailIds].sort());
  assert.deepEqual(gymRes.detectedByModel.scores, scoresJson);
  assert.deepEqual(gymRes.detectedByModel.flaggedAccounts, expectedModelFlagged);

  assert.equal(JSON.stringify(data), snapshotBefore);
});

test('Scenario B: Live bankStore transfer updates detect(), envelope(), and buildInterbankNotices() without reusing stale detection', () => {
  const postDayClockMs = Date.UTC(2026, 10, 20, 22, 30, 0);
  bankStore.reset({ clock: () => postDayClockMs });

  try {
    const stateBefore = bankStore.getState();
    const R0 = detect(stateBefore);
    const env0 = envelope(R0.ledger, R0.trailIds, 'A14', postDayClockMs);
    const notices0 = buildInterbankNotices({
      accounts: stateBefore.accounts,
      transactions: stateBefore.transactions,
      trailIds: R0.trailIds,
      holds: R0.holds,
      nowMs: postDayClockMs,
    });
    const a14Notice0 = notices0.notices.find((n) => n.accountId === 'A14');
    assert.ok(a14Notice0);

    // A19 transfers 120,000 to A14 (A14 is KYC-flagged, so this new inflow joins A14's KYC trail).
    const submitRes = bankStore.submitTransfer({ from: 'A19', to: 'A14', amount: 120000, channel: 'NEFT' });
    assert.equal(submitRes.ok, true);
    const newTx = submitRes.tx;

    const stateAfter = bankStore.getState();
    assert.equal(stateAfter.transactions.length, stateBefore.transactions.length + 1);

    // Passing stale R0 misses the new transfer completely.
    assert.equal(R0.trailIds.has(newTx.id), false);
    const staleNotices = buildInterbankNotices({
      accounts: stateAfter.accounts,
      transactions: stateAfter.transactions,
      trailIds: R0.trailIds,
      holds: R0.holds,
      nowMs: postDayClockMs,
    });
    const staleA14 = staleNotices.notices.find((n) => n.accountId === 'A14');
    assert.equal(staleA14.amount, a14Notice0.amount);
    assert.equal(staleA14.txIds.includes(newTx.id), false);

    // Recomputing detect() on updated bankStore state updates trailIds, ledger, envelope, and notices.
    const R1 = detect(stateAfter);
    assert.equal(R1.trailIds.has(newTx.id), true);

    const env1 = envelope(R1.ledger, R1.trailIds, 'A14', postDayClockMs);
    assert.equal(env1.balance, env0.balance + 120000);
    assert.equal(env1.min, env0.min + 120000);
    assert.equal(env1.max, env0.max + 120000);

    const notices1 = buildInterbankNotices({
      accounts: stateAfter.accounts,
      transactions: stateAfter.transactions,
      trailIds: R1.trailIds,
      holds: R1.holds,
      nowMs: postDayClockMs,
    });
    const a14Notice1 = notices1.notices.find((n) => n.accountId === 'A14');
    assert.equal(a14Notice1.amount, a14Notice0.amount + 120000);
    assert.equal(a14Notice1.txIds.includes(newTx.id), true);
  } finally {
    bankStore.reset();
  }
});

test('Scenario C: Integration workflow guards empty transactions before calling detect()', () => {
  const accounts = [{ id: 'A1', name: 'One', branch: 'Main', balance: 1000, status: 'active' }];
  const emptyTxs = [];

  // Existing detect() contract throws when transactions are empty.
  assert.throws(() => detect({ accounts, transactions: emptyTxs }), TypeError);

  // Guarded integration pipeline handles empty transactions without altering detect().
  function runGuardedPipeline(accs, txs, nowMs) {
    const detection = txs.length > 0 ? detect({ accounts: accs, transactions: txs }) : null;
    const trailIds = detection ? detection.trailIds : new Set();
    const graph = buildTimeGraph(txs, trailIds);
    const env = envelope(detection ? detection.ledger : {}, trailIds, accs[0].id, nowMs);
    const sim = freezeAt(txs, trailIds, {});
    const minCut = minFreezeSet(txs, trailIds, nowMs);
    const notices = buildInterbankNotices({
      accounts: accs,
      transactions: txs,
      trailIds,
      holds: detection ? detection.holds : undefined,
      nowMs,
    });
    const gym = runGym({ accounts: accs, transactions: txs });
    return { detection, graph, env, sim, minCut, notices, gym };
  }

  const out = runGuardedPipeline(accounts, emptyTxs, ms(10, 0));
  assert.equal(out.detection, null);
  assert.deepEqual(out.graph, { nodes: [], edges: [] });
  assert.equal(out.env.min, 0);
  assert.equal(out.env.max, 0);
  assert.deepEqual(out.sim, { saved: 0, inFlight: 0, wronglyBlocked: 0 });
  assert.deepEqual(out.minCut, { accounts: [], cutValue: 0, unsupported: false, reason: null });
  assert.equal(out.notices.totalExposure, 0);
  assert.deepEqual(out.notices.notices, []);
  assert.equal(out.gym.detectedByRules.hit, false);
});

test('Scenario D: Outbound debit-freeze targets (minFreezeSet) stay distinct from inbound exposure notices', () => {
  const accounts = [
    { id: 'A', name: 'Sender', branch: 'Branch1', balance: 500000, status: 'active' },
    { id: 'B', name: 'Mule', branch: 'Branch2', balance: 200000, status: 'active' },
    { id: 'C', name: 'Exit', branch: 'Branch3', balance: 150000, status: 'active' },
  ];
  const txs = [
    { id: 'T1', from: 'A', to: 'B', amount: 200000, timestamp: at(10, 0), channel: 'RTGS' },
    { id: 'T2', from: 'B', to: 'C', amount: 150000, timestamp: at(11, 0), channel: 'NEFT' },
  ];
  const trailIds = new Set(['T1', 'T2']);

  // At 09:30 (before both transfers): A is the outbound debit-freeze target to stop the chain.
  const cutAtOrigin = minFreezeSet(txs, trailIds, ms(9, 30));
  assert.deepEqual(cutAtOrigin.accounts, ['A']);
  assert.equal(cutAtOrigin.cutValue, 350000);

  // Inbound notices at 11:00 cover receivers B (200k) and C (150k), NOT outbound-only origin A.
  const notices = buildInterbankNotices({
    accounts,
    transactions: txs,
    trailIds,
    frozen: { A: ms(9, 30) },
    nowMs: ms(11, 0),
  });
  assert.deepEqual(notices.notices.map((n) => n.accountId), ['B', 'C']);
  assert.equal(notices.notices.find((n) => n.accountId === 'A'), undefined);
  assert.equal(notices.notices[0].action, 'ACCOUNT_LEVEL_REVIEW'); // no holds passed -> reviewRequired: true
});

test('Scenario E: Mixed-account ACCOUNT_LEVEL_REVIEW and holdAmount: null remain intact alongside envelope bounds', () => {
  const data = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url), 'utf8'));
  const R = detect(data);
  const endMs = Math.max(...R.tx.map((x) => Date.parse(x.timestamp)));

  const noticesRes = buildInterbankNotices({
    accounts: data.accounts,
    transactions: data.transactions,
    trailIds: R.trailIds,
    holds: R.holds,
    nowMs: endMs,
  });

  // A08 and A10 are mixed in data.json: interbank preserves ACCOUNT_LEVEL_REVIEW and holdAmount: null.
  for (const id of ['A08', 'A10']) {
    const holdRow = R.holds.find((h) => h.id === id);
    const notice = noticesRes.notices.find((n) => n.accountId === id);
    const env = envelope(R.ledger, R.trailIds, id, endMs);

    assert.equal(holdRow.mixed, true);
    assert.equal(holdRow.hold, 0);
    assert.equal(holdRow.legit, null);

    assert.equal(notice.mixed, true);
    assert.equal(notice.reviewRequired, true);
    assert.equal(notice.holdAmount, null);
    assert.equal(notice.action, 'ACCOUNT_LEVEL_REVIEW');

    // Envelope supplies complementary provable/contested/unlinked breakdown without altering hold decisions.
    assert.ok(env.min >= 0 && env.max >= env.min && env.max <= Math.max(env.balance, 0));
    assert.ok(env.max - env.min > 0);
  }
});

test('Scenario F: TimeGraph and Freeze share settled/self/sort/tie-break conventions and preserve documented input differences', () => {
  const sharedTxs = [
    { id: 'T2', from: 'A', to: 'B', amount: 200, timestamp: at(10, 0), channel: 'UPI' },
    { id: 'T1', from: 'A', to: 'B', amount: 100, timestamp: at(10, 0), channel: 'IMPS', status: 'settled' },
    { id: 'T3', from: 'B', to: 'B', amount: 999, timestamp: at(10, 5), channel: 'UPI' }, // self-transfer
    { id: 'T4', from: 'B', to: 'C', amount: 300, timestamp: at(10, 10), channel: 'NEFT', status: 'pending' }, // non-settled
    { id: 'T5', from: 'B', to: 'C', amount: 150, timestamp: at(10, 15), channel: 'NEFT' },
  ];
  const trailIds = new Set(['T1', 'T2', 'T3', 'T4', 'T5']);

  const graph = buildTimeGraph(sharedTxs, trailIds);
  const transferIds = graph.edges.filter((e) => e.kind === 'transfer').map((e) => e.id);
  assert.deepEqual(transferIds, ['T1', 'T2', 'T5']); // chronological, T1 before T2 on tie, T3/T4 excluded

  // freezeAt matches the exact same settled/non-self filtering and t >= frozen[from] boundary:
  // Blocking A at 10:00 intercepts T1 (100) + T2 (200) = 300, ignoring T3/T4.
  const sim = freezeAt(sharedTxs, trailIds, { A: ms(10, 0) });
  assert.deepEqual(sim, { saved: 300, inFlight: 0, wronglyBlocked: 0 });

  // minFreezeSet at 10:00: A sends 300 -> B, then B sends 150 -> C; freezing A starves the entire chain.
  const cut = minFreezeSet(sharedTxs, trailIds, ms(10, 0));
  assert.deepEqual(cut.accounts, ['A']);
  assert.equal(cut.cutValue, 450);

  // Documented validation-order and null-input differences (non-breaking):
  // 1. buildTimeGraph treats null transactions or null trailIds as empty; freezeAt throws TypeError.
  assert.deepEqual(buildTimeGraph(null, null), { nodes: [], edges: [] });
  assert.throws(() => freezeAt(null, trailIds, {}), TypeError);
  assert.throws(() => freezeAt(sharedTxs, null, {}), TypeError);

  // 2. buildTimeGraph validates transaction structure before filtering self/non-settled; freeze.js filters first.
  const badPending = [{ from: 'A', to: 'B', amount: -5, timestamp: 'bad', status: 'pending' }];
  assert.throws(() => buildTimeGraph(badPending, []), /missing a valid string id/i);
  assert.deepEqual(freezeAt(badPending, [], {}), { saved: 0, inFlight: 0, wronglyBlocked: 0 });
});

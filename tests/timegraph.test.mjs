import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as timegraphModule from '../src/timegraph.js';
import { buildTimeGraph } from '../src/timegraph.js';
import { detect } from '../src/detect.js';

const at = (h, m = 0) => `2026-11-20T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`;
const ms = (h, m = 0) => Date.parse(at(h, m));
const tx = (id, from, to, amount, time, extra = {}) => ({
  id,
  from,
  to,
  amount,
  timestamp: time,
  channel: 'UPI',
  ...extra,
});

test('timegraph module exports only contracted buildTimeGraph(transactions, trailIds)', () => {
  assert.deepEqual(Object.keys(timegraphModule), ['buildTimeGraph']);
  assert.equal(typeof buildTimeGraph, 'function');
  assert.equal(buildTimeGraph.length, 2);
});

test('buildTimeGraph handles empty and null transaction inputs cleanly', () => {
  assert.deepEqual(buildTimeGraph([], new Set()), { nodes: [], edges: [] });
  assert.deepEqual(buildTimeGraph(null, []), { nodes: [], edges: [] });
});

test('buildTimeGraph preserves parallel transactions between the same accounts without collapsing', () => {
  // Two separate transfers A -> B at 10:00 (same timestamp) and one at 10:15.
  const txs = [
    tx('T2', 'A', 'B', 200, at(10, 0), { channel: 'NEFT' }),
    tx('T1', 'A', 'B', 100, at(10, 0), { channel: 'IMPS' }),
    tx('T3', 'A', 'B', 50, at(10, 15), { channel: 'UPI' }),
  ];
  const g = buildTimeGraph(txs, ['T1', 'T3']);

  const transferEdges = g.edges.filter((e) => e.kind === 'transfer');
  const carryEdges = g.edges.filter((e) => e.kind === 'carry');

  // All 3 transactions remain distinct transfer edges, sorted by t asc then id asc.
  assert.deepEqual(transferEdges.map((e) => e.id), ['T1', 'T2', 'T3']);
  assert.deepEqual(transferEdges.map((e) => e.amount), [100, 200, 50]);
  assert.deepEqual(transferEdges.map((e) => e.capacity), [100, 200, 50]);
  assert.deepEqual(transferEdges.map((e) => e.fraud), [true, false, true]);
  assert.deepEqual(transferEdges.map((e) => e.channel), ['IMPS', 'NEFT', 'UPI']);

  // Nodes: (A@10:00, B@10:00, A@10:15, B@10:15)
  assert.deepEqual(g.nodes.map((n) => n.id), [
    `A@${ms(10, 0)}`,
    `B@${ms(10, 0)}`,
    `A@${ms(10, 15)}`,
    `B@${ms(10, 15)}`,
  ]);
  assert.deepEqual(g.nodes[0], {
    id: `A@${ms(10, 0)}`,
    accountId: 'A',
    t: ms(10, 0),
    inflow: 0,
    outflow: 300,
    fraudInflow: 0,
    fraudOutflow: 100,
  });
  assert.deepEqual(g.nodes[1], {
    id: `B@${ms(10, 0)}`,
    accountId: 'B',
    t: ms(10, 0),
    inflow: 300,
    outflow: 0,
    fraudInflow: 100,
    fraudOutflow: 0,
  });

  // Carry edges link consecutive timestamps per account with Infinity capacity.
  assert.equal(carryEdges.length, 2);
  assert.deepEqual(carryEdges.map((e) => e.id), [
    `carry:A:${ms(10, 0)}->${ms(10, 15)}`,
    `carry:B:${ms(10, 0)}->${ms(10, 15)}`,
  ]);
  assert.equal(carryEdges[0].capacity, Infinity);
  assert.equal(carryEdges[0].amount, null);
  assert.equal(carryEdges[0].fraud, false);
});

test('buildTimeGraph excludes non-settled transactions and self-transfers', () => {
  const txs = [
    tx('T1', 'A', 'A', 500, at(9, 0)), // self-transfer -> excluded
    tx('T2', 'A', 'B', 300, at(9, 5), { status: 'pending' }), // non-settled -> excluded
    tx('T3', 'A', 'B', 400, at(9, 10), { status: 'blocked' }), // non-settled -> excluded
    tx('T4', 'A', 'B', 100, at(9, 15)), // missing status -> settled
    tx('T5', 'B', 'C', 80, at(9, 20), { status: 'settled' }),
  ];
  const g = buildTimeGraph(txs, new Set(['T1', 'T2', 'T4']));

  assert.deepEqual(
    g.edges.filter((e) => e.kind === 'transfer').map((e) => e.id),
    ['T4', 'T5'],
  );
  assert.deepEqual(g.nodes.map((n) => n.id), [
    `A@${ms(9, 15)}`,
    `B@${ms(9, 15)}`,
    `B@${ms(9, 20)}`,
    `C@${ms(9, 20)}`,
  ]);
});

test('buildTimeGraph represents simultaneous SCC cycles and insufficient-stock fan-outs accurately', () => {
  // Simultaneous cycle at 10:00 (A->B 100, B->A 60) + multi-edge split at 11:00 (A->B 40, A->C 30).
  const txs = [
    tx('T2', 'B', 'A', 60, at(10, 0)),
    tx('T1', 'A', 'B', 100, at(10, 0)),
    tx('T4', 'A', 'C', 30, at(11, 0)),
    tx('T3', 'A', 'B', 40, at(11, 0)),
  ];
  const g = buildTimeGraph(txs, new Set(['T1', 'T2', 'T3', 'T4']));
  const transfersAt10 = g.edges.filter((e) => e.kind === 'transfer' && e.t === ms(10, 0));
  const transfersAt11 = g.edges.filter((e) => e.kind === 'transfer' && e.t === ms(11, 0));

  // Simultaneous cycle edges share vertices (A@10:00, B@10:00) and sort deterministically by id.
  assert.deepEqual(transfersAt10.map((e) => e.id), ['T1', 'T2']);
  assert.equal(transfersAt10[0].source, `A@${ms(10, 0)}`);
  assert.equal(transfersAt10[0].target, `B@${ms(10, 0)}`);
  assert.equal(transfersAt10[1].source, `B@${ms(10, 0)}`);
  assert.equal(transfersAt10[1].target, `A@${ms(10, 0)}`);

  // Split at 11:00 preserves exact edge order T3 then T4 and individual capacities.
  assert.deepEqual(transfersAt11.map((e) => [e.id, e.capacity]), [['T3', 40], ['T4', 30]]);
});

test('buildTimeGraph rejects invalid timestamps and non-positive or non-finite amounts', () => {
  assert.throws(
    () => buildTimeGraph([tx('T1', 'A', 'B', 100, 'not-a-date')], []),
    /invalid timestamp/i,
  );
  assert.throws(
    () => buildTimeGraph([tx('T1', 'A', 'B', 0, at(10, 0))], []),
    /invalid amount/i,
  );
  assert.throws(
    () => buildTimeGraph([tx('T1', 'A', 'B', -50, at(10, 0))], []),
    /invalid amount/i,
  );
  assert.throws(
    () => buildTimeGraph([tx('T1', 'A', 'B', Number.NaN, at(10, 0))], []),
    /invalid amount/i,
  );
});

test('buildTimeGraph processes real data.json without altering or dropping settled records', () => {
  const data = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url), 'utf8'));
  const R = detect(data);
  const g = buildTimeGraph(data.transactions, R.trailIds);

  const transferEdges = g.edges.filter((e) => e.kind === 'transfer');
  assert.equal(transferEdges.length, data.transactions.length);
  assert.equal(transferEdges.filter((e) => e.fraud).length, R.trailIds.size);
  assert.ok(g.nodes.length > 0);
  assert.ok(g.edges.some((e) => e.kind === 'carry'));

  // Global node conservation and Person 2 freeze-interface structural compatibility:
  const nodeIds = new Set(g.nodes.map((n) => n.id));
  const totalIn = g.nodes.reduce((s, n) => s + n.inflow, 0);
  const totalOut = g.nodes.reduce((s, n) => s + n.outflow, 0);
  const fraudIn = g.nodes.reduce((s, n) => s + n.fraudInflow, 0);
  const fraudOut = g.nodes.reduce((s, n) => s + n.fraudOutflow, 0);
  assert.equal(totalIn, totalOut);
  assert.equal(fraudIn, fraudOut);
  for (const e of g.edges) {
    assert.ok(nodeIds.has(e.source), `missing source node ${e.source}`);
    assert.ok(nodeIds.has(e.target), `missing target node ${e.target}`);
  }
});

test('buildTimeGraph supports Person 2 debit-only freeze edge filtering and carry-edge retention', () => {
  const txs = [
    tx('T1', 'S', 'M', 500, at(9, 0)),
    tx('T2', 'M', 'X', 200, at(10, 0)),
    tx('T3', 'S', 'M', 150, at(10, 30)), // inbound to frozen account stays open
    tx('T4', 'M', 'Y', 300, at(11, 0)),
  ];
  const g = buildTimeGraph(txs, ['T1', 'T2', 'T3', 'T4']);
  const freezeMs = ms(10, 0);

  // Under debit-only freeze on M at 10:00, outgoing transfer edges at t >= freezeMs have effectiveCapacity = 0,
  // while incoming transfers and carry edges remain open.
  const blockedTransfers = g.edges.filter((e) => e.kind === 'transfer' && e.from === 'M' && e.t >= freezeMs);
  const allowedInbound = g.edges.filter((e) => e.kind === 'transfer' && e.to === 'M' && e.t >= freezeMs);
  const carryForM = g.edges.filter((e) => e.kind === 'carry' && e.from === 'M');

  assert.deepEqual(blockedTransfers.map((e) => e.id), ['T2', 'T4']);
  assert.deepEqual(allowedInbound.map((e) => e.id), ['T3']);
  assert.equal(carryForM.length, 3);
  assert.ok(carryForM.every((e) => e.capacity === Infinity && e.t < e.tNext));
});

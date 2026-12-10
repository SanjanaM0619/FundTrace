import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as attributionModule from '../src/attribution.js';
import { envelope } from '../src/attribution.js';
import { detect, ledgerFor } from '../src/detect.js';

const at = (h, m = 0) => `2026-11-20T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`;
const ms = (h, m = 0) => Date.parse(at(h, m));
const tx = (id, from, to, amount, time) => ({ id, from, to, amount, timestamp: time });

function makeLedgerMap(acct, balance, txs, fraudIds) {
  return {
    [acct]: ledgerFor(
      acct,
      balance,
      txs.filter((x) => x.from === acct || x.to === acct),
      new Set(fraudIds),
    ),
  };
}

function assertEnvelopeInvariants(res) {
  const posBal = Math.max(res.balance, 0);
  const provable = res.min;
  const contested = res.max - res.min;
  const unlinked = posBal - res.max;

  assert.ok(provable >= 0);
  assert.ok(contested >= 0);
  assert.ok(unlinked >= 0);
  assert.ok(Math.abs(provable + contested + unlinked - posBal) <= 1e-9);

  assert.equal(res.min, Math.min(...Object.values(res.policies)));
  assert.equal(res.max, Math.max(...Object.values(res.policies)));
  for (const val of Object.values(res.policies)) {
    assert.ok(val >= res.min - 1e-9 && val <= res.max + 1e-9);
    assert.ok(val >= 0 && val <= posBal + 1e-9);
  }
  assert.equal(res.witnessMin.amount, res.min);
  assert.equal(res.witnessMax.amount, res.max);
  assert.equal(res.bands.length, res.witnessMin.steps.length);
  assert.equal(res.bands.length, res.witnessMax.steps.length);
  for (let i = 0; i < res.bands.length; i++) {
    assert.equal(res.bands[i].min, res.witnessMin.steps[i].value);
    assert.equal(res.bands[i].max, res.witnessMax.steps[i].value);
    assert.equal(res.bands[i].balance, res.witnessMin.steps[i].balance);
  }
}

test('attribution module exports only contracted envelope(ledger, trailIds, accountId, atMs)', () => {
  assert.deepEqual(Object.keys(attributionModule), ['envelope']);
  assert.equal(typeof envelope, 'function');
  assert.equal(envelope.length, 4);
});

test('FIFO vs LIFO divergence, fraudFirst, LIBR, Pro-Rata and Provable/Contested/Unlinked', () => {
  // Account X, opening = 100 (legit):
  //   10:00 T1 fraud +200 -> bal 300
  //   10:10 T2 legit +100 -> bal 400
  //   10:20 T3 debit -150 -> bal 250
  // Hand calculations at 10:20:
  //   fraudFirst: consumes 150 fraud first -> 50 fraud, 200 legit
  //   FIFO:       queue [100L, 200F, 100L] -> -150 takes 100L + 50F -> 150 fraud
  //   LIFO:       stack [100L, 200F, 100L] -> -150 takes 100L (T2) + 50F (T1) -> 150 fraud
  //   Pro-Rata:   pool 200F / 400 (50%) -> -150 removes 75F -> 125 fraud
  //   LIBR:       consumes 150L first (from 200L) -> 200 fraud, 50 legit
  const txs = [
    tx('T1', 'S', 'X', 200, at(10, 0)),
    tx('T2', 'Q', 'X', 100, at(10, 10)),
    tx('T3', 'X', 'P', 150, at(10, 20)),
  ];
  const led = makeLedgerMap('X', 250, txs, ['T1']);
  assert.equal(led.X.opening, 100);

  const res = envelope(led, new Set(['T1']), 'X', ms(10, 20));
  assert.equal(res.balance, 250);
  assert.deepEqual(res.policies, {
    fifo: 150,
    lifo: 150,
    proRata: 125,
    libr: 200,
    fraudFirst: 50,
  });
  assert.equal(res.min, 50); // Provable
  assert.equal(res.max, 200);
  assert.equal(res.max - res.min, 150); // Contested
  assert.equal(Math.max(res.balance, 0) - res.max, 50); // Unlinked
  assertEnvelopeInvariants(res);

  // Now add T4 debit -100 at 10:30 (bal 150) after FIFO/LIFO diverged? Let's test an explicit FIFO != LIFO fixture:
  // Account Y, opening = 0:
  //   10:00 T1 fraud +100
  //   10:10 T2 legit +100
  //   10:20 T3 debit -100
  // FIFO takes T1 (100F) -> 0F remaining.
  // LIFO takes T2 (100L) -> 100F remaining.
  // Pro-Rata (50/50) -> 50F remaining.
  const txs2 = [
    tx('T1', 'S', 'Y', 100, at(10, 0)),
    tx('T2', 'Q', 'Y', 100, at(10, 10)),
    tx('T3', 'Y', 'P', 100, at(10, 20)),
  ];
  const led2 = makeLedgerMap('Y', 100, txs2, ['T1']);
  const res2 = envelope(led2, ['T1'], 'Y', ms(10, 20));
  assert.deepEqual(res2.policies, {
    fifo: 0,
    lifo: 100,
    proRata: 50,
    libr: 100,
    fraudFirst: 0,
  });
  assertEnvelopeInvariants(res2);
});

test('Pro-Rata sequential compounding preserves exact pool ratios and conservation', () => {
  // Opening = 0:
  //   10:00 +100 fraud, 10:05 +100 legit -> 100F, 100L (50%/50%)
  //   10:10 -100 debit -> 50F, 50L
  //   10:15 +100 legit -> 50F, 150L (25%/75%)
  //   10:20 -80 debit -> removes 20F, 60L -> 30F, 90L (bal = 120)
  const txs = [
    tx('T1', 'S', 'P', 100, at(10, 0)),
    tx('T2', 'Q', 'P', 100, at(10, 5)),
    tx('T3', 'P', 'R', 100, at(10, 10)),
    tx('T4', 'Q', 'P', 100, at(10, 15)),
    tx('T5', 'P', 'R', 80, at(10, 20)),
  ];
  const led = makeLedgerMap('P', 120, txs, ['T1']);
  const res = envelope(led, new Set(['T1']), 'P', ms(10, 20));

  assert.equal(res.balance, 120);
  assert.equal(res.policies.proRata, 30);
  assert.equal(res.policies.fifo, 0);
  assert.equal(res.policies.lifo, 100); // T3 pops 100L (T2), T4 pushes 100L, T5 pops 80L -> 100F remains
  assert.equal(res.policies.fraudFirst, 0);
  assert.equal(res.policies.libr, 100);
  assertEnvelopeInvariants(res);
});

test('LIBR caps permanent fraud attribution at lowest intermediate balance (no legit replenishment)', () => {
  // Opening = 0:
  //   10:00 T1 fraud +300 -> bal 300, LIBR 300
  //   10:30 T2 debit -250 -> bal 50,  LIBR drops to 50
  //   11:00 T3 legit +200 -> bal 250, LIBR stays 50 (never replenished by later legit deposit!)
  const txs = [
    tx('T1', 'S', 'Z', 300, at(10, 0)),
    tx('T2', 'Z', 'P', 250, at(10, 30)),
    tx('T3', 'Q', 'Z', 200, at(11, 0)),
  ];
  const led = makeLedgerMap('Z', 250, txs, ['T1']);
  const res = envelope(led, ['T1'], 'Z', ms(11, 0));

  assert.equal(res.balance, 250);
  assert.deepEqual(res.policies, {
    fifo: 50,
    lifo: 50,
    proRata: 50,
    libr: 50,
    fraudFirst: 50,
  });
  assert.equal(res.min, 50);
  assert.equal(res.max, 50);
  assertEnvelopeInvariants(res);
});

test('Negative-balance deficit coverage and overdraft handling never fabricate fraud stock', () => {
  // Account D has opening = -100 (final balance after +250 fraud, -50 debit = +100):
  //   10:00 T1 fraud +250 -> covers 100 deficit, only added = 150 becomes attributable fraudPool!
  //   10:10 T2 debit -50  -> bal = 100 -> 100 fraud remains under all policies.
  const txs = [
    tx('T1', 'S', 'D', 250, at(10, 0)),
    tx('T2', 'D', 'P', 50, at(10, 10)),
  ];
  const led = makeLedgerMap('D', 100, txs, ['T1']);
  assert.equal(led.D.opening, -100);

  const resAtT1 = envelope(led, ['T1'], 'D', ms(10, 0));
  assert.equal(resAtT1.balance, 150);
  assert.equal(resAtT1.min, 150);
  assert.equal(resAtT1.max, 150);
  assertEnvelopeInvariants(resAtT1);

  const resAtT2 = envelope(led, ['T1'], 'D', ms(10, 10));
  assert.equal(resAtT2.balance, 100);
  assert.equal(resAtT2.min, 100);
  assert.equal(resAtT2.max, 100);
  assertEnvelopeInvariants(resAtT2);

  // Overdraft scenario: opening = 0, +100 fraud (10:00), -150 debit (10:10 -> bal -50), +80 legit (10:20 -> bal +30).
  // At 10:10: bal = -50 -> all policies must be 0 (no negative stock).
  // At 10:20: +80 legit covers -50 deficit -> +30 legit remains, fraud stays 0.
  const txsOD = [
    tx('T1', 'S', 'O', 100, at(10, 0)),
    tx('T2', 'O', 'P', 150, at(10, 10)),
    tx('T3', 'Q', 'O', 80, at(10, 20)),
  ];
  const ledOD = makeLedgerMap('O', 30, txsOD, ['T1']);
  const midOD = envelope(ledOD, ['T1'], 'O', ms(10, 10));
  assert.equal(midOD.balance, -50);
  assert.deepEqual(midOD.policies, { fifo: 0, lifo: 0, proRata: 0, libr: 0, fraudFirst: 0 });
  assertEnvelopeInvariants(midOD);

  const endOD = envelope(ledOD, ['T1'], 'O', ms(10, 20));
  assert.equal(endOD.balance, 30);
  assert.deepEqual(endOD.policies, { fifo: 0, lifo: 0, proRata: 0, libr: 0, fraudFirst: 0 });
  assertEnvelopeInvariants(endOD);
});

test('Time cutoff (atMs), equal-timestamp credit-before-debit ordering, and missing/direct ledger shapes', () => {
  // Credit and debit at exact same timestamp 10:00: credit (+200 fraud) is processed before debit (-100).
  // T3 at 12:00 is outside atMs = 10:00.
  const txs = [
    tx('T1', 'S', 'T', 200, at(10, 0)),
    tx('T2', 'T', 'P', 100, at(10, 0)),
    tx('T3', 'T', 'P', 50, at(12, 0)),
  ];
  const led = makeLedgerMap('T', 50, txs, ['T1']);

  // Before any event: returns zeroed envelope with balance = opening (0).
  const before = envelope(led, ['T1'], 'T', ms(9, 59));
  assert.deepEqual(before, {
    min: 0,
    max: 0,
    balance: 0,
    bands: [],
    witnessMin: { policy: 'fraudFirst', amount: 0, steps: [] },
    witnessMax: { policy: 'libr', amount: 0, steps: [] },
    policies: { fifo: 0, lifo: 0, proRata: 0, libr: 0, fraudFirst: 0 },
  });

  // At 10:00: T1 and T2 included, T3 excluded.
  const at10 = envelope(led, ['T1'], 'T', ms(10, 0));
  assert.equal(at10.balance, 100);
  assert.equal(at10.min, 100);
  assert.equal(at10.max, 100);
  assert.equal(at10.bands.length, 2);
  assert.deepEqual(at10.witnessMin.steps.map((s) => [s.txId, s.d, s.balance, s.value]), [
    ['T1', 1, 200, 200],
    ['T2', -1, 100, 100],
  ]);
  assert.deepEqual(at10.witnessMax.steps.map((s) => [s.txId, s.d, s.balance, s.value]), [
    ['T1', 1, 200, 200],
    ['T2', -1, 100, 100],
  ]);

  // Direct single-account ledger object is also accepted, as is missing accountId.
  const direct = envelope(led.T, ['T1'], 'T', ms(10, 0));
  assert.deepEqual(direct, at10);
  assert.deepEqual(envelope(led, ['T1'], 'NOPE', ms(10, 0)).balance, 0);

  // Case-scoped trailIds override: passing empty [] treats T1 as non-fraud.
  const scopedOut = envelope(led, [], 'T', ms(10, 0));
  assert.equal(scopedOut.min, 0);
  assert.equal(scopedOut.max, 0);
  assert.equal(scopedOut.balance, 100);
});

test('Witnesses and bands track step-by-step progression accurately', () => {
  const txs = [
    tx('T1', 'S', 'W', 300, at(10, 0)),
    tx('T2', 'W', 'P', 100, at(10, 10)),
  ];
  const led = makeLedgerMap('W', 400, txs, ['T1']); // opening = 200
  const res = envelope(led, ['T1'], 'W', ms(10, 10));

  assert.deepEqual(res.bands, [
    { t: ms(10, 0), balance: 500, min: 300, max: 300 },
    { t: ms(10, 10), balance: 400, min: 200, max: 300 },
  ]);
  assert.equal(res.witnessMin.policy, 'fraudFirst');
  assert.equal(res.witnessMin.amount, res.min);
  assert.deepEqual(res.witnessMin.steps, [
    { t: ms(10, 0), txId: 'T1', amt: 300, d: 1, fraud: true, balance: 500, value: 300 },
    { t: ms(10, 10), txId: 'T2', amt: 100, d: -1, fraud: false, balance: 400, value: 200 },
  ]);
  assert.equal(res.witnessMax.policy, 'libr');
  assert.equal(res.witnessMax.amount, res.max);
  assert.deepEqual(res.witnessMax.steps, [
    { t: ms(10, 0), txId: 'T1', amt: 300, d: 1, fraud: true, balance: 500, value: 300 },
    { t: ms(10, 10), txId: 'T2', amt: 100, d: -1, fraud: false, balance: 400, value: 300 },
  ]);
});

test('data.json: all 28 accounts (including A26 negative opening) conserve funds and obey envelope bounds', () => {
  const data = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url), 'utf8'));
  const R = detect(data);
  const endMs = Math.max(...R.tx.map((x) => Date.parse(x.timestamp)));

  for (const acc of data.accounts) {
    const res = envelope(R.ledger, R.trailIds, acc.id, endMs);
    assert.equal(res.balance, acc.balance, `${acc.id} final balance mismatch`);
    assertEnvelopeInvariants(res);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { detect } from '../src/detect.js';
import { counterfactuals, evaluateCounterfactual } from '../src/counterfactual.js';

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

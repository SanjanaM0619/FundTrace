import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { generateDataset } from '../scripts/gen.mjs';
import { detect } from '../src/detect.js';

test('gen.mjs: seed 42 size 28 reproduces baseline src/data/data.json exactly', () => {
  const baseline = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url)));
  const { data } = generateDataset({ seed: 42, size: 28 });
  assert.deepEqual(data, baseline);
});

test('gen.mjs: every baseline account has a bank field with Canara Bank default and multiple banks present', () => {
  const baseline = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url)));
  const banks = new Set(baseline.accounts.map(a => a.bank));
  assert.ok(baseline.accounts.every(a => typeof a.bank === 'string' && a.bank.length > 0));
  assert.ok(banks.has('Canara Bank'));
  assert.ok(banks.has('State Bank'));
  assert.ok(banks.size >= 3);
});

test('gen.mjs: scaled dataset accounts have a bank field with Canara Bank default and multiple banks present', () => {
  const { data } = generateDataset({ seed: 1, size: 500, fraudRate: 0.06 });
  const banks = new Set(data.accounts.map(a => a.bank));
  assert.ok(data.accounts.every(a => typeof a.bank === 'string' && a.bank.length > 0));
  assert.ok(banks.has('Canara Bank'));
  assert.ok(banks.has('State Bank'));
  assert.ok(banks.size >= 3);
});

test('gen.mjs: scaled generation is deterministic, covers all 6 fraud patterns, and outputs valid labels', () => {
  const a = generateDataset({ seed: 1, size: 500, fraudRate: 0.06 });
  const b = generateDataset({ seed: 1, size: 500, fraudRate: 0.06 });
  assert.deepEqual(a, b);
  assert.equal(a.data.accounts.length, 500);
  assert.equal(Object.keys(a.labels.accounts).length, 500);

  const fraudEntries = Object.values(a.labels.accounts).filter(x => x.isFraud);
  assert.ok(fraudEntries.length >= 20, `Expected >=20 fraud accounts, got ${fraudEntries.length}`);

  const patterns = new Set(fraudEntries.map(x => x.pattern));
  for (const p of ['cycle', 'structuring', 'dormant_spike', 'kyc_mismatch', 'pass_through_mule', 'fast_hop']) {
    assert.ok(patterns.has(p), `Missing planted pattern: ${p}`);
  }

  // Confirm transactions are sorted by timestamp then ID and detect() runs cleanly
  const tx = a.data.transactions;
  for (let i = 1; i < tx.length; i++) {
    const cmp = tx[i - 1].timestamp.localeCompare(tx[i].timestamp) || tx[i - 1].id.localeCompare(tx[i].id);
    assert.ok(cmp <= 0, `Out-of-order transaction at index ${i}`);
  }
  const R = detect(a.data);
  const rules = new Set(R.flags.map(f => f.rule));
  assert.ok(rules.has('Cycle detection'));
  assert.ok(rules.has('Structuring (smurfing)'));
  assert.ok(rules.has('Dormant spike'));
  assert.ok(rules.has('KYC mismatch'));
  assert.ok(rules.has('Pass-through ratio'));
  assert.ok(rules.has('Hop speed'));
});

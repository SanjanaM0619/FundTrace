import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runGym } from '../src/gym.js';
import { counterfactuals } from '../src/counterfactual.js';
import { detect } from '../src/detect.js';

test('Stubs: scores.json has one [0,1] score per baseline account plus _note', () => {
  const data = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url)));
  const scores = JSON.parse(fs.readFileSync(new URL('../src/data/scores.json', import.meta.url)));
  assert.equal(typeof scores._note, 'string');
  for (const a of data.accounts) {
    assert.equal(typeof scores[a.id], 'number', `Missing score for ${a.id}`);
    assert.ok(scores[a.id] >= 0 && scores[a.id] <= 1, `Score out of [0,1] for ${a.id}`);
  }
});

test('Stubs: runGym returns agreed { detectedByRules, detectedByModel, notes } shape', () => {
  const res = runGym({ name: 'test-stub' });
  assert.equal(typeof res.detectedByRules, 'boolean');
  assert.equal(typeof res.detectedByModel, 'boolean');
  assert.equal(typeof res.notes, 'string');
});

test('Stubs: counterfactuals returns agreed list shape', () => {
  const data = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url)));
  const R = detect(data);
  const list = counterfactuals(R.flags[0], data);
  assert.ok(Array.isArray(list) && list.length > 0);
  for (const item of list) {
    assert.ok('alertId' in item);
    assert.equal(typeof item.change, 'string');
    assert.equal(typeof item.stillFires, 'boolean');
    assert.equal(typeof item.explanation, 'string');
  }
});

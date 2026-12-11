import fs from 'node:fs';
import { runGymSuite } from '../src/gym.js';

const results = runGymSuite();
fs.mkdirSync('ml', { recursive: true });
fs.writeFileSync('ml/gym-results.json', JSON.stringify(results, null, 2) + '\n');

for (const s of results.scenarios) {
  console.log(`\n=== ${s.scenario} (seeds ${s.seeds.join(',')}, threshold=${s.modelThreshold}) ===`);
  console.log('Before:', {
    rules: s.before.rules,
    model: s.before.model,
    targetRecallRules: s.before.targetRecallRules,
    targetRecallModel: s.before.targetRecallModel,
  });
  console.log('After :', {
    rules: s.after.rules,
    model: s.after.model,
    targetRecallRules: s.after.targetRecallRules,
    targetRecallModel: s.after.targetRecallModel,
  });
  console.log('Delta :', s.delta);
}

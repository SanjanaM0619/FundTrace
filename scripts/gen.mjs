import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateDataset } from '../src/generator.js';

export { generateDataset };

function parseArgs(argv) {
  const opts = { seed: 42, size: 28, rate: 0.06, out: null, labels: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--seed' && argv[i + 1] !== undefined) opts.seed = Number(argv[++i]);
    else if (a === '--size' && argv[i + 1] !== undefined) opts.size = Number(argv[++i]);
    else if (a === '--rate' && argv[i + 1] !== undefined) opts.rate = Number(argv[++i]);
    else if (a === '--out' && argv[i + 1] !== undefined) opts.out = argv[++i];
    else if (a === '--labels' && argv[i + 1] !== undefined) opts.labels = argv[++i];
  }
  return opts;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  const { data, labels } = generateDataset({ seed: opts.seed, size: opts.size, fraudRate: opts.rate });
  const outPath = opts.out || `ml/data/seed-${opts.seed}.json`;
  const defaultLabels = outPath.includes('seed-')
    ? outPath.replace(/seed-([^/\\]+)\.json$/, 'labels-$1.json')
    : outPath.replace(/\.json$/i, '-labels.json');
  const finalLabelsPath = opts.labels || (defaultLabels === outPath ? outPath + '.labels.json' : defaultLabels);

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.mkdirSync(path.dirname(finalLabelsPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(data, null, 1));
  fs.writeFileSync(finalLabelsPath, JSON.stringify(labels, null, 1));

  const fraudCount = Object.values(labels.accounts).filter(x => x.isFraud).length;
  console.log(`Generated ${data.accounts.length} accounts (${fraudCount} labeled fraud), ${data.transactions.length} transactions -> ${outPath} & ${finalLabelsPath}`);
}

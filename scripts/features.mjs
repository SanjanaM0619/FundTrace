import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFeatures, FEATURE_COLUMNS, featuresToCsv } from '../src/features.js';

export { buildFeatures, FEATURE_COLUMNS, featuresToCsv };

function parseArgs(argv) {
  const opts = { inPath: null, labelsPath: null, outPath: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--in' && argv[i + 1]) opts.inPath = argv[++i];
    else if (a === '--labels' && argv[i + 1]) opts.labelsPath = argv[++i];
    else if (a === '--out' && argv[i + 1]) opts.outPath = argv[++i];
  }
  return opts;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.inPath) {
    const dataset = JSON.parse(fs.readFileSync(opts.inPath, 'utf8'));
    const labels = opts.labelsPath && fs.existsSync(opts.labelsPath)
      ? JSON.parse(fs.readFileSync(opts.labelsPath, 'utf8'))
      : null;
    const rows = buildFeatures(dataset);
    const outPath = opts.outPath || opts.inPath.replace(/\.json$/i, '.csv');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, featuresToCsv(rows, labels));
    console.log(`Exported ${rows.length} rows -> ${outPath}`);
  } else {
    for (let s = 1; s <= 8; s++) {
      const inPath = `ml/data/seed-${s}.json`;
      const labelsPath = `ml/data/labels-${s}.json`;
      const outPath = `ml/data/features-seed-${s}.csv`;
      if (!fs.existsSync(inPath)) continue;
      const dataset = JSON.parse(fs.readFileSync(inPath, 'utf8'));
      const labels = fs.existsSync(labelsPath) ? JSON.parse(fs.readFileSync(labelsPath, 'utf8')) : null;
      const rows = buildFeatures(dataset);
      fs.writeFileSync(outPath, featuresToCsv(rows, labels));
      console.log(`Exported ${rows.length} rows -> ${outPath}`);
    }
    if (fs.existsSync('src/data/data.json')) {
      const base = JSON.parse(fs.readFileSync('src/data/data.json', 'utf8'));
      const rows = buildFeatures(base);
      fs.mkdirSync('ml/data', { recursive: true });
      fs.writeFileSync('ml/data/features-baseline.csv', featuresToCsv(rows, null));
      console.log(`Exported ${rows.length} rows -> ml/data/features-baseline.csv`);
    }
  }
}

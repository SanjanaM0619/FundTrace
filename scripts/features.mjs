import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG, detect } from '../src/detect.js';

const D = 864e5;
const ts = x => new Date(x.timestamp).getTime();

export const FEATURE_COLUMNS = [
  'pass_through_ratio',
  'inflow_to_income',
  'near_limit_count',
  'fastest_hop_min',
  'in_degree',
  'out_degree',
  'days_dormant',
];

/**
 * Build per-account feature rows from an in-memory { accounts, transactions } dataset.
 * Never imports data.json directly. Uses CONFIG and detect() for shared thresholds and ordering.
 *
 * @param {{ accounts: object[], transactions: object[] }} dataset
 * @returns {Array<object>}
 */
export function buildFeatures(dataset) {
  const { accounts, transactions } = dataset;
  const R = detect({ accounts, transactions });
  const tx = R.tx; // already sorted by timestamp then transaction ID

  const limit = CONFIG.STRUCTURING_LIMIT ?? 50000;
  const near = CONFIG.STRUCTURING_NEAR ?? 0.8 * limit;
  const end = tx.length ? ts(tx[tx.length - 1]) : 0;

  const inn = {};
  const out = {};
  for (const t of tx) {
    (out[t.from] ??= []).push(t);
    (inn[t.to] ??= []).push(t);
  }

  return accounts.map(a => {
    const inTxs = inn[a.id] || [];
    const outTxs = out[a.id] || [];
    const allTxs = [...inTxs, ...outTxs].sort((p, q) => ts(p) - ts(q) || (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));

    const passThroughRatio = +(R.pass[a.id]?.ratio ?? 0).toFixed(6);

    const inflow30d = inTxs
      .filter(t => end - ts(t) <= 30 * D)
      .reduce((s, t) => s + t.amount, 0);
    const inflowToIncome = a.declaredMonthlyIncome > 0
      ? +(inflow30d / a.declaredMonthlyIncome).toFixed(6)
      : 0;

    const nearLimitCount = outTxs.filter(t => t.amount >= near && t.amount < limit).length;

    const hops = inTxs
      .map(t => R.hop[t.id])
      .filter(m => m !== null && m !== undefined);
    const fastestHopMin = hops.length ? Math.min(...hops) : 1440;

    const inDegree = new Set(inTxs.map(t => t.from)).size;
    const outDegree = new Set(outTxs.map(t => t.to)).size;

    let daysDormant = 0;
    if (allTxs.length && a.lastActiveDate) {
      const gap = Math.floor((ts(allTxs[0]) - new Date(a.lastActiveDate).getTime()) / D);
      daysDormant = Math.max(0, gap);
    }

    return {
      accountId: a.id,
      pass_through_ratio: passThroughRatio,
      inflow_to_income: inflowToIncome,
      near_limit_count: nearLimitCount,
      fastest_hop_min: fastestHopMin,
      in_degree: inDegree,
      out_degree: outDegree,
      days_dormant: daysDormant,
      rule_risk: R.risk[a.id]?.score ?? 0,
      rule_flagged: R.byAcc[a.id]?.length ? 1 : 0,
    };
  });
}

export function featuresToCsv(rows, labels = null) {
  const header = ['account_id', ...FEATURE_COLUMNS, 'rule_risk', 'rule_flagged', 'is_fraud', 'pattern'];
  const accLabels = labels?.accounts || {};
  const lines = [header.join(',')];
  for (const row of rows) {
    const lbl = accLabels[row.accountId] || {};
    const isFraud = lbl.isFraud === true ? 1 : lbl.isFraud === false ? 0 : '';
    const pattern = lbl.pattern ?? '';
    lines.push([
      row.accountId,
      row.pass_through_ratio,
      row.inflow_to_income,
      row.near_limit_count,
      row.fastest_hop_min,
      row.in_degree,
      row.out_degree,
      row.days_dormant,
      row.rule_risk,
      row.rule_flagged,
      isFraud,
      pattern,
    ].join(','));
  }
  return lines.join('\n') + '\n';
}

function parseArgs(argv) {
  const opts = { inPath: null, labelsPath: null, outPath: null, allSeeds: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--in' && argv[i + 1]) opts.inPath = argv[++i];
    else if (a === '--labels' && argv[i + 1]) opts.labelsPath = argv[++i];
    else if (a === '--out' && argv[i + 1]) opts.outPath = argv[++i];
    else if (a === '--all-seeds') opts.allSeeds = true;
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
    // Default: export CSVs for ml/data/seed-{1..8}.json and baseline src/data/data.json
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

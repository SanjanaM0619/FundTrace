import { CONFIG, detect } from './detect.js';

const D = 864e5;
const ts = x => new Date(x.timestamp).getTime();
const idCmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byTsId = (a, b) => ts(a) - ts(b) || idCmp(a.id || '', b.id || '');
const isSettledNonSelf = t => t && t.from !== t.to && (t.status === undefined || t.status === 'settled');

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
  if (!dataset || !Array.isArray(dataset.accounts) || dataset.accounts.length === 0) {
    return [];
  }
  const { accounts, transactions } = dataset;
  const validTxs = (Array.isArray(transactions) ? transactions : []).filter(isSettledNonSelf).sort(byTsId);
  // Guard empty settled transaction lists before calling detect() (detect() requires >= 1 transaction).
  const R = validTxs.length > 0
    ? detect({ accounts, transactions: validTxs })
    : { pass: {}, hop: {}, risk: {}, byAcc: {} };
  const tx = validTxs;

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

import { buildFeatures, FEATURE_COLUMNS } from '../scripts/features.mjs';

function avgPathLength(n) {
  if (n > 2) return 2 * (Math.log(n - 1) + 0.5772156649) - (2 * (n - 1)) / n;
  if (n === 2) return 1;
  return 0;
}

function treeDepth(tree, vec) {
  let node = 0;
  let depth = 0;
  while (tree.children_left[node] !== -1) {
    const featIdx = tree.features_map[tree.feature[node]];
    if (vec[featIdx] <= tree.threshold[node]) {
      node = tree.children_left[node];
    } else {
      node = tree.children_right[node];
    }
    depth += 1;
  }
  return depth + avgPathLength(tree.n_node_samples[node]);
}

/**
 * Score one feature vector using an exported scikit-learn IsolationForest JSON model.
 * Matches `-clf.score_samples([x])` min-max normalized using training-set bounds.
 *
 * @param {number[]} vec
 * @param {object} model
 * @returns {number} Anomaly score in [0, 1]
 */
export function scoreVector(vec, model) {
  let sumDepth = 0;
  for (const tree of model.trees) {
    sumDepth += treeDepth(tree, vec);
  }
  const meanDepth = sumDepth / model.trees.length;
  const rawAnomaly = Math.pow(2, -meanDepth / model.c_max_samples);
  const span = model.raw_max - model.raw_min;
  if (span <= 1e-12) return 0;
  return Math.min(1, Math.max(0, (rawAnomaly - model.raw_min) / span));
}

/**
 * Score every account in an in-memory { accounts, transactions } dataset.
 * Never imports data.json directly.
 *
 * @param {{ accounts: object[], transactions: object[] }} dataset
 * @param {object} model - Exported IsolationForest JSON model (from src/data/model.json)
 * @returns {Record<string, { score: number, ruleRisk: number, hybridScore: number, features: object }>}
 */
export function scoreDataset(dataset, model) {
  const rows = buildFeatures(dataset);
  const cols = model.features || FEATURE_COLUMNS;
  const wRule = model.hybrid_weights?.rule ?? 0.85;
  const wModel = model.hybrid_weights?.model ?? 0.15;

  const out = {};
  for (const row of rows) {
    const vec = cols.map(c => row[c]);
    const score = +scoreVector(vec, model).toFixed(4);
    const ruleNorm = Math.min(1, Math.max(0, row.rule_risk / 100));
    const hybridScore = +(wRule * ruleNorm + wModel * score).toFixed(4);
    out[row.accountId] = { score, ruleRisk: row.rule_risk, hybridScore, features: row };
  }
  return out;
}

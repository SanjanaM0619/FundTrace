import { detect } from './detect.js';
import { buildFeatures, FEATURE_COLUMNS } from './features.js';

const ts = x => new Date(x.timestamp).getTime();
const idCmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byTsId = (a, b) => ts(a) - ts(b) || idCmp(a.id || '', b.id || '');
const isSettledNonSelf = t => t && t.from !== t.to && (t.status === undefined || t.status === 'settled');

const DEFAULT_THRESHOLD = 0.668824;

function validateModel(model) {
  if (!model || typeof model !== 'object' || Array.isArray(model)) {
    return 'ML model is missing.';
  }
  if (!Array.isArray(model.trees) || model.trees.length === 0) {
    return 'ML model must include a non-empty trees array.';
  }
  if (typeof model.c_max_samples !== 'number' || !Number.isFinite(model.c_max_samples) || model.c_max_samples <= 0) {
    return 'ML model has invalid c_max_samples.';
  }
  if (typeof model.raw_min !== 'number' || !Number.isFinite(model.raw_min) ||
      typeof model.raw_max !== 'number' || !Number.isFinite(model.raw_max)) {
    return 'ML model has invalid raw_min/raw_max normalization bounds.';
  }
  for (let i = 0; i < model.trees.length; i++) {
    const t = model.trees[i];
    if (!t || typeof t !== 'object' ||
        !Array.isArray(t.children_left) || t.children_left.length === 0 ||
        !Array.isArray(t.children_right) || t.children_right.length === 0 ||
        !Array.isArray(t.feature) || !Array.isArray(t.threshold) ||
        !Array.isArray(t.n_node_samples) || !Array.isArray(t.features_map)) {
      return `ML model tree at index ${i} is malformed.`;
    }
  }
  return null;
}

function avgPathLength(n) {
  if (n > 2) return 2 * (Math.log(n - 1) + 0.5772156649) - (2 * (n - 1)) / n;
  if (n === 2) return 1;
  return 0;
}

function treeDepth(tree, vec) {
  let node = 0;
  let depth = 0;
  const maxNodes = tree.children_left.length;
  while (depth <= maxNodes) {
    if (!Number.isInteger(node) || node < 0 || node >= maxNodes) return Number.NaN;
    const left = tree.children_left[node];
    if (left === -1) {
      const samples = tree.n_node_samples[node];
      if (typeof samples !== 'number' || !Number.isFinite(samples) || samples < 0) {
        return Number.NaN;
      }
      return depth + avgPathLength(samples);
    }
    const right = tree.children_right[node];
    const featIdx = tree.features_map[tree.feature[node]];
    const featVal = vec[featIdx];
    const thresh = tree.threshold[node];
    if (typeof featVal !== 'number' || !Number.isFinite(featVal) ||
        typeof thresh !== 'number' || !Number.isFinite(thresh)) {
      return Number.NaN;
    }
    node = featVal <= thresh ? left : right;
    depth += 1;
  }
  return Number.NaN;
}

/**
 * Score one feature vector using an exported scikit-learn IsolationForest JSON model.
 * Matches `-clf.score_samples([x])` min-max normalized using training-set bounds.
 * Returns null if the model, vector, or traversed tree node is invalid or non-finite.
 *
 * @param {number[]} vec
 * @param {object} model
 * @returns {number | null} Anomaly score in [0, 1], or null if invalid/non-finite
 */
export function scoreVector(vec, model) {
  if (!Array.isArray(vec) || validateModel(model) !== null) return null;
  let sumDepth = 0;
  for (const tree of model.trees) {
    const d = treeDepth(tree, vec);
    if (!Number.isFinite(d)) return null;
    sumDepth += d;
  }
  const meanDepth = sumDepth / model.trees.length;
  const rawAnomaly = Math.pow(2, -meanDepth / model.c_max_samples);
  if (!Number.isFinite(rawAnomaly)) return null;
  const span = model.raw_max - model.raw_min;
  if (span <= 1e-12) return 0;
  const normalized = Math.min(1, Math.max(0, (rawAnomaly - model.raw_min) / span));
  return Number.isFinite(normalized) ? normalized : null;
}

/**
 * Score every account in an in-memory { accounts, transactions } dataset.
 * Never imports data.json directly.
 * Returns {} without fabricating scores when:
 *  - dataset/accounts is missing or empty,
 *  - model is missing or invalid,
 *  - zero valid settled non-self transactions exist (does not score zeroed vectors).
 * Omits any individual account whose computed score is invalid or non-finite.
 *
 * @param {{ accounts: object[], transactions: object[] }} dataset
 * @param {object} model - Exported IsolationForest JSON model (from src/data/model.json)
 * @returns {Record<string, { score: number, ruleRisk: number, hybridScore: number, features: object }>}
 */
export function scoreDataset(dataset, model) {
  if (!dataset || !Array.isArray(dataset.accounts) || dataset.accounts.length === 0) {
    return {};
  }
  if (validateModel(model) !== null) {
    return {};
  }
  const validTxs = (Array.isArray(dataset.transactions) ? dataset.transactions : [])
    .filter(isSettledNonSelf)
    .sort(byTsId);
  if (validTxs.length === 0) {
    return {};
  }

  const rows = buildFeatures({ accounts: dataset.accounts, transactions: validTxs });
  const cols = Array.isArray(model.features) && model.features.length > 0 ? model.features : FEATURE_COLUMNS;
  const wRule = typeof model.hybrid_weights?.rule === 'number' && Number.isFinite(model.hybrid_weights.rule)
    ? model.hybrid_weights.rule
    : 0.85;
  const wModel = typeof model.hybrid_weights?.model === 'number' && Number.isFinite(model.hybrid_weights.model)
    ? model.hybrid_weights.model
    : 0.15;

  const out = {};
  for (const row of rows) {
    if (typeof row?.accountId !== 'string' || !row.accountId) continue;
    const vec = cols.map(c => row[c]);
    const rawScore = scoreVector(vec, model);
    if (typeof rawScore !== 'number' || !Number.isFinite(rawScore)) {
      continue;
    }
    const score = +rawScore.toFixed(4);
    const ruleNorm = Math.min(1, Math.max(0, row.rule_risk / 100));
    const hybridScore = +(wRule * ruleNorm + wModel * score).toFixed(4);
    out[row.accountId] = { score, ruleRisk: row.rule_risk, hybridScore, features: row };
  }
  return out;
}

/**
 * Recalculate account-level ML scores on any live dataset snapshot (e.g. bankStore.getState()),
 * map ML-alerted accounts to rule-detected transaction evidence when present, and keep
 * account-level ML alerts clearly separated from rule-based transaction alerts.
 *
 * Handles missing/empty accounts, empty settled non-self transactions, missing/invalid models,
 * and missing or non-finite individual account scores explicitly without fabricating zero scores.
 * Deterministic rule evidence (`ruleFlaggedAccounts`, `ruleTrailIds`) is computed whenever valid
 * settled non-self transactions exist, independent of ML model/score availability.
 *
 * @param {{ accounts: object[], transactions: object[] }} dataset
 * @param {object} model
 * @param {number} [threshold]
 * @param {{ mlScores?: Record<string, { score?: number, hybridScore?: number, ruleRisk?: number } | number> }} [options]
 * @returns {{
 *   available: boolean,
 *   reason: string | null,
 *   threshold: number,
 *   mlAlerts: Array<object>,
 *   scoresByAccount: Record<string, number>,
 *   missingScoreAccounts: string[],
 *   ruleFlaggedAccounts: string[],
 *   ruleTrailIds: string[]
 * }}
 */
export function evaluateMlWithEvidence(dataset, model, threshold, options = {}) {
  const effectiveThreshold = typeof threshold === 'number' && Number.isFinite(threshold)
    ? threshold
    : (typeof model?.alert_threshold === 'number' && Number.isFinite(model.alert_threshold)
      ? model.alert_threshold
      : DEFAULT_THRESHOLD);

  const accounts = Array.isArray(dataset?.accounts) ? dataset.accounts : [];
  const accountIds = accounts
    .map(a => a?.id)
    .filter(id => typeof id === 'string' && id.length > 0)
    .sort(idCmp);
  const rawTxs = Array.isArray(dataset?.transactions) ? dataset.transactions : [];
  const validTxs = rawTxs.filter(isSettledNonSelf).sort(byTsId);

  if (accounts.length === 0 || validTxs.length === 0) {
    return {
      available: false,
      reason: accounts.length === 0
        ? 'No accounts provided; ML and rule evaluation skipped (no scores fabricated).'
        : 'No settled non-self transactions provided; ML scores unavailable (no scores fabricated).',
      threshold: effectiveThreshold,
      mlAlerts: [],
      scoresByAccount: {},
      missingScoreAccounts: accountIds,
      ruleFlaggedAccounts: [],
      ruleTrailIds: [],
    };
  }

  const cleanDs = { accounts, transactions: validTxs };
  const R = detect(cleanDs);
  const ruleFlaggedAccounts = Object.keys(R.risk).sort(idCmp);
  const ruleTrailIds = [...R.trailIds].sort(idCmp);

  const hasInjectedScores = options && Object.prototype.hasOwnProperty.call(options, 'mlScores') &&
    options.mlScores && typeof options.mlScores === 'object' && !Array.isArray(options.mlScores);

  if (!hasInjectedScores) {
    const modelError = validateModel(model);
    if (modelError !== null) {
      return {
        available: false,
        reason: `ML scores unavailable: ${modelError}`,
        threshold: effectiveThreshold,
        mlAlerts: [],
        scoresByAccount: {},
        missingScoreAccounts: accountIds,
        ruleFlaggedAccounts,
        ruleTrailIds,
      };
    }
  }

  const mlScores = hasInjectedScores ? options.mlScores : scoreDataset(cleanDs, model);

  const scoresByAccount = {};
  const missingScoreAccounts = [];
  const mlAlerts = [];

  for (const acc of cleanDs.accounts) {
    if (!acc || typeof acc.id !== 'string' || !acc.id) continue;
    const entry = Object.prototype.hasOwnProperty.call(mlScores, acc.id) ? mlScores[acc.id] : undefined;
    const score = typeof entry === 'number' ? entry : entry?.score;

    if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 1) {
      missingScoreAccounts.push(acc.id);
      continue;
    }

    scoresByAccount[acc.id] = score;

    if (score >= effectiveThreshold) {
      const accFlags = R.byAcc[acc.id] || [];
      const ruleNames = [...new Set(accFlags.map(f => f.rule))];
      const accountTxIds = validTxs
        .filter(t => t.from === acc.id || t.to === acc.id)
        .map(t => t.id);
      const ruleTxSet = new Set(accFlags.flatMap(f => f.txIds || []));
      // Include trail transactions touching this account even if attached via another case flag
      for (const txId of accountTxIds) {
        if (R.trailIds.has(txId)) ruleTxSet.add(txId);
      }

      const ruleRisk = typeof entry?.ruleRisk === 'number' && Number.isFinite(entry.ruleRisk)
        ? entry.ruleRisk
        : (R.risk[acc.id]?.score ?? 0);
      const hybridScore = typeof entry?.hybridScore === 'number' && Number.isFinite(entry.hybridScore)
        ? entry.hybridScore
        : null;

      mlAlerts.push({
        accountId: acc.id,
        score,
        hybridScore,
        ruleRisk,
        mlOnly: accFlags.length === 0,
        ruleNames,
        ruleTxIds: [...ruleTxSet].sort(idCmp),
        accountTxIds,
      });
    }
  }

  missingScoreAccounts.sort(idCmp);
  mlAlerts.sort((a, b) => b.score - a.score || idCmp(a.accountId, b.accountId));

  const hasAnyValidScore = Object.keys(scoresByAccount).length > 0;
  let reason = null;
  if (!hasAnyValidScore) {
    reason = 'ML scores unavailable for all accounts (missing or non-finite scores; no scores fabricated).';
  } else if (missingScoreAccounts.length > 0) {
    reason = `ML scores unavailable for account(s): ${missingScoreAccounts.join(', ')} (excluded rather than zero-filled).`;
  }

  return {
    available: hasAnyValidScore,
    reason,
    threshold: effectiveThreshold,
    mlAlerts,
    scoresByAccount,
    missingScoreAccounts,
    ruleFlaggedAccounts,
    ruleTrailIds,
  };
}

import defaultModel from '../data/model.json' with { type: 'json' };
import { CONFIG as ENGINE_CONFIG, detect, groupCases } from '../detect.js';
import { evaluateMlWithEvidence, scoreDataset } from '../ml.js';
import { buildTimeGraph } from '../timegraph.js';
import { toBackendAccounts, toBackendTransactions } from './attributionAdapter.js';

/**
 * Default detection threshold CONFIG bound to Person 1's detect.js CONFIG.
 */
export const DEFAULT_DETECTION_CONFIG = {
  hopSpeedMaxMinutes: ENGINE_CONFIG.HOP_FAST_MIN ?? 60,
  hopMaxBonus: ENGINE_CONFIG.HOP_MAX_BONUS ?? 10
};

export const UNSUPPORTED_FIXED_RULES_INFO = [
  'Cycle detection: ≥ ₹1,00,000, 3–6 hops within 24h (fixed in src/detect.js)',
  'Structuring (smurfing): ≥ 5 outbound transfers in [₹40,000, ₹50,000) within 24h (fixed in src/detect.js)',
  'Dormant spike: > 180 inactive days & ≥ ₹2,00,000 24h inflow (fixed in src/detect.js)',
  'KYC mismatch: trailing 30d inflow > 3× declared monthly income (fixed in src/detect.js)',
  'Pass-through ratio: ≥ ₹2,00,000 inflow & sent/received ≥ 90% (fixed in src/detect.js)',
  'Separability (MIXED_INTERLEAVE_LIMIT = 2, MIXED_RATIO = 0.8): module-level CONFIG inside detect() (fixed)'
];

let injectedEngine = null;
let injectedScoreProvider = null;
let injectedModelProvider = null;

function normalizeBackendAccountsForEngines(accounts = []) {
  return toBackendAccounts(accounts).map((acc) => ({
    ...acc,
    declaredMonthlyIncome:
      acc.declaredMonthlyIncome === null || acc.externalSource === 'PAYDEMO' || acc.source === 'paydemo'
        ? (typeof acc.declaredMonthlyIncome === 'number' ? acc.declaredMonthlyIncome : null)
        : (acc.declaredMonthlyIncome ?? 100000),
    lastActiveDate: acc.lastActiveDate ?? '2026-01-01',
    // Preserve real P2 statuses; never coerce dashboard SIMULATED_HOLD into P2 'frozen'
    status: acc.status === 'frozen' ? 'frozen' : (acc.status === 'dormant' ? 'dormant' : 'active')
  }));
}

/**
 * Registers the external detection engine. Defaults to Person 1's real detect() + groupCases().
 */
export function registerDetectionEngine(fn) {
  injectedEngine = typeof fn === 'function' ? fn : null;
}

/**
 * Optional override for ML score provider:
 * fn(accounts, transactions, context) => Record<accountId, number> | evaluateMlWithEvidenceResult
 */
export function registerScoreProvider(fn) {
  injectedScoreProvider = typeof fn === 'function' ? fn : null;
}

/**
 * Optional override for ML model provider (defaults to src/data/model.json).
 */
export function registerModelProvider(fn) {
  injectedModelProvider = typeof fn === 'function' ? fn : null;
}

/**
 * Runs Person 3's scoreDataset() + evaluateMlWithEvidence() on the live dataset snapshot.
 * Never fabricates 0 or 0.5 for missing/unavailable scores.
 */
export function runMlScoring({
  accounts = [],
  transactions = [],
  model = undefined,
  threshold = undefined,
  options = undefined
}) {
  const backendAccounts = normalizeBackendAccountsForEngines(accounts);
  const backendTxs = toBackendTransactions(transactions);
  const effectiveModel =
    model !== undefined
      ? model
      : injectedModelProvider
        ? injectedModelProvider()
        : defaultModel;

  if (injectedScoreProvider) {
    const custom = injectedScoreProvider(backendAccounts, backendTxs, {
      model: effectiveModel,
      threshold,
      options
    });
    if (custom && typeof custom === 'object' && 'scoresByAccount' in custom && 'available' in custom) {
      return custom;
    }
    return evaluateMlWithEvidence(
      { accounts: backendAccounts, transactions: backendTxs },
      effectiveModel,
      threshold,
      { ...(options || {}), mlScores: custom || {} }
    );
  }

  // Compute live IsolationForest scores directly via scoreDataset + evaluateMlWithEvidence
  const liveDataset = { accounts: backendAccounts, transactions: backendTxs };
  const datasetScores = effectiveModel ? scoreDataset(liveDataset, effectiveModel) : {};
  const evaluation = evaluateMlWithEvidence(
    liveDataset,
    effectiveModel,
    threshold,
    options || (Object.keys(datasetScores).length > 0 ? { mlScores: datasetScores } : undefined)
  );

  return {
    ...evaluation,
    datasetScores
  };
}

/**
 * Built-in adapter wrapping Person 1's real src/detect.js (detect + groupCases)
 * and src/timegraph.js (buildTimeGraph) without modifying detection logic.
 */
export function runBackendDetectionEngine(accounts = [], transactions = [], config = DEFAULT_DETECTION_CONFIG) {
  const backendAccounts = normalizeBackendAccountsForEngines(accounts);
  const backendTxs = toBackendTransactions(transactions);

  if (backendAccounts.length === 0 || backendTxs.length === 0) {
    return [];
  }

  const R = detect({ accounts: backendAccounts, transactions: backendTxs });
  const effectiveCfg = {
    ...ENGINE_CONFIG,
    HOP_FAST_MIN: config?.hopSpeedMaxMinutes ?? ENGINE_CONFIG.HOP_FAST_MIN,
    HOP_MAX_BONUS: config?.hopMaxBonus ?? ENGINE_CONFIG.HOP_MAX_BONUS
  };
  const cases = groupCases(R, effectiveCfg);
  const timeGraph = buildTimeGraph(backendTxs, R.trailIds);
  const transferEdges = timeGraph.edges.filter((e) => e.kind === 'transfer');

  const flagById = new Map(R.flags.map((f) => [f.id, f]));
  const txById = new Map(R.tx.map((t) => [t.id, t]));

  return cases.map((c) => {
    const allFlags = c.allFlagIds.map((fid) => flagById.get(fid)).filter(Boolean);
    const primaryAccountId = c.flags[0]?.accounts[0] || c.accounts[0];
    const caseAccountSet = new Set(c.accounts);

    const caseEdges = transferEdges
      .filter((e) => c.txIds.includes(e.txId) || (caseAccountSet.has(e.from) && caseAccountSet.has(e.to) && e.fraud))
      .map((e) => ({
        id: e.id,
        source: e.from,
        target: e.to,
        txId: e.txId,
        amount: e.amount,
        channel: e.channel,
        timestamp: txById.get(e.txId)?.timestamp || new Date(e.t).toISOString()
      }));

    const evidenceTxIds = [...new Set([...c.txIds, ...caseEdges.map((e) => e.txId)])];
    const lastHopTs = evidenceTxIds
      .map((id) => txById.get(id)?.timestamp)
      .filter(Boolean)
      .sort()
      .at(-1);

    const ruleRisk = Number(Math.min(1, c.score / 100).toFixed(2));
    const reasons = [...new Set(allFlags.map((f) => f.rule))];

    return {
      caseId: c.id,
      accountId: primaryAccountId,
      ruleRisk,
      status: 'OPEN',
      detectedAt: lastHopTs || new Date().toISOString(),
      lastHopTimestamp: lastHopTs || new Date().toISOString(),
      reasons,
      reasonDetails: allFlags.map((f) => ({
        ruleId: f.rule,
        label: f.rule,
        severity: f.w >= 35 ? 'HIGH' : f.w >= 25 ? 'MEDIUM' : 'LOW',
        detail: f.why,
        observedTxIds: f.txIds || []
      })),
      evidenceTxIds,
      relatedAccountIds: c.accounts,
      graphEdges: caseEdges,
      trailIds: new Set(evidenceTxIds),
      globalTrailIds: R.trailIds,
      ledger: R.ledger,
      holds: R.holds,
      modelOutputs: {
        ruleEngineScore: ruleRisk,
        mlAnomalyScore: null,
        note: 'Rule score supplied by src/detect.js; ML score computed live by src/ml.js.'
      },
      assumptions: [
        `MIXED_INTERLEAVE_LIMIT = ${effectiveCfg.MIXED_INTERLEAVE_LIMIT}, MIXED_RATIO = ${effectiveCfg.MIXED_RATIO} (${effectiveCfg.MIXED_B_FROM}).`,
        `Case score weights: cycle ${effectiveCfg.WEIGHTS.cycle}, structuring ${effectiveCfg.WEIGHTS.structuring}, dormant ${effectiveCfg.WEIGHTS.dormant}, kyc ${effectiveCfg.WEIGHTS.kyc}.`
      ],
      uncertainty: R.holds
        .filter((h) => caseAccountSet.has(h.id) && h.mixed)
        .map((h) => `${h.id} is marked mixed (requires account-level review).`)
    };
  });
}

// Auto-register Person 1's real detection engine at module load
registerDetectionEngine(runBackendDetectionEngine);

/**
 * Runs deterministic rule detection AND live Person 3 ML scoring.
 * Never fabricates 0 or 0.5 when ML scores are unavailable or missing for an account.
 */
export function runDetectionIntegration({
  accounts = [],
  transactions = [],
  config = DEFAULT_DETECTION_CONFIG,
  mlModel = undefined,
  mlThreshold = undefined,
  mlOptions = undefined
}) {
  const mlEvaluation = runMlScoring({
    accounts,
    transactions,
    model: mlModel,
    threshold: mlThreshold,
    options: mlOptions
  });

  const mlScores = mlEvaluation.scoresByAccount || {};
  const missingSet = new Set(mlEvaluation.missingScoreAccounts || []);

  const rawFindings = injectedEngine
    ? injectedEngine(accounts, transactions, config)
    : runBackendDetectionEngine(accounts, transactions, config);

  const findings = rawFindings.map((f) => {
    const hasValidScore =
      mlEvaluation.available &&
      !missingSet.has(f.accountId) &&
      Object.prototype.hasOwnProperty.call(mlScores, f.accountId) &&
      typeof mlScores[f.accountId] === 'number' &&
      Number.isFinite(mlScores[f.accountId]);

    const mlScore = hasValidScore ? mlScores[f.accountId] : null;
    return {
      ...f,
      mlScore,
      mlMissing: mlScore === null,
      mlUnavailableReason: mlScore === null ? mlEvaluation.reason : null,
      modelOutputs: {
        ...f.modelOutputs,
        ruleEngineScore: f.modelOutputs?.ruleEngineScore ?? f.ruleRisk,
        mlAnomalyScore: mlScore,
        mlAvailable: mlEvaluation.available,
        note:
          mlScore !== null
            ? 'Rule score from src/detect.js; live ML anomaly score from src/ml.js (synthetic model).'
            : mlEvaluation.reason || 'ML anomaly score unavailable (not fabricated).'
      }
    };
  });

  return {
    findings,
    mlScores,
    mlStatus: {
      available: Boolean(mlEvaluation.available),
      reason: mlEvaluation.reason ?? null,
      threshold: mlEvaluation.threshold,
      mlAlerts: mlEvaluation.mlAlerts || [],
      missingScoreAccounts: mlEvaluation.missingScoreAccounts || [],
      ruleFlaggedAccounts: mlEvaluation.ruleFlaggedAccounts || [],
      ruleTrailIds: mlEvaluation.ruleTrailIds || [],
      source: injectedScoreProvider ? 'INJECTED_ML' : mlEvaluation.available ? 'BACKEND_ML_JS' : 'UNAVAILABLE',
      syntheticBaselineNote: 'Synthetic baseline & IsolationForest model (src/data/data.json, src/data/model.json)'
    },
    source: injectedEngine === runBackendDetectionEngine ? 'BACKEND_DETECT_JS' : 'EXTERNAL_ENGINE'
  };
}

/**
 * Compares new findings vs previous findings to isolate genuinely new alerts & rules.
 */
export function diffDetectionAlerts(previousFindings = [], nextFindings = []) {
  const prevMap = new Map(previousFindings.map((f) => [f.caseId, f]));
  const newAlerts = [];

  for (const next of nextFindings) {
    const prev = prevMap.get(next.caseId);
    if (!prev) {
      newAlerts.push({
        caseId: next.caseId,
        accountId: next.accountId,
        kind: 'NEW_CASE',
        firedRules: [...next.reasons],
        newTxIds: [...next.evidenceTxIds]
      });
      continue;
    }

    const newRules = next.reasons.filter((r) => !prev.reasons.includes(r));
    const newTxIds = next.evidenceTxIds.filter((txId) => !prev.evidenceTxIds.includes(txId));

    if (newRules.length > 0 || newTxIds.length > 0) {
      newAlerts.push({
        caseId: next.caseId,
        accountId: next.accountId,
        kind: newRules.length > 0 ? 'NEW_RULE' : 'NEW_EVIDENCE',
        firedRules: newRules.length > 0 ? newRules : next.reasons.slice(-1),
        newTxIds
      });
    }
  }

  return newAlerts;
}

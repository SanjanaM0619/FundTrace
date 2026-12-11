import defaultScores from '../../sample_data/scores.json';
import { CONFIG as ENGINE_CONFIG, detect, groupCases } from '../detect.js';
import { buildTimeGraph } from '../timegraph.js';
import { toBackendAccounts, toBackendTransactions } from './attributionAdapter.js';

/**
 * Default detection threshold CONFIG bound to Person 1's detect.js CONFIG
 * and threshold controls.
 */
export const DEFAULT_DETECTION_CONFIG = {
  structuringAmountMax: 50000,
  passThroughRatioMin: 0.9,
  hopSpeedMaxMinutes: ENGINE_CONFIG.HOP_FAST_MIN ?? 60,
  dormantSpikeMinAmount: 200000,
  kycMismatchMinAmount: 40000,
  cycleLoopSensitivity: 0.7
};

let injectedEngine = null;
let injectedScoreProvider = null;

/**
 * Registers the external detection engine. Defaults to Person 1's real detect() + groupCases().
 */
export function registerDetectionEngine(fn) {
  injectedEngine = typeof fn === 'function' ? fn : null;
}

/**
 * Allows final integration to inject Person 3's real ML score provider:
 * fn(accounts, transactions) => Record<accountId, number>
 */
export function registerScoreProvider(fn) {
  injectedScoreProvider = typeof fn === 'function' ? fn : null;
}

/**
 * Built-in adapter wrapping Person 1's real src/detect.js (detect + groupCases)
 * and src/timegraph.js (buildTimeGraph) without modifying detection logic.
 */
export function runBackendDetectionEngine(accounts = [], transactions = [], config = DEFAULT_DETECTION_CONFIG) {
  const backendAccounts = toBackendAccounts(accounts).map((acc) => ({
    ...acc,
    declaredMonthlyIncome: acc.declaredMonthlyIncome ?? 100000,
    lastActiveDate: acc.lastActiveDate ?? '2026-01-01',
    status: acc.status === 'SIMULATED_HOLD' ? 'frozen' : (acc.status ?? 'active')
  }));
  const backendTxs = toBackendTransactions(transactions);

  if (backendAccounts.length === 0 || backendTxs.length === 0) {
    return [];
  }

  const R = detect({ accounts: backendAccounts, transactions: backendTxs });
  const effectiveCfg = {
    ...ENGINE_CONFIG,
    HOP_FAST_MIN: config?.hopSpeedMaxMinutes ?? ENGINE_CONFIG.HOP_FAST_MIN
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

    // Include trail transfer edges and intra-case edges for graph visualization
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
      // Real backend references for attribution/freeze/interbank adapters
      trailIds: new Set(evidenceTxIds),
      globalTrailIds: R.trailIds,
      ledger: R.ledger,
      holds: R.holds,
      modelOutputs: {
        ruleEngineScore: ruleRisk,
        mlAnomalyScore: null,
        note: 'Rule score supplied by src/detect.js; ML score mocked until Person 3 integration.'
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
 * Runs detection integration via the registered real detection engine (or injected override).
 * ML anomaly scores remain mocked via sample_data/scores.json until Person 3 delivers scores.json.
 */
export function runDetectionIntegration({
  accounts = [],
  transactions = [],
  config = DEFAULT_DETECTION_CONFIG
}) {
  const mlScores = injectedScoreProvider
    ? injectedScoreProvider(accounts, transactions)
    : { ...defaultScores };

  const rawFindings = injectedEngine
    ? injectedEngine(accounts, transactions, config)
    : runBackendDetectionEngine(accounts, transactions, config);

  const findings = rawFindings.map((f) => {
    const mlScore = mlScores[f.accountId] ?? f.mlScore ?? 0.5;
    return {
      ...f,
      mlScore,
      modelOutputs: {
        ...f.modelOutputs,
        ruleEngineScore: f.modelOutputs?.ruleEngineScore ?? f.ruleRisk,
        mlAnomalyScore: mlScore
      }
    };
  });

  return {
    findings,
    mlScores,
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

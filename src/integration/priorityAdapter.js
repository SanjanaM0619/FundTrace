import { getAttributionEnvelope } from './attributionAdapter.js';

/**
 * Transparent, documented weights and assumptions for Priority Queue ordering.
 * Priority = Risk Likelihood × Amount at Risk × Urgency
 */
export const PRIORITY_WEIGHTS_AND_ASSUMPTIONS = {
  formula: 'Priority = Risk Likelihood × Amount at Risk × Urgency',
  ruleWeight: 0.55,
  mlWeight: 0.45,
  contestedFactor: 0.5,
  urgencyMinFloor: 0.15,
  urgencyHalfLifeMinutes: 45,
  assumptions: [
    'Risk Likelihood combines external Rule Risk (55%) and ML Anomaly Score (45%).',
    'Amount at Risk equals Provable hold + 50% of Contested amount from the attribution envelope.',
    'Urgency follows an exponential stoppable-money decay curve: U(t) = 0.15 + 0.85 × exp(-t / 45m), where t is minutes since the last observed hop.'
  ]
};

/**
 * Stoppable-money urgency curve in [0.15, 1.0].
 * Newer hops have higher stoppable-money urgency.
 */
export function computeStoppableUrgency(lastHopTimestamp, simulatedTime) {
  const refMs = Date.parse(simulatedTime || '') || Date.now();
  const hopMs = Date.parse(lastHopTimestamp || '');
  if (Number.isNaN(hopMs)) return 0.75;
  const elapsedMinutes = Math.max(0, (refMs - hopMs) / 60000);
  const { urgencyMinFloor, urgencyHalfLifeMinutes } = PRIORITY_WEIGHTS_AND_ASSUMPTIONS;
  const urgency = urgencyMinFloor + (1 - urgencyMinFloor) * Math.exp(-elapsedMinutes / urgencyHalfLifeMinutes);
  return Number(Math.min(1, Math.max(urgencyMinFloor, urgency)).toFixed(3));
}

export function getPriorityLevel(priorityScore) {
  if (priorityScore >= 75000) return 'CRITICAL';
  if (priorityScore >= 40000) return 'HIGH';
  if (priorityScore >= 18000) return 'MEDIUM';
  return 'LOW';
}

/**
 * Builds the Investigator Priority Investigation Queue, comparing
 * Priority ordering vs Raw Risk-Score ordering.
 */
export function buildPriorityQueue({
  findings = [],
  mlScores = {},
  accounts = [],
  transactions = [],
  simulatedTime,
  caseStatusOverrides = {},
  ledger = null
}) {
  const { ruleWeight, mlWeight, contestedFactor } = PRIORITY_WEIGHTS_AND_ASSUMPTIONS;

  const enriched = findings.map((finding) => {
    const ruleRisk = Number(finding.ruleRisk ?? finding.modelOutputs?.ruleEngineScore ?? 0);
    const rawMl =
      Object.prototype.hasOwnProperty.call(mlScores, finding.accountId)
        ? mlScores[finding.accountId]
        : finding.mlScore;
    const hasMlScore = typeof rawMl === 'number' && Number.isFinite(rawMl);
    const mlScore = hasMlScore ? rawMl : null;
    const riskLikelihood = hasMlScore
      ? Number((ruleWeight * ruleRisk + mlWeight * mlScore).toFixed(4))
      : Number(ruleRisk.toFixed(4));

    const envelope = getAttributionEnvelope(finding.caseId, accounts, transactions, finding, {
      ledger,
      simulatedTime,
      trailIds: finding.evidenceTxIds
    });
    const provable = Number(envelope?.bands?.provable ?? envelope?.min ?? 0);
    const contested = Number(
      envelope?.bands?.contested ?? Math.max(0, (envelope?.max ?? provable) - provable)
    );
    const unlinked = Number(
      envelope?.bands?.unlinked ?? Math.max(0, Math.max(envelope?.balance ?? 0, 0) - (envelope?.max ?? 0))
    );
    const amountAtRisk = Math.round(provable + contestedFactor * contested);

    const urgency = computeStoppableUrgency(finding.lastHopTimestamp || finding.detectedAt, simulatedTime);
    const priorityScore = Math.round(riskLikelihood * amountAtRisk * urgency);

    return {
      caseId: finding.caseId,
      accountId: finding.accountId,
      ruleRisk,
      mlScore,
      mlMissing: !hasMlScore,
      riskLikelihood,
      provable,
      contested,
      unlinked,
      amountAtRisk,
      urgency,
      priorityScore,
      priorityLevel: getPriorityLevel(priorityScore),
      reasons: finding.reasons || [],
      status: caseStatusOverrides[finding.caseId] || finding.status || 'OPEN',
      finding,
      envelope
    };
  });

  // Compute raw risk-score ordering (descending by riskLikelihood)
  const byRawRisk = [...enriched].sort((a, b) => b.riskLikelihood - a.riskLikelihood);
  const rawRankMap = new Map(byRawRisk.map((item, idx) => [item.caseId, idx + 1]));

  // Sort by Priority formula (descending by priorityScore)
  const byPriority = [...enriched].sort((a, b) => b.priorityScore - a.priorityScore);

  return byPriority.map((item, idx) => {
    const priorityRank = idx + 1;
    const rawRiskRank = rawRankMap.get(item.caseId);
    return {
      ...item,
      priorityRank,
      rawRiskRank,
      rankShift: rawRiskRank - priorityRank
    };
  });
}

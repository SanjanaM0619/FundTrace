import defaultFindings from '../../sample_data/detection_results.json';
import defaultScores from '../../sample_data/scores.json';

/**
 * Default detection threshold CONFIG exposed to S3 Threshold Sliders.
 * At final integration, Person 1's CONFIG object is bound through this adapter.
 */
export const DEFAULT_DETECTION_CONFIG = {
  structuringAmountMax: 50000,
  passThroughRatioMin: 0.75,
  hopSpeedMaxMinutes: 15,
  dormantSpikeMinAmount: 50000,
  kycMismatchMinAmount: 40000,
  cycleLoopSensitivity: 0.7
};

let injectedEngine = null;
let injectedScoreProvider = null;

/**
 * Allows final integration to inject Person 1's real detection engine:
 * fn(accounts, transactions, config) => Array<DetectionFinding>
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
 * Runs detection integration against supplied mock outputs (or injected engine).
 * Does NOT implement fraud detection algorithms itself; in standalone mode it
 * maps pre-supplied Person 1/3 mock outputs and applies CONFIG sensitivity filters
 * plus simulated post-load transfer event notifications for live UI reactivity.
 */
export function runDetectionIntegration({
  accounts = [],
  transactions = [],
  config = DEFAULT_DETECTION_CONFIG,
  baselineTxIds = new Set(),
  simulatedTime
}) {
  const mlScores = injectedScoreProvider
    ? injectedScoreProvider(accounts, transactions)
    : { ...defaultScores };

  if (injectedEngine) {
    const engineFindings = injectedEngine(accounts, transactions, config);
    return { findings: engineFindings, mlScores, source: 'EXTERNAL_ENGINE' };
  }

  // Standalone mock integration: evaluate supplied Person 1 findings against CONFIG
  const mergedConfig = { ...DEFAULT_DETECTION_CONFIG, ...config };
  const txById = new Map(transactions.map((t) => [t.txId, t]));
  const accById = new Map(accounts.map((a) => [a.accountId, a]));

  const findings = defaultFindings
    .map((f) => {
      // Check which reason rules remain active under the current CONFIG slider values
      const activeReasons = f.reasons.filter((reason) => {
        if (reason === 'STRUCTURING_SMURFING') {
          const evTxs = f.evidenceTxIds.map((id) => txById.get(id)).filter(Boolean);
          return evTxs.some((t) => t.amount <= mergedConfig.structuringAmountMax) || mergedConfig.structuringAmountMax >= 45000;
        }
        if (reason === 'PASS_THROUGH_RATIO') {
          return mergedConfig.passThroughRatioMin <= 0.95;
        }
        if (reason === 'HOP_SPEED') {
          return mergedConfig.hopSpeedMaxMinutes >= 5;
        }
        if (reason === 'DORMANT_SPIKE') {
          const evTxs = f.evidenceTxIds.map((id) => txById.get(id)).filter(Boolean);
          return evTxs.some((t) => t.amount >= mergedConfig.dormantSpikeMinAmount);
        }
        if (reason === 'KYC_MISMATCH') {
          const evTxs = f.evidenceTxIds.map((id) => txById.get(id)).filter(Boolean);
          return evTxs.some((t) => t.amount >= mergedConfig.kycMismatchMinAmount);
        }
        if (reason === 'CYCLE_LOOP') {
          return mergedConfig.cycleLoopSensitivity >= 0.35;
        }
        return true;
      });

      const scaleFactor = activeReasons.length / Math.max(1, f.reasons.length);
      const adjustedRuleRisk = Number(Math.min(0.99, Math.max(0.1, f.ruleRisk * (0.4 + 0.6 * scaleFactor))).toFixed(2));
      const mlScore = mlScores[f.accountId] ?? f.modelOutputs?.mlAnomalyScore ?? 0.5;

      return {
        ...f,
        reasons: activeReasons.length > 0 ? activeReasons : f.reasons.slice(0, 1),
        ruleRisk: adjustedRuleRisk,
        mlScore,
        modelOutputs: {
          ...f.modelOutputs,
          ruleEngineScore: adjustedRuleRisk,
          mlAnomalyScore: mlScore
        }
      };
    })
    .filter((f) => f.reasons.length > 0);

  // Reflect any new user-initiated or CSV-imported transactions that cross configured mock thresholds
  // into mock findings so live transfer alerts & CSV re-analysis can be demonstrated without building a real engine.
  const newTxs = transactions.filter((t) => !baselineTxIds.has(t.txId));
  for (const tx of newTxs) {
    const toAcc = accById.get(tx.to);
    const fromAcc = accById.get(tx.from);
    const existingCase = findings.find((f) => f.accountId === tx.to || f.accountId === tx.from);

    let firedRule = null;
    if (toAcc?.status === 'DORMANT' && tx.amount >= mergedConfig.dormantSpikeMinAmount) {
      firedRule = 'DORMANT_SPIKE';
    } else if (
      (toAcc?.kycTier === 'EXPIRED_KYC' || toAcc?.kycTier === 'MIN_KYC') &&
      tx.amount >= mergedConfig.kycMismatchMinAmount
    ) {
      firedRule = 'KYC_MISMATCH';
    } else if (tx.amount >= 40000 && tx.amount <= mergedConfig.structuringAmountMax) {
      firedRule = 'STRUCTURING_SMURFING';
    } else if (existingCase) {
      firedRule = 'HOP_SPEED';
    } else if (tx.amount >= mergedConfig.kycMismatchMinAmount * 1.5) {
      firedRule = 'PASS_THROUGH_RATIO';
    }

    if (!firedRule) continue;

    if (existingCase) {
      if (!existingCase.evidenceTxIds.includes(tx.txId)) {
        existingCase.evidenceTxIds = [...existingCase.evidenceTxIds, tx.txId];
      }
      if (!existingCase.reasons.includes(firedRule)) {
        existingCase.reasons = [...existingCase.reasons, firedRule];
      }
      existingCase.lastHopTimestamp = tx.timestamp || simulatedTime || existingCase.lastHopTimestamp;
      existingCase.ruleRisk = Number(Math.min(0.99, existingCase.ruleRisk + 0.04).toFixed(2));
      existingCase.reasonDetails = [
        ...(existingCase.reasonDetails || []),
        {
          ruleId: firedRule,
          label: firedRule,
          severity: 'HIGH',
          detail: `Mock integration alert on ${tx.txId} (${tx.from} -> ${tx.to}, amount ${tx.amount} via ${tx.channel}).`,
          observedTxIds: [tx.txId]
        }
      ];
      existingCase.graphEdges = [
        ...(existingCase.graphEdges || []),
        {
          id: `E-${tx.txId}`,
          source: tx.from,
          target: tx.to,
          txId: tx.txId,
          amount: tx.amount,
          channel: tx.channel,
          timestamp: tx.timestamp
        }
      ];
    } else {
      const targetId = toAcc ? toAcc.accountId : tx.to;
      const mlScore = mlScores[targetId] ?? 0.64;
      findings.push({
        caseId: `CASE-LIVE-${tx.txId}`,
        accountId: targetId,
        ruleRisk: 0.72,
        mlScore,
        status: 'OPEN',
        detectedAt: tx.timestamp || simulatedTime || new Date().toISOString(),
        lastHopTimestamp: tx.timestamp || simulatedTime || new Date().toISOString(),
        reasons: [firedRule],
        reasonDetails: [
          {
            ruleId: firedRule,
            label: firedRule,
            severity: 'HIGH',
            detail: `Mock integration trigger for live transfer ${tx.txId} (${tx.from} -> ${tx.to}, ${tx.amount} via ${tx.channel}).`,
            observedTxIds: [tx.txId]
          }
        ],
        evidenceTxIds: [tx.txId],
        relatedAccountIds: [tx.from, tx.to],
        graphEdges: [
          {
            id: `E-${tx.txId}`,
            source: tx.from,
            target: tx.to,
            txId: tx.txId,
            amount: tx.amount,
            channel: tx.channel,
            timestamp: tx.timestamp
          }
        ],
        modelOutputs: {
          ruleEngineScore: 0.72,
          mlAnomalyScore: mlScore,
          note: 'Simulated mock integration output for newly submitted ledger activity.'
        },
        assumptions: ['Mock integration adapter triggered on simulated ledger update.'],
        uncertainty: ['Full multi-hop attribution pending external engine re-run.']
      });
    }
  }

  return { findings, mlScores, source: 'MOCK_ADAPTER' };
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

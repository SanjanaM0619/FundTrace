import {
  formatAccountDisplayLabel,
  formatCurrency,
  getTypologyLabel,
  maskAccountId,
  resolveTypology
} from './utils/typology.js';

/**
 * F5 – Deterministic Investigation Report generator (no LLM narratives).
 * Keeps Observed Facts strictly separate from Model Outputs, Assumptions, and Unresolved Uncertainty.
 */
export function generateInvestigationReport({
  finding,
  account = null,
  transactions = [],
  envelope = null,
  minFreezeSet = null,
  notices = [],
  priorityItem = null,
  simulatedTime
}) {
  if (!finding) {
    throw new Error('A detection finding is required to generate an investigation report.');
  }

  const txMap = new Map(transactions.map((t) => [t.id ?? t.txId, t]));
  const evidenceTransactions = (finding.evidenceTxIds || [])
    .map((id) => txMap.get(id))
    .filter(Boolean);

  const extractWitnessIds = (witness) => {
    if (Array.isArray(witness)) return witness;
    if (witness && Array.isArray(witness.steps)) {
      return witness.steps.map((s) => s.id ?? s.txId).filter(Boolean);
    }
    return [];
  };

  const witnessMinRecords = extractWitnessIds(envelope?.witnessMin)
    .map((id) => txMap.get(id))
    .filter(Boolean);
  const witnessMaxRecords = extractWitnessIds(envelope?.witnessMax)
    .map((id) => txMap.get(id))
    .filter(Boolean);

  const detectionExplanations = (finding.reasonDetails && finding.reasonDetails.length > 0
    ? finding.reasonDetails
    : (finding.reasons || []).map((r) => ({
        ruleId: r,
        label: getTypologyLabel(r),
        severity: 'MEDIUM',
        detail: `Flagged under external detection rule ${getTypologyLabel(r)}.`,
        observedTxIds: finding.evidenceTxIds || []
      }))
  ).map((item) => ({
    ...item,
    typologyLabel: getTypologyLabel(item.ruleId || item.label)
  }));

  const relatedNotices = notices.filter((n) => n.caseId === finding.caseId);

  // Deterministic, rule-mapped suggested actions (no LLM)
  const suggestedActions = [];
  const reasonSet = new Set((finding.reasons || []).map((r) => resolveTypology(r).id));
  const provable = Number(envelope?.bands?.provable ?? envelope?.min ?? 0);
  const contested = Number(envelope?.bands?.contested ?? 0);

  if (provable > 0 && minFreezeSet?.accounts?.length) {
    suggestedActions.push(
      `Place simulated preventive hold up to provable floor (${formatCurrency(provable)}) across minimum freeze set: ${minFreezeSet.accounts.map((id) => formatAccountDisplayLabel(id)).join(', ')}.`
    );
  }
  if (contested > 0) {
    suggestedActions.push(
      `Issue Request More Information via Bank Inbox for contested funds (${formatCurrency(contested)}) to obtain invoice/counterparty documentation.`
    );
  }
  if (reasonSet.has('KYC_MISMATCH')) {
    suggestedActions.push(
      `Escalate KYC re-verification for ${formatAccountDisplayLabel(finding.accountId, account)} (current tier: ${account?.kycTier || 'UNKNOWN'}).`
    );
  }
  if (reasonSet.has('DORMANT_SPIKE')) {
    suggestedActions.push(
      `Confirm customer authorization on reactivated account ${formatAccountDisplayLabel(finding.accountId, account)} to rule out account takeover.`
    );
  }
  if (reasonSet.has('CYCLE_LOOP')) {
    suggestedActions.push(
      `Coordinate multi-bank lien packets across cycle counterparties (${(finding.relatedAccountIds || []).map((id) => formatAccountDisplayLabel(id)).join(' -> ')}).`
    );
  }
  if (suggestedActions.length === 0) {
    suggestedActions.push('Continue monitoring ledger velocity and review supporting transaction witnesses.');
  }

  return {
    reportId: `RPT-${finding.caseId}`,
    disclaimer: 'SIMULATED INVESTIGATION REPORT — DETERMINISTIC TEMPLATE FROM SUPPLIED ENGINE OUTPUTS',
    generatedAt: simulatedTime || new Date().toISOString(),
    caseDetails: {
      caseId: finding.caseId,
      status: priorityItem?.status || finding.status || 'OPEN',
      detectedAt: finding.detectedAt,
      lastHopTimestamp: finding.lastHopTimestamp || finding.detectedAt,
      priorityScore: priorityItem?.priorityScore ?? null,
      priorityLevel: priorityItem?.priorityLevel ?? null,
      priorityRank: priorityItem?.priorityRank ?? null,
      rawRiskRank: priorityItem?.rawRiskRank ?? null
    },
    accountDetails: {
      accountId: finding.accountId,
      maskedAccountId: formatAccountDisplayLabel(finding.accountId, account),
      holderName: account?.holderName || 'Unavailable',
      bankName: account?.bankName || 'Unknown Bank',
      branch: account?.branch || 'Unknown Branch',
      kycTier: account?.kycTier || 'UNKNOWN',
      accountType: account?.accountType || 'UNKNOWN',
      balance: account?.balanceAvailable === false ? null : account?.balance ?? envelope?.balance ?? 0,
      balanceAvailable: account?.balanceAvailable !== false,
      accountStatus: account?.status || 'UNKNOWN'
    },
    observedFacts: {
      transactionEvidence: evidenceTransactions,
      relatedAccountIds: (finding.relatedAccountIds || []).map((id) => ({
        raw: id,
        masked: formatAccountDisplayLabel(id)
      })),
      supportingWitnessRecords: {
        witnessMin: witnessMinRecords,
        witnessMax: witnessMaxRecords
      },
      interBankNoticesCount: relatedNotices.length
    },
    detectionExplanations,
    modelOutputs: {
      ruleEngineScore: finding.modelOutputs?.ruleEngineScore ?? finding.ruleRisk ?? 0,
      mlAnomalyScore:
        finding.modelOutputs?.mlAnomalyScore !== undefined
          ? finding.modelOutputs.mlAnomalyScore
          : priorityItem?.mlScore ?? null,
      combinedLikelihood: priorityItem?.riskLikelihood ?? null,
      note: finding.modelOutputs?.note || 'Supplied by external detection and ML engines.'
    },
    attributionResults: envelope
      ? {
          min: envelope.min,
          max: envelope.max,
          balance: envelope.balance,
          bands: { ...envelope.bands },
          policies: Array.isArray(envelope.policies)
            ? [...envelope.policies]
            : Object.entries(envelope.policies || {}).map(([policy, amt]) => `${policy}: ${formatCurrency(amt)}`),
          minFreezeSet: minFreezeSet || null
        }
      : null,
    assumptions: [...(finding.assumptions || [])],
    uncertainty: [...(finding.uncertainty || [])],
    suggestedActions
  };
}

export function formatReportAsMarkdown(report) {
  const lines = [
    `# Investigation Report: ${report.caseDetails.caseId}`,
    `> ${report.disclaimer}`,
    ``,
    `- **Report ID:** ${report.reportId}`,
    `- **Generated At (Simulated):** ${report.generatedAt}`,
    `- **Case Status:** ${report.caseDetails.status}`,
    `- **Priority Level:** ${report.caseDetails.priorityLevel ?? 'N/A'} (Score: ${report.caseDetails.priorityScore ?? 'N/A'})`,
    ``,
    `## 1. Account Details`,
    `- **Account:** ${report.accountDetails.maskedAccountId} (${report.accountDetails.holderName})`,
    `- **Institution:** ${report.accountDetails.bankName} — ${report.accountDetails.branch}`,
    `- **KYC / Type:** ${report.accountDetails.kycTier} / ${report.accountDetails.accountType}`,
    `- **Current Balance:** ${report.accountDetails.balanceAvailable === false ? 'Unavailable' : formatCurrency(report.accountDetails.balance)}`,
    ``,
    `## 2. Observed Facts — Transaction Evidence`,
    ...report.observedFacts.transactionEvidence.map(
      (tx) =>
        `- \`${tx.txId}\` | ${tx.timestamp} | ${formatAccountDisplayLabel(tx.from)} -> ${formatAccountDisplayLabel(tx.to)} | ${formatCurrency(tx.amount)} (${tx.channel})`
    ),
    ``,
    `### Supporting Witness Records`,
    `- **Minimum Bound Witnesses:** ${report.observedFacts.supportingWitnessRecords.witnessMin.map((t) => t.txId).join(', ') || 'None'}`,
    `- **Maximum Bound Witnesses:** ${report.observedFacts.supportingWitnessRecords.witnessMax.map((t) => t.txId).join(', ') || 'None'}`,
    ``,
    `## 3. Detection Explanations (External Rule Outputs)`,
    ...report.detectionExplanations.map(
      (d) => `- **[${d.typologyLabel}]** (${d.severity}): ${d.detail}`
    ),
    ``,
    `## 4. Model Outputs (Separate from Observed Facts)`,
    `- **Rule Engine Score:** ${report.modelOutputs.ruleEngineScore}`,
    `- **ML Anomaly Score:** ${report.modelOutputs.mlAnomalyScore !== null && report.modelOutputs.mlAnomalyScore !== undefined ? report.modelOutputs.mlAnomalyScore : 'Unavailable (missing)'}`,
    `- **Note:** ${report.modelOutputs.note}`,
    ``,
    `## 5. Attribution Results`,
    report.attributionResults
      ? [
          `- **Provable:** ${formatCurrency(report.attributionResults.bands.provable)}`,
          `- **Contested:** ${formatCurrency(report.attributionResults.bands.contested)}`,
          `- **Unlinked:** ${formatCurrency(report.attributionResults.bands.unlinked)}`,
          `- **Min Freeze Set:** ${report.attributionResults.minFreezeSet?.accounts?.map((id) => formatAccountDisplayLabel(id)).join(', ') || 'N/A'} (Cut: ${formatCurrency(report.attributionResults.minFreezeSet?.cutValue ?? 0)})`
        ].join('\n')
      : '- No attribution envelope supplied.',
    ``,
    `## 6. Assumptions`,
    ...(report.assumptions.length ? report.assumptions.map((a) => `- ${a}`) : ['- None specified.']),
    ``,
    `## 7. Unresolved Uncertainty`,
    ...(report.uncertainty.length ? report.uncertainty.map((u) => `- ${u}`) : ['- None specified.']),
    ``,
    `## 8. Suggested Investigative Actions`,
    ...report.suggestedActions.map((s) => `- ${s}`)
  ];

  return lines.join('\n');
}

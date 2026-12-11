import { describe, expect, it } from 'vitest';
import accounts from '../sample_data/accounts.json';
import transactions from '../sample_data/transactions.json';
import findings from '../sample_data/detection_results.json';
import sharedData from '../src/data/data.json';
import { runDetectionIntegration } from '../src/integration/detectionAdapter.js';
import { getAttributionEnvelope, getMinimumFreezeSet } from '../src/integration/attributionAdapter.js';
import { formatReportAsMarkdown, generateInvestigationReport } from '../src/report.js';

describe('Investigation Report (F5)', () => {
  it('generates deterministic structured report keeping facts separate from model outputs and uncertainty', () => {
    const finding = findings[0];
    const account = accounts.find((a) => a.accountId === finding.accountId);
    const envelope = getAttributionEnvelope(finding.caseId, accounts, transactions, finding);
    const minFreezeSet = getMinimumFreezeSet(finding.caseId, accounts, transactions, finding);

    const report = generateInvestigationReport({
      finding,
      account,
      transactions,
      envelope,
      minFreezeSet,
      notices: [],
      simulatedTime: '2026-12-10T10:00:00Z'
    });

    expect(report.caseDetails.caseId).toBe(finding.caseId);
    expect(report.accountDetails.maskedAccountId).toBe('ACC-**02');
    expect(report.observedFacts.transactionEvidence.length).toBe(finding.evidenceTxIds.length);
    expect(report.observedFacts.supportingWitnessRecords.witnessMin.length).toBeGreaterThan(0);
    expect(report.modelOutputs.ruleEngineScore).toBe(finding.ruleRisk);
    expect(report.assumptions.length).toBeGreaterThan(0);
    expect(report.uncertainty.length).toBeGreaterThan(0);
    expect(report.suggestedActions.length).toBeGreaterThan(0);

    const md = formatReportAsMarkdown(report);
    expect(md).toContain('# Investigation Report: CASE-2026-001');
    expect(md).toContain('Observed Facts');
    expect(md).toContain('Model Outputs');
    expect(md).toContain('Unresolved Uncertainty');
  });

  it('generates report cleanly from real detect.js + Person 1 envelope() object policies', () => {
    const det = runDetectionIntegration({
      accounts: sharedData.accounts,
      transactions: sharedData.transactions
    });
    const finding = det.findings[0];
    const account = sharedData.accounts.find((a) => a.id === finding.accountId);
    const envelope = getAttributionEnvelope(finding.caseId, sharedData.accounts, sharedData.transactions, finding, {
      ledger: finding.ledger,
      trailIds: finding.globalTrailIds,
      simulatedTime: '2026-11-20T21:25:00Z'
    });
    const minFreezeSet = getMinimumFreezeSet(finding.caseId, sharedData.accounts, sharedData.transactions, finding, {
      trailIds: finding.trailIds
    });

    const report = generateInvestigationReport({
      finding,
      account,
      transactions: sharedData.transactions,
      envelope,
      minFreezeSet,
      notices: [],
      simulatedTime: '2026-11-20T21:25:00Z'
    });

    expect(report.reportId).toBe(`RPT-${finding.caseId}`);
    expect(Array.isArray(report.attributionResults.policies)).toBe(true);
    expect(report.observedFacts.transactionEvidence.length).toBeGreaterThan(0);
    expect(report.suggestedActions.length).toBeGreaterThan(0);
    expect(formatReportAsMarkdown(report)).toContain(`# Investigation Report: ${finding.caseId}`);
  });
});

import { describe, expect, it } from 'vitest';
import accounts from '../sample_data/accounts.json';
import transactions from '../sample_data/transactions.json';
import findings from '../sample_data/detection_results.json';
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
});

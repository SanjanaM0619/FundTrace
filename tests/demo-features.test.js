import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import sharedData from '../src/data/data.json';
import { bankStore, createBankStore } from '../src/bankStore.js';
import { formatReportAsMarkdown, generateInvestigationReport } from '../src/report.js';
import { runDetectionIntegration } from '../src/integration/detectionAdapter.js';
import { buildPriorityQueue } from '../src/integration/priorityAdapter.js';
import {
  createPayDemoStore,
  mapPayDemoUserToAccount,
  mergeDatasetWithPayDemo,
  normalizePayDemoTransaction,
  runSourceAwareDetection
} from '../src/integration/paydemoAdapter.js';
import { createProportionateDecisionStore } from '../src/integration/proportionateDecisionStore.js';
import {
  ALL_INVESTIGATION_CATEGORIES,
  INVESTIGATION_CATEGORIES,
  classifyFindingCategories
} from '../src/utils/investigationCategories.js';
import { formatAccountDisplayLabel, maskAccountId } from '../src/utils/typology.js';
import InvestigatorDashboard from '../src/components/InvestigatorDashboard.jsx';
import TransactionLedgerView from '../src/components/TransactionLedgerView.jsx';
import AccountDetailModal from '../src/components/AccountDetailModal.jsx';
import InvestigationWorkspace from '../src/components/InvestigationWorkspace.jsx';
import ReportView from '../src/components/ReportView.jsx';
import { AccountInspectContext } from '../src/components/TypologyBadge.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
if (typeof globalThis.ResizeObserver !== 'function') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function setSelectValue(selectEl, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
  setter?.call(selectEl, value);
  selectEl.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('Demo Features 1, 2, 3 Verification Suite', () => {
  let container;
  let root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('Feature 1: classifies real transaction patterns accurately and filters Priority Queue by investigation category with empty fallback', async () => {
    expect(INVESTIGATION_CATEGORIES).toEqual([
      'Rapid fan-out',
      'Layering chain',
      'Circular transfers',
      'Structuring',
      'Sudden large transfer'
    ]);

    const unclassifiedFinding = {
      caseId: 'CASE-UNCLASSIFIED',
      accountId: 'A99',
      reasons: ['KYC mismatch'],
      evidenceTxIds: ['TX-TINY'],
      graphEdges: [{ from: 'A99', to: 'A98' }]
    };
    const tinyTx = [
      { id: 'TX-TINY', from: 'A99', to: 'A98', amount: 1500, timestamp: '2026-11-20T10:00:00Z', status: 'settled' }
    ];
    expect(classifyFindingCategories(unclassifiedFinding, tinyTx)).toEqual([]);

    const det = runDetectionIntegration({
      accounts: sharedData.accounts,
      transactions: sharedData.transactions
    });
    const queue = buildPriorityQueue({
      findings: det.findings,
      mlScores: det.mlScores,
      accounts: sharedData.accounts,
      transactions: sharedData.transactions,
      simulatedTime: '2026-11-20T21:25:00Z'
    });

    await act(async () => {
      root.render(
        React.createElement(InvestigatorDashboard, {
          accounts: sharedData.accounts,
          transactions: sharedData.transactions,
          simulatedTime: '2026-11-20T21:25:00Z',
          priorityQueue: queue,
          findings: det.findings,
          mlStatus: det.mlStatus,
          notices: [],
          auditLog: [],
          thresholdConfig: {}
        })
      );
    });

    const catSelect = container.querySelector('select[aria-label="Active Investigator Case Selector"]');
    expect(catSelect).toBeTruthy();
    const optionTexts = Array.from(catSelect.querySelectorAll('option')).map((o) => o.textContent);
    expect(optionTexts).toEqual(['All Categories', ...INVESTIGATION_CATEGORIES]);

    // Filter by Circular transfers
    await act(async () => {
      setSelectValue(catSelect, 'Circular transfers');
    });
    expect(container.textContent).toContain('CASE-02');

    // Filter across all 5 categories cleanly without crashes
    for (const cat of INVESTIGATION_CATEGORIES) {
      await act(async () => {
        setSelectValue(catSelect, cat);
      });
      expect(catSelect.value).toBe(cat);
    }

    // Render empty queue with Structuring selected -> "No cases in this category"
    await act(async () => {
      root.render(
        React.createElement(InvestigatorDashboard, {
          accounts: bankStore.getState().accounts,
          transactions: [],
          simulatedTime: '2026-11-20T21:25:00Z',
          priorityQueue: [
            {
              caseId: 'CASE-ONLY-KYC',
              accountId: 'A01',
              priorityLevel: 'LOW',
              priorityScore: 20,
              ruleRisk: 0.2,
              mlRisk: null,
              combinedRisk: 0.2,
              urgencyFactor: 0.1,
              status: 'OPEN',
              amountAtRisk: 1000,
              reasons: ['KYC mismatch'],
              finding: unclassifiedFinding
            }
          ],
          findings: [unclassifiedFinding],
          mlStatus: { available: false, mlAlerts: [] },
          notices: [],
          auditLog: [],
          thresholdConfig: {}
        })
      );
    });

    const emptyCheckSelect = container.querySelector('select[aria-label="Active Investigator Case Selector"]');
    await act(async () => {
      setSelectValue(emptyCheckSelect, 'Structuring');
    });
    expect(container.textContent).toContain('No cases in this category');

    await act(async () => {
      setSelectValue(emptyCheckSelect, ALL_INVESTIGATION_CATEGORIES);
    });
    expect(container.textContent).toContain('CASE-ONLY-KYC');
  });

  it('Feature 2: displays PayDemo actual UPI IDs, PD-* IDs, paise->INR amounts, SUCCESS/FAILED/PENDING statuses and PAYDEMO SIMULATED without masking UPI', async () => {
    expect(maskAccountId('A05')).toBe('*05');
    expect(formatAccountDisplayLabel('PD-ravi@canara')).toBe('ravi@canara');

    const okNorm = normalizePayDemoTransaction({
      txnId: 'TXN901',
      fromUpi: 'ravi@canara',
      toUpi: 'anita@sbi',
      amountPaise: 50000,
      timestamp: '2026-12-12T06:30:00Z',
      status: 'SUCCESS',
      channel: 'UPI'
    });
    const failedNorm = normalizePayDemoTransaction({
      txnId: 'TXN902',
      fromUpi: 'ravi@canara',
      toUpi: 'kiran@icici',
      amountPaise: 125000,
      timestamp: '2026-12-12T06:31:00Z',
      status: 'FAILED',
      channel: 'UPI'
    });
    expect(okNorm.ok).toBe(true);
    expect(failedNorm.ok).toBe(true);
    expect(okNorm.tx.amount).toBe(500);
    expect(okNorm.eligibility).toBe('SETTLED');
    expect(failedNorm.eligibility).toBe('TELEMETRY');

    const raviAcc = mapPayDemoUserToAccount({
      upi: 'ravi@canara',
      name: 'Ravi Kumar',
      balance: 4500
    });

    await act(async () => {
      root.render(
        React.createElement(TransactionLedgerView, {
          transactions: [okNorm.tx],
          telemetryEvents: [failedNorm.tx],
          findings: [],
          baselineTxIds: new Set(['T001'])
        })
      );
    });

    expect(container.textContent).toContain('ravi@canara');
    expect(container.textContent).toContain('anita@sbi');
    expect(container.textContent).toContain('PD-TXN901');
    expect(container.textContent).toContain('₹500');
    expect(container.textContent).toContain('SUCCESS');
    expect(container.textContent).toContain('PAYDEMO SIMULATED');
    expect(container.textContent).toContain('PD-TXN902');
    expect(container.textContent).toContain('kiran@icici');
    expect(container.textContent).toContain('FAILED');
    expect(container.textContent).not.toContain('PD-*********ra');

    await act(async () => {
      root.render(
        React.createElement(AccountDetailModal, {
          accountId: 'PD-ravi@canara',
          accounts: [raviAcc],
          transactions: [okNorm.tx],
          findings: [],
          notices: [],
          auditLog: [],
          onClose: () => {},
          onSelectAccount: () => {}
        })
      );
    });
    expect(container.textContent).toContain('ravi@canara');
    expect(container.textContent).toContain('PAYDEMO SIMULATED');
  });

  it('Feature 3: launches FundProportionate Investigation Workspace for clicked account, switches leads, saves decision, and returns to Evidence', async () => {
    const storeSnapshot = bankStore.getState();
    const det = runDetectionIntegration({
      accounts: storeSnapshot.accounts,
      transactions: storeSnapshot.transactions
    });
    const memStore = createProportionateDecisionStore({ storage: null });
    const auditEvents = [];
    let workspaceAccount = null;
    let returnedToEvidence = false;

    function WorkspaceHarness() {
      const [modalAcc, setModalAcc] = React.useState('A05');
      const [wsAcc, setWsAcc] = React.useState(workspaceAccount);
      const [tab, setTab] = React.useState('evidence');

      if (wsAcc) {
        return React.createElement(InvestigationWorkspace, {
          accountId: wsAcc,
          accounts: storeSnapshot.accounts,
          transactions: storeSnapshot.transactions,
          findings: det.findings,
          decisionStore: memStore,
          onSelectAccount: (nextId) => {
            workspaceAccount = nextId;
            setWsAcc(nextId);
          },
          onBackToEvidence: () => {
            returnedToEvidence = true;
            setWsAcc(null);
            setTab('evidence');
          },
          onRecordAudit: (evt) => {
            auditEvents.push(evt);
            return { ok: true };
          }
        });
      }

      return React.createElement(
        AccountInspectContext.Provider,
        { value: setModalAcc },
        React.createElement('div', { 'data-testid': 'harness-tab' }, tab),
        React.createElement(AccountDetailModal, {
          accountId: modalAcc,
          accounts: storeSnapshot.accounts,
          transactions: storeSnapshot.transactions,
          findings: det.findings,
          notices: [],
          auditLog: [],
          onClose: () => setModalAcc(null),
          onSelectAccount: setModalAcc,
          onOpenInvestigationWorkspace: (id) => {
            workspaceAccount = id;
            setModalAcc(null);
            setWsAcc(id);
          }
        })
      );
    }

    await act(async () => {
      root.render(React.createElement(WorkspaceHarness));
    });

    // Strictly ONE primary action button: Officer Console (no separate INVESTIGATE button)
    expect(container.querySelector('[data-testid="account-investigate-btn"]')).toBeNull();
    const openConsoleBtn = container.querySelector('[data-testid="account-open-workspace-btn"]');
    expect(openConsoleBtn).toBeTruthy();
    expect(openConsoleBtn.textContent).toContain('Officer Console');

    // Click Officer Console button inside AccountDetailModal -> opens InvestigationWorkspace for A05
    await act(async () => {
      openConsoleBtn.click();
    });

    expect(container.querySelector('[data-testid="investigation-workspace"]')).toBeTruthy();
    expect(container.textContent).toContain('SIMULATED – NO REAL MONEY');
    expect(container.textContent).toContain('Officer decides; FundTrace recommends.');
    expect(container.textContent).toContain('FundTrace Officer Console');
    expect(container.textContent).toContain('Investigation Progress');
    expect(container.textContent).toContain('Freeze Everything');
    expect(container.textContent).toContain('Hold Full Credited Amount');
    expect(container.textContent).toContain('FundTrace (LIBR Range)');
    expect(container.textContent).toContain('Full Freeze (Advisory Override)');
    expect(container.textContent).toContain('Mahesh Gowda'); // outgoing lead from A05
    expect(container.querySelector('[data-testid="fundtank-hold"]').textContent).toContain('₹');
    expect(container.querySelector('[data-testid="workspace-voice-toggle"]')).toBeTruthy();

    // Verify 1930 NCRP reporting logs audit event and updates notice preview
    await act(async () => {
      container.querySelector('[data-testid="workspace-1930-report-btn"]').click();
    });
    expect(auditEvents.some((e) => e.action === 'NCRP_1930_REPORTED' && e.targetId === 'A05')).toBe(true);
    expect(container.querySelector('[data-testid="advisory-customer-notice"]').textContent).toContain('1930 NCRP');

    // Verify historical snapshot loading
    await act(async () => {
      container.querySelector('[data-testid="workspace-load-snapshot-btn"]').click();
    });
    expect(container.textContent).toContain('Historical Snapshot Active');
    await act(async () => {
      container.querySelector('[data-testid="workspace-load-snapshot-btn"]').click();
    });

    // Save advisory decision with written reason
    await act(async () => {
      container.querySelector('[data-testid="save-proportionate-decision-btn"]').click();
    });
    expect(container.querySelector('[data-testid="decision-save-success"]')).toBeTruthy();
    expect(auditEvents.some((e) => e.action === 'PROPORTIONATE_DECISION_SAVED' && e.targetId === 'A05')).toBe(true);

    // Switch account inside workspace via Outgoing Lead Inspect button -> updates workbench
    const inspectLeadBtn = container.querySelector('[data-testid^="workspace-inspect-lead-"]');
    expect(inspectLeadBtn).toBeTruthy();
    const expectedLeadId = inspectLeadBtn.getAttribute('data-testid').replace('workspace-inspect-lead-', '');
    await act(async () => {
      inspectLeadBtn.click();
    });
    expect(workspaceAccount).toBe(expectedLeadId);
    expect(container.textContent).toContain(`ID: ${expectedLeadId}`);

    // Click Back to Evidence -> restores Evidence tab
    await act(async () => {
      container.querySelector('[data-testid="workspace-back-to-evidence"]').click();
    });
    expect(returnedToEvidence).toBe(true);
    expect(container.querySelector('[data-testid="harness-tab"]').textContent).toBe('evidence');
  });

  it('Acceptance Tests 1-9: connects real PayDemo phone payments to Evidence graph, pattern cases, source filters, and isolated InvestigationWorkspace', async () => {
    const storeSnapshot = bankStore.getState();

    // Case A: Single normal PayDemo transfer -> 0 fake pattern cases, but live Evidence graph still shows sender/receiver/edge
    const singleStore = createPayDemoStore({ storage: null });
    singleStore.ingestBatch({
      transactions: [
        {
          txnId: 'PH101',
          fromUpi: 'ravi@canara',
          toUpi: 'anita@sbi',
          amountPaise: 50000,
          timestamp: '2026-12-12T07:00:00Z',
          status: 'SUCCESS',
          channel: 'UPI'
        },
        {
          txnId: 'PHFAIL1',
          fromUpi: 'ravi@canara',
          toUpi: 'failed@okaxis',
          amountPaise: 9000000,
          timestamp: '2026-12-12T07:01:00Z',
          status: 'FAILED',
          channel: 'UPI'
        }
      ],
      syncTimestamp: '2026-12-12T07:01:05Z'
    });
    const singlePd = singleStore.getState();
    const singleMerged = mergeDatasetWithPayDemo({
      baselineAccounts: storeSnapshot.accounts,
      baselineTransactions: storeSnapshot.transactions,
      paydemoAccounts: singlePd.accounts,
      paydemoTransactions: singlePd.settledTransactions
    });
    const singleDet = runSourceAwareDetection({
      baselineAccounts: storeSnapshot.accounts,
      baselineTransactions: storeSnapshot.transactions,
      paydemoAccounts: singlePd.accounts,
      paydemoTransactions: singlePd.settledTransactions
    });
    // Single ₹500 tx + FAILED telemetry must NOT fabricate any fake suspicious PayDemo case
    expect(singleDet.paydemoFindingsCount).toBe(0);
    expect(singleDet.findings.every((f) => f.externalSource !== 'PAYDEMO')).toBe(true);

    const singleQueue = buildPriorityQueue({
      findings: singleDet.findings,
      mlScores: singleDet.mlScores,
      accounts: singleMerged.accounts,
      transactions: singleMerged.transactions,
      simulatedTime: '2026-12-12T07:05:00Z'
    });

    // Render InvestigatorDashboard under PayDemo source filter -> "No matching PayDemo cases", yet Evidence renders real PD-LIVE-FEED graph!
    await act(async () => {
      root.render(
        React.createElement(InvestigatorDashboard, {
          accounts: singleMerged.accounts,
          transactions: singleMerged.transactions,
          simulatedTime: '2026-12-12T07:05:00Z',
          priorityQueue: singleQueue,
          findings: singleDet.findings,
          mlStatus: singleDet.mlStatus,
          notices: [],
          auditLog: [],
          thresholdConfig: {},
          sourceFilter: 'paydemo'
        })
      );
    });
    expect(container.textContent).toContain('No matching PayDemo cases');
    expect(container.textContent).not.toContain('CASE-02');

    // Switch to Evidence tab -> verifies sender, receiver, and PD-PH101 edge appear without FAILED telemetry edge
    const evidenceTabBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Evidence')
    );
    await act(async () => {
      evidenceTabBtn.click();
    });
    const graphDetailsText = container.querySelector('[data-testid="evidence-graph-details"]')?.textContent || '';
    expect(graphDetailsText).toContain('ravi@canara');
    expect(graphDetailsText).toContain('anita@sbi');
    expect(graphDetailsText).toContain('PD-PH101');
    expect(graphDetailsText).toContain('₹500');
    expect(graphDetailsText).not.toContain('PD-PHFAIL1');

    // Case B: Real phone pattern transfers (Cycle + Fan-out + Layering + Structuring + Sudden large transfer)
    const patternStore = createPayDemoStore({ storage: null });
    patternStore.ingestBatch({
      users: [
        { upi: 'ravi@canara', name: 'Ravi', bank: 'Canara Bank', balance: 25000 },
        { upi: 'anita@sbi', name: 'Anita', bank: 'SBI', balance: 15000 },
        { upi: 'vikram@hdfc', name: 'Vikram', bank: 'HDFC', balance: 10000 },
        { upi: 'meena@axis', name: 'Meena', bank: 'Axis Bank', balance: 8000 }
      ],
      transactions: [
        // 3-hop cycle + layering + structuring splits within 24h
        { txnId: 'PH201', fromUpi: 'ravi@canara', toUpi: 'anita@sbi', amountPaise: 300000, timestamp: '2026-12-12T07:10:00Z', status: 'SUCCESS' },
        { txnId: 'PH202', fromUpi: 'anita@sbi', toUpi: 'vikram@hdfc', amountPaise: 300000, timestamp: '2026-12-12T07:12:00Z', status: 'SUCCESS' },
        { txnId: 'PH203', fromUpi: 'vikram@hdfc', toUpi: 'ravi@canara', amountPaise: 300000, timestamp: '2026-12-12T07:14:00Z', status: 'SUCCESS' },
        // Additional fan-out + 3rd split structuring (<50k) + sudden large transfer (₹60,000)
        { txnId: 'PH204', fromUpi: 'ravi@canara', toUpi: 'meena@axis', amountPaise: 250000, timestamp: '2026-12-12T07:16:00Z', status: 'SUCCESS' },
        { txnId: 'PH205', fromUpi: 'ravi@canara', toUpi: 'meena@axis', amountPaise: 4100000, timestamp: '2026-12-12T07:18:00Z', status: 'SUCCESS' },
        { txnId: 'PH206', fromUpi: 'ravi@canara', toUpi: 'anita@sbi', amountPaise: 6000000, timestamp: '2026-12-12T07:20:00Z', status: 'SUCCESS' }
      ],
      syncTimestamp: '2026-12-12T07:20:05Z'
    });
    const patPd = patternStore.getState();
    const patMerged = mergeDatasetWithPayDemo({
      baselineAccounts: storeSnapshot.accounts,
      baselineTransactions: storeSnapshot.transactions,
      paydemoAccounts: patPd.accounts,
      paydemoTransactions: patPd.settledTransactions
    });
    const patDet = runSourceAwareDetection({
      baselineAccounts: storeSnapshot.accounts,
      baselineTransactions: storeSnapshot.transactions,
      paydemoAccounts: patPd.accounts,
      paydemoTransactions: patPd.settledTransactions
    });
    const pdFindings = patDet.findings.filter((f) => f.externalSource === 'PAYDEMO');
    const baselineFindings = patDet.findings.filter((f) => f.externalSource !== 'PAYDEMO');
    expect(pdFindings.length).toBeGreaterThanOrEqual(1);
    expect(baselineFindings.length).toBe(4); // Baseline cases preserved cleanly
    const allPdEvidenceIds = new Set(pdFindings.flatMap((f) => f.evidenceTxIds || []));
    expect(allPdEvidenceIds.has('PD-PH201')).toBe(true);
    expect(allPdEvidenceIds.has('PD-PH206')).toBe(true);

    const patQueue = buildPriorityQueue({
      findings: patDet.findings,
      mlScores: patDet.mlScores,
      accounts: patMerged.accounts,
      transactions: patMerged.transactions,
      simulatedTime: '2026-12-12T07:25:00Z'
    });

    // Test Priority Queue category dropdowns in PayDemo source mode (only PayDemo cases shown)
    await act(async () => {
      root.render(
        React.createElement(InvestigatorDashboard, {
          accounts: patMerged.accounts,
          transactions: patMerged.transactions,
          simulatedTime: '2026-12-12T07:25:00Z',
          priorityQueue: patQueue,
          findings: patDet.findings,
          mlStatus: patDet.mlStatus,
          notices: [],
          auditLog: [],
          thresholdConfig: {},
          sourceFilter: 'paydemo'
        })
      );
    });
    expect(container.textContent).toContain('PD-CASE-');
    expect(container.textContent).not.toContain('CASE-02');
    const pdCatSelect = container.querySelector('select[aria-label="Active Investigator Case Selector"]');
    for (const cat of ['Rapid fan-out', 'Layering chain', 'Circular transfers', 'Structuring', 'Sudden large transfer']) {
      await act(async () => {
        setSelectValue(pdCatSelect, cat);
      });
      expect(container.textContent).toContain('PD-CASE-');
    }

    // Baseline filter preserves only Baseline cases
    await act(async () => {
      root.render(
        React.createElement(InvestigatorDashboard, {
          accounts: patMerged.accounts,
          transactions: patMerged.transactions,
          simulatedTime: '2026-12-12T07:25:00Z',
          priorityQueue: patQueue,
          findings: patDet.findings,
          mlStatus: patDet.mlStatus,
          notices: [],
          auditLog: [],
          thresholdConfig: {},
          sourceFilter: 'baseline'
        })
      );
    });
    expect(container.textContent).toContain('CASE-02');
    expect(container.textContent).not.toContain('PD-CASE-');

    // Task 4: Unavailable balance isolation on PayDemo account without balance history
    const memStore = createProportionateDecisionStore({ storage: null });
    await act(async () => {
      root.render(
        React.createElement(InvestigationWorkspace, {
          accountId: 'PD-ravi@canara',
          accounts: singleMerged.accounts,
          transactions: singleMerged.transactions,
          findings: singleDet.findings,
          decisionStore: memStore,
          onBackToEvidence: () => {}
        })
      );
    });
    expect(container.querySelector('[data-testid="workspace-balance-unavailable-notice"]')).toBeTruthy();
    expect(container.textContent).toContain('ravi@canara');
    expect(container.textContent).toContain('PD-PH101');
    expect(container.textContent).not.toContain('Sunita Acharya'); // Baseline accounts isolated
  });

  it('Audit Fixes 1-3 regression: renders Unavailable for missing PayDemo balances everywhere, persists 1930 NCRP across reload, and displays actual PayDemo UPIs in ReportView & Markdown', async () => {
    // 1. Unavailable PayDemo balance handling in AccountDetailModal & InvestigationWorkspace
    const pdNoBalStore = createPayDemoStore({ storage: null });
    pdNoBalStore.ingestBatch({
      transactions: [
        {
          txnId: 'NB101',
          fromUpi: 'ravi@canara',
          toUpi: 'anita@sbi',
          amountPaise: 50000,
          timestamp: '2026-12-12T08:00:00Z',
          status: 'SUCCESS',
          channel: 'UPI'
        }
      ],
      syncTimestamp: '2026-12-12T08:00:05Z'
    });
    const pdNoBalState = pdNoBalStore.getState();
    const raviNoBal = pdNoBalState.accounts.find((a) => a.accountId === 'PD-ravi@canara');
    expect(raviNoBal.balanceAvailable).toBe(false);

    await act(async () => {
      root.render(
        React.createElement(AccountDetailModal, {
          accountId: 'PD-ravi@canara',
          accounts: pdNoBalState.accounts,
          transactions: pdNoBalState.settledTransactions,
          findings: [],
          notices: [],
          auditLog: [],
          onClose: () => {},
          onSelectAccount: () => {}
        })
      );
    });
    expect(container.textContent).toContain('Unavailable');
    expect(container.textContent).not.toContain('Balance₹0');

    const memDecisionStore = createProportionateDecisionStore({ storage: null });
    await act(async () => {
      root.render(
        React.createElement(InvestigationWorkspace, {
          accountId: 'PD-ravi@canara',
          accounts: pdNoBalState.accounts,
          transactions: pdNoBalState.settledTransactions,
          findings: [],
          decisionStore: memDecisionStore,
          onBackToEvidence: () => {}
        })
      );
    });
    expect(container.querySelector('[data-testid="workspace-lowest-balance"]').textContent).toBe('Unavailable');
    expect(container.querySelector('[data-testid="workspace-free-amount"]').textContent).toBe('Unavailable');
    expect(container.querySelector('[data-testid="workspace-freeze-everything-amount"]').textContent).toBe('Unavailable');
    expect(container.querySelector('[data-testid="workspace-decision-free"]').textContent).toBe('Unavailable');
    expect(container.querySelector('[data-testid="workspace-snapshot-balance"]').textContent).toBe('Unavailable');
    expect(container.querySelector('[data-testid="advisory-customer-notice"]').textContent).toContain(
      'Available to use: Unavailable (Total balance: Unavailable)'
    );
    expect(container.querySelector('[data-testid="action-option-ADVISORY_FULL_HOLD_OVERRIDE"]').disabled).toBe(true);

    // 2. Persist 1930 NCRP reporting status across unmount/remount and store reload
    const mapStorage = new Map();
    const persistStorage = {
      getItem: (k) => (mapStorage.has(k) ? mapStorage.get(k) : null),
      setItem: (k, v) => mapStorage.set(k, String(v)),
      removeItem: (k) => mapStorage.delete(k)
    };
    const testBankStore = createBankStore({
      storage: persistStorage,
      storageKey: 'test_1930_persist',
      enableBroadcast: false
    });
    const initState = testBankStore.getState();
    const det = runDetectionIntegration({
      accounts: initState.accounts,
      transactions: initState.transactions
    });

    function Persist1930Harness({ storeInst }) {
      const [st, setSt] = React.useState(() => storeInst.getState());
      React.useEffect(() => storeInst.subscribe(setSt), [storeInst]);
      return React.createElement(InvestigationWorkspace, {
        accountId: 'A05',
        accounts: st.accounts,
        transactions: st.transactions,
        findings: det.findings,
        reported1930Accounts: st.reported1930Accounts,
        auditLog: st.auditLog,
        decisionStore: memDecisionStore,
        onToggle1930Report: (payload) => storeInst.report1930Account(payload),
        onBackToEvidence: () => {}
      });
    }

    await act(async () => {
      root.render(React.createElement(Persist1930Harness, { storeInst: testBankStore }));
    });
    expect(container.querySelector('[data-testid="workspace-1930-report-btn"]').textContent).toContain('Report 1930 NCRP');
    await act(async () => {
      container.querySelector('[data-testid="workspace-1930-report-btn"]').click();
    });
    await act(async () => {
      await testBankStore.flushAuditQueue();
    });
    expect(container.querySelector('[data-testid="workspace-1930-report-btn"]').textContent).toContain('1930 NCRP Reported');
    expect(testBankStore.getState().auditLog.some((e) => e.action === 'NCRP_1930_REPORTED' && e.targetId === 'A05')).toBe(true);

    // Simulate page reload by mounting a fresh bankStore instance backed by the same storage
    const reloadedStore = createBankStore({
      storage: persistStorage,
      storageKey: 'test_1930_persist',
      enableBroadcast: false
    });
    await act(async () => {
      root.render(React.createElement('div', null));
    });
    await act(async () => {
      root.render(React.createElement(Persist1930Harness, { storeInst: reloadedStore }));
    });
    expect(container.querySelector('[data-testid="workspace-1930-report-btn"]').textContent).toContain('1930 NCRP Reported');
    expect(container.querySelector('[data-testid="advisory-customer-notice"]').textContent).toContain('1930 NCRP');

    // 3. ReportView & formatReportAsMarkdown display unmasked PayDemo UPI handles while preserving Baseline masking
    const pdReportStore = createPayDemoStore({ storage: null });
    pdReportStore.ingestBatch({
      users: [
        { upi: 'ravi@canara', name: 'Ravi', bank: 'Canara', balance: 50000 },
        { upi: 'anita@sbi', name: 'Anita', bank: 'SBI', balance: 40000 }
      ],
      transactions: [
        { txnId: 'RP1', fromUpi: 'ravi@canara', toUpi: 'anita@sbi', amountPaise: 50000, timestamp: '2026-12-12T08:10:00Z', status: 'SUCCESS' },
        { txnId: 'RP2', fromUpi: 'anita@sbi', toUpi: 'ravi@canara', amountPaise: 50000, timestamp: '2026-12-12T08:12:00Z', status: 'SUCCESS' }
      ]
    });
    const pdRepState = pdReportStore.getState();
    const pdDet = runSourceAwareDetection({
      baselineAccounts: initState.accounts,
      baselineTransactions: initState.transactions,
      paydemoAccounts: pdRepState.accounts,
      paydemoTransactions: pdRepState.settledTransactions
    });
    const pdFinding = pdDet.findings.find((f) => f.externalSource === 'PAYDEMO');
    expect(pdFinding).toBeTruthy();

    await act(async () => {
      root.render(
        React.createElement(ReportView, {
          finding: pdFinding,
          accounts: pdRepState.accounts,
          transactions: pdRepState.settledTransactions,
          notices: [],
          simulatedTime: '2026-12-12T08:15:00Z'
        })
      );
    });
    expect(container.textContent).toContain('ravi@canara');
    expect(container.textContent).toContain('anita@sbi');
    expect(container.textContent).not.toContain('PD-*********ra');

    const mdText = formatReportAsMarkdown(
      generateInvestigationReport({
        finding: pdFinding,
        account: pdRepState.accounts.find((a) => a.accountId === pdFinding.accountId),
        transactions: pdRepState.settledTransactions,
        simulatedTime: '2026-12-12T08:15:00Z'
      })
    );
    expect(mdText).toContain('ravi@canara');
    expect(mdText).toContain('anita@sbi');
    expect(mdText).not.toContain('PD-*********ra');
  });
});

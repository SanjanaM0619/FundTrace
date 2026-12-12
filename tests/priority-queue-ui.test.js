import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import sharedData from '../src/data/data.json';
import { runDetectionIntegration } from '../src/integration/detectionAdapter.js';
import {
  PRIORITY_WEIGHTS_AND_ASSUMPTIONS,
  buildPriorityQueue
} from '../src/integration/priorityAdapter.js';
import PriorityQueue, { sortQueueBySeverity } from '../src/components/PriorityQueue.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function setSelectValue(selectEl, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
  setter?.call(selectEl, value);
  selectEl.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('Priority Queue UI — Global Reason & Priority Filters, Severity Sort & ML Column', () => {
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

  it('removes formula banner, separate ML alerts & per-row reason dropdowns while keeping ML scores & reasons intact', async () => {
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
        React.createElement(PriorityQueue, {
          queue,
          selectedCaseId: queue[0]?.caseId,
          mlStatus: det.mlStatus,
          onSelectCase: () => {},
          onOpenEvidence: () => {},
          onOpenReport: () => {},
          onUpdateCaseStatus: () => {}
        })
      );
    });

    // Formula banner removed while underlying weights stay untouched
    expect(container.textContent).not.toContain('Priority = Risk Likelihood × Amount at Risk × Urgency');
    expect(container.textContent).not.toContain('Weights: Rule 0.55');
    expect(PRIORITY_WEIGHTS_AND_ASSUMPTIONS.ruleWeight).toBe(0.55);
    expect(PRIORITY_WEIGHTS_AND_ASSUMPTIONS.mlWeight).toBe(0.45);
    expect(PRIORITY_WEIGHTS_AND_ASSUMPTIONS.contestedFactor).toBe(0.5);
    expect(PRIORITY_WEIGHTS_AND_ASSUMPTIONS.urgencyHalfLifeMinutes).toBe(45);

    // Separate ML Anomaly Alerts section removed
    expect(container.textContent).not.toContain('ML Anomaly Alerts');
    expect(container.textContent).not.toContain('accounts ≥');

    // Per-row expandable Reasons buttons completely removed
    expect(container.querySelectorAll('button[aria-label^="Reasons for "]')).toHaveLength(0);

    // Reasons badges remain visible and ML alerts appear in Rule / ML column without invented CASE IDs
    expect(container.textContent).toContain('KYC Mismatch');
    expect(container.textContent).toContain('Cycle Loop');
    expect(container.textContent).toContain('Structuring / Smurfing');

    const rows = Array.from(container.querySelectorAll('tbody tr'));
    const unmatchedCount = det.mlStatus.mlAlerts.filter(
      (a) => !queue.some((q) => q.accountId === a.accountId)
    ).length;
    expect(rows.length).toBe(queue.length + unmatchedCount);

    for (const al of det.mlStatus.mlAlerts) {
      const matchingRow = rows.find((r) => r.textContent.includes(al.score.toFixed(4)));
      expect(matchingRow).toBeTruthy();
      expect(matchingRow.textContent).toContain(al.mlOnly ? 'ML-ONLY' : 'RULE + ML');
      if (!queue.some((q) => q.accountId === al.accountId)) {
        expect(matchingRow.textContent).toContain('Account Anomaly');
        expect(matchingRow.textContent).not.toMatch(/CASE-\d+/);
      }
    }
  });

  it('populates Reason & Priority dropdowns dynamically, filters independently & together, and preserves ML-ONLY rows', async () => {
    const det = runDetectionIntegration({
      accounts: sharedData.accounts,
      transactions: sharedData.transactions
    });
    const baseQueue = buildPriorityQueue({
      findings: det.findings,
      mlScores: det.mlScores,
      accounts: sharedData.accounts,
      transactions: sharedData.transactions,
      simulatedTime: '2026-11-20T21:25:00Z'
    });
    // Include a HIGH case alongside real MEDIUM/LOW cases to test all 3 priority levels + combined filters
    const queueWithHigh = baseQueue.map((item) =>
      item.caseId === 'CASE-01' ? { ...item, priorityLevel: 'HIGH', priorityScore: 48500 } : item
    );

    await act(async () => {
      root.render(
        React.createElement(PriorityQueue, {
          queue: queueWithHigh,
          selectedCaseId: queueWithHigh[0]?.caseId,
          mlStatus: det.mlStatus,
          onSelectCase: () => {},
          onOpenEvidence: () => {},
          onOpenReport: () => {},
          onUpdateCaseStatus: () => {}
        })
      );
    });

    const reasonSelect = container.querySelector('#priority-reason-filter');
    const prioritySelect = container.querySelector('#priority-level-filter');
    expect(reasonSelect).toBeTruthy();
    expect(prioritySelect).toBeTruthy();
    expect(reasonSelect.value).toBe('ALL');
    expect(prioritySelect.value).toBe('ALL');

    const reasonOptions = Array.from(reasonSelect.options).map((o) => o.textContent.trim());
    expect(reasonOptions).toEqual([
      'All Reasons',
      'Cycle Loop',
      'Dormant Spike',
      'Hop Speed',
      'KYC Mismatch',
      'Pass-Through Ratio',
      'Structuring / Smurfing'
    ]);

    const priorityOptions = Array.from(prioritySelect.options).map((o) => o.textContent.trim());
    expect(priorityOptions).toEqual(['All Priorities', 'HIGH', 'MEDIUM', 'LOW']);

    // Default HIGH -> MEDIUM -> LOW order puts promoted HIGH CASE-01 first
    const getRowSummary = () =>
      Array.from(container.querySelectorAll('tbody tr')).map((tr) => ({
        caseCell: tr.children[1]?.textContent.trim(),
        accountCell: tr.children[2]?.textContent.trim(),
        priorityCell: tr.children[7]?.textContent.trim()
      }));

    expect(getRowSummary()[0].caseCell).toBe('CASE-01');
    expect(getRowSummary().some((r) => r.priorityCell === 'ML ANOMALY')).toBe(true);

    // 1. Reason = KYC Mismatch + All Priorities -> CASE-01 (HIGH), CASE-04 (MEDIUM), Account Anomaly *07
    await act(async () => {
      setSelectValue(reasonSelect, 'KYC Mismatch');
    });
    const kycAll = getRowSummary();
    expect(kycAll.map((r) => r.caseCell)).toEqual(['CASE-01', 'CASE-04', 'Account Anomaly']);
    expect(kycAll[2].accountCell).toContain('*07');

    // 2. Combined: KYC Mismatch + HIGH -> only CASE-01
    await act(async () => {
      setSelectValue(prioritySelect, 'HIGH');
    });
    expect(getRowSummary().map((r) => r.caseCell)).toEqual(['CASE-01']);

    // 3. Combined: KYC Mismatch + MEDIUM -> only CASE-04
    await act(async () => {
      setSelectValue(prioritySelect, 'MEDIUM');
    });
    expect(getRowSummary().map((r) => r.caseCell)).toEqual(['CASE-04']);

    // 4. Reset Reason independently (All Reasons + MEDIUM) -> CASE-04 + CASE-02
    await act(async () => {
      setSelectValue(reasonSelect, 'ALL');
    });
    expect(getRowSummary().map((r) => r.caseCell)).toEqual(['CASE-04', 'CASE-02']);

    // 5. All Reasons + LOW -> CASE-03
    await act(async () => {
      setSelectValue(prioritySelect, 'LOW');
    });
    expect(getRowSummary().map((r) => r.caseCell)).toEqual(['CASE-03']);

    // 6. Reset Priority independently (All Reasons + All Priorities) -> all rows including ML-ONLY *12 & *06
    await act(async () => {
      setSelectValue(prioritySelect, 'ALL');
    });
    const allReset = getRowSummary();
    expect(allReset.some((r) => r.accountCell.includes('*12'))).toBe(true);
    expect(allReset.some((r) => r.accountCell.includes('*06'))).toBe(true);
    expect(allReset.length).toBe(8);
  });

  it('sorts Priority Queue by severity (HIGH -> MEDIUM -> LOW) and updates dynamically on changes', async () => {
    const initialQueue = [
      {
        caseId: 'CASE-01',
        accountId: 'A05',
        ruleRisk: 0.49,
        mlScore: 0.9928,
        riskLikelihood: 0.72,
        amountAtRisk: 10000,
        urgency: 0.66,
        priorityScore: 4760,
        priorityLevel: 'LOW',
        rawRiskRank: 1,
        priorityRank: 3,
        rankShift: -2,
        reasons: ['Structuring (smurfing)'],
        status: 'OPEN'
      },
      {
        caseId: 'CASE-04',
        accountId: 'A14',
        ruleRisk: 0.15,
        mlScore: 0.8585,
        riskLikelihood: 0.47,
        amountAtRisk: 50000,
        urgency: 0.9,
        priorityScore: 33754,
        priorityLevel: 'MEDIUM',
        rawRiskRank: 2,
        priorityRank: 1,
        rankShift: 1,
        reasons: ['KYC mismatch'],
        status: 'OPEN'
      },
      {
        caseId: 'CASE-09',
        accountId: 'A20',
        ruleRisk: 0.8,
        mlScore: 0.9,
        riskLikelihood: 0.85,
        amountAtRisk: 80000,
        urgency: 0.9,
        priorityScore: 45000,
        priorityLevel: 'HIGH',
        rawRiskRank: 3,
        priorityRank: 2,
        rankShift: 1,
        reasons: ['Cycle detection'],
        status: 'OPEN'
      }
    ];

    expect(sortQueueBySeverity(initialQueue).map((c) => `${c.caseId}:${c.priorityLevel}`)).toEqual([
      'CASE-09:HIGH',
      'CASE-04:MEDIUM',
      'CASE-01:LOW'
    ]);

    await act(async () => {
      root.render(
        React.createElement(PriorityQueue, {
          queue: initialQueue,
          selectedCaseId: 'CASE-01',
          mlStatus: null,
          onSelectCase: () => {},
          onOpenEvidence: () => {},
          onOpenReport: () => {},
          onUpdateCaseStatus: () => {}
        })
      );
    });

    expect(
      Array.from(container.querySelectorAll('tbody tr')).map((tr) => tr.children[1].textContent.trim())
    ).toEqual(['CASE-09', 'CASE-04', 'CASE-01']);

    const updatedQueue = initialQueue.map((item) =>
      item.caseId === 'CASE-01' ? { ...item, priorityLevel: 'HIGH', priorityScore: 62000 } : item
    );

    await act(async () => {
      root.render(
        React.createElement(PriorityQueue, {
          queue: updatedQueue,
          selectedCaseId: 'CASE-01',
          mlStatus: null,
          onSelectCase: () => {},
          onOpenEvidence: () => {},
          onOpenReport: () => {},
          onUpdateCaseStatus: () => {}
        })
      );
    });

    expect(
      Array.from(container.querySelectorAll('tbody tr')).map((tr) => tr.children[1].textContent.trim())
    ).toEqual(['CASE-01', 'CASE-09', 'CASE-04']);
  });
});

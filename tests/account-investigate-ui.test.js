import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sharedData from '../src/data/data.json' with { type: 'json' };
import { createBankStore } from '../src/bankStore.js';
import { runDetectionIntegration } from '../src/integration/detectionAdapter.js';
import { computeProportionateInvestigation } from '../src/integration/proportionateAdapter.js';
import {
  PROPORTIONATE_DECISION_STORAGE_KEY,
  createProportionateDecisionStore
} from '../src/integration/proportionateDecisionStore.js';
import AccountDetailModal from '../src/components/AccountDetailModal.jsx';
import AccountInvestigatePanel from '../src/components/AccountInvestigatePanel.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k)
  };
}

function setTextareaValue(el, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Phase 4 — Friend 1 INVESTIGATE Button & Panel Integration', () => {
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

  it('1-4 & 21: renders INVESTIGATE next to account status, preserves existing tabs, toggles cleanly, and resets on account change', async () => {
    const bStore = createBankStore({ storage: createMemoryStorage(), enableBroadcast: false });
    const bankState = bStore.getState();
    const det = runDetectionIntegration({
      accounts: bankState.accounts,
      transactions: bankState.transactions
    });
    const decisionStore = createProportionateDecisionStore({ storage: createMemoryStorage() });

    function Harness({ accountId = 'A05' }) {
      const [id, setId] = React.useState(accountId);
      React.useEffect(() => setId(accountId), [accountId]);
      return React.createElement(AccountDetailModal, {
        accountId: id,
        accounts: bankState.accounts,
        transactions: bankState.transactions,
        findings: det.findings,
        notices: [],
        auditLog: [],
        decisionStore,
        onClose: () => {},
        onSelectAccount: setId
      });
    }

    await act(async () => {
      root.render(React.createElement(Harness, { accountId: 'A05' }));
    });

    const invBtn = container.querySelector('[data-testid="account-investigate-btn"]');
    expect(invBtn).toBeTruthy();
    expect(invBtn.textContent).toContain('INVESTIGATE');
    expect(container.textContent).toContain('Transactions (');
    expect(container.textContent).toContain('Cases (');
    expect(container.textContent).toContain('Bank Notices (');
    expect(container.textContent).toContain('Audit (');

    // Open INVESTIGATE panel
    await act(async () => {
      invBtn.click();
    });
    expect(container.querySelector('[data-testid="account-investigate-panel"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="fundtank-hold"]').textContent).toContain('₹');

    // Enter a reason and switch account -> state resets cleanly back to modal Transactions view
    const reasonBox = container.querySelector('#investigate-decision-reason');
    await act(async () => {
      setTextareaValue(reasonBox, 'Temporary officer note');
    });
    await act(async () => {
      root.render(React.createElement(Harness, { accountId: 'A07' }));
    });
    expect(container.querySelector('[data-testid="account-investigate-panel"]')).toBeNull();

    // Open INVESTIGATE on A07 and verify clean reset
    await act(async () => {
      container.querySelector('[data-testid="account-investigate-btn"]').click();
    });
    expect(container.querySelector('#investigate-decision-reason').value).toBe('');

    // Clicking an existing tab still works and switches back to Transactions
    const txTabBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.trim().startsWith('Transactions (')
    );
    await act(async () => {
      txTabBtn.click();
    });
    expect(container.querySelector('[data-testid="account-investigate-panel"]')).toBeNull();
    expect(container.textContent).toContain('Counterparty');
  });

  it('5-10: supports Global vs Case scopes, handles downstream/missing findings (A19) & negative opening balance (A26), and renders INR advisory notice', async () => {
    const bStore = createBankStore({ storage: createMemoryStorage(), enableBroadcast: false });
    const bankState = bStore.getState();
    const det = runDetectionIntegration({
      accounts: bankState.accounts,
      transactions: bankState.transactions
    });
    const decisionStore = createProportionateDecisionStore({ storage: createMemoryStorage() });

    // A26: negative historical opening balance must be preserved and explained
    const a26Ref = computeProportionateInvestigation({
      accountId: 'A26',
      accounts: bankState.accounts,
      transactions: bankState.transactions,
      findings: det.findings,
      scope: 'global'
    });
    expect(a26Ref.accountMeta.derivedOpeningBalance).toBeLessThan(0);

    await act(async () => {
      root.render(
        React.createElement(AccountDetailModal, {
          accountId: 'A26',
          accounts: bankState.accounts,
          transactions: bankState.transactions,
          findings: det.findings,
          notices: [],
          auditLog: [],
          decisionStore,
          onClose: () => {},
          onSelectAccount: () => {}
        })
      );
    });
    await act(async () => {
      container.querySelector('[data-testid="account-investigate-btn"]').click();
    });

    expect(container.querySelector('[data-testid="negative-opening-warning"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="fundtank-opening"]').textContent).toContain('-₹');

    // A19: downstream account with no direct case finding still runs Global Detection Trail cleanly
    await act(async () => {
      root.render(
        React.createElement(AccountDetailModal, {
          accountId: 'A19',
          accounts: bankState.accounts,
          transactions: bankState.transactions,
          findings: det.findings,
          notices: [],
          auditLog: [],
          decisionStore,
          onClose: () => {},
          onSelectAccount: () => {}
        })
      );
    });
    await act(async () => {
      container.querySelector('[data-testid="account-investigate-btn"]').click();
    });
    expect(container.querySelector('[data-testid="scope-case-btn"]').disabled).toBe(true);
    expect(container.querySelector('[data-testid="fundtank-envelope"]').textContent).toContain('₹0');
    expect(container.textContent).toContain('SIMULATED — NO REAL MONEY IS MOVED.');
    expect(container.querySelector('[data-testid="advisory-customer-notice"]').textContent).toContain('₹');

    // Empty findings dataset completely gracefully handled
    await act(async () => {
      root.render(
        React.createElement(AccountInvestigatePanel, {
          accountId: 'A05',
          account: bankState.accounts.find((a) => a.accountId === 'A05'),
          accounts: bankState.accounts,
          transactions: bankState.transactions,
          accountFindings: [],
          findings: [],
          decisionStore
        })
      );
    });
    expect(container.querySelector('[data-testid="fundtank-hold"]').textContent).toBe('₹0');

    // Account with direct case finding can switch between Global and Active Case Trail
    const a05Findings = det.findings.filter(
      (f) => f.accountId === 'A05' || (f.relatedAccountIds || []).includes('A05')
    );
    await act(async () => {
      root.render(
        React.createElement(AccountInvestigatePanel, {
          accountId: 'A05',
          account: bankState.accounts.find((a) => a.accountId === 'A05'),
          accounts: bankState.accounts,
          transactions: bankState.transactions,
          accountFindings: a05Findings,
          findings: det.findings,
          decisionStore
        })
      );
    });
    const caseBtn = container.querySelector('[data-testid="scope-case-btn"]');
    expect(caseBtn.disabled).toBe(false);
    await act(async () => {
      caseBtn.click();
    });
    expect(container.textContent).toContain('Analytical Scope Distinction');
  });

  it('11-17 & 19-20: saves all 3 actions, enforces reasons, refreshes append-only history, handles audit failure separately, surfaces recovery error, and never freezes/blocks transfers', async () => {
    const det = runDetectionIntegration({
      accounts: sharedData.accounts,
      transactions: sharedData.transactions
    });
    const sharedStorage = createMemoryStorage();
    const bStore = createBankStore({
      storage: sharedStorage,
      storageKey: 'f4_fund_trail_bank_store_v2',
      enableBroadcast: false
    });
    const decisionStore = createProportionateDecisionStore({ storage: sharedStorage });

    const beforeBank = bStore.getState();

    // Synthetic clean + tainted mixed scenario so hold > provable (canLowerToProvable === true)
    const testAccounts = [
      { id: 'A90', accountId: 'A90', holderName: 'Sender S', bankName: 'Bank S', balance: 0, status: 'active' },
      { id: 'A91', accountId: 'A91', holderName: 'Clean C', bankName: 'Bank C', balance: 0, status: 'active' },
      { id: 'A05', accountId: 'A05', holderName: 'Subject X', bankName: 'Bank X', balance: 15000, status: 'active' },
      { id: 'A92', accountId: 'A92', holderName: 'Sink K', bankName: 'Bank K', balance: 15000, status: 'active' }
    ];
    const testTxs = [
      { id: 'TS1', txId: 'TS1', from: 'A90', to: 'A05', amount: 10000, timestamp: '2026-12-01T01:00:00Z', status: 'settled', channel: 'UPI' },
      { id: 'TC1', txId: 'TC1', from: 'A91', to: 'A05', amount: 20000, timestamp: '2026-12-01T02:00:00Z', status: 'settled', channel: 'UPI' },
      { id: 'TO1', txId: 'TO1', from: 'A05', to: 'A92', amount: 15000, timestamp: '2026-12-01T03:00:00Z', status: 'settled', channel: 'UPI' }
    ];
    const testFindings = [
      { caseId: 'C_TEST', accountId: 'A05', evidenceTxIds: ['TS1'], globalTrailIds: new Set(['TS1']) }
    ];

    const recordedAuditPayloads = [];
    const onAudit = vi.fn(async (payload) => {
      recordedAuditPayloads.push(payload);
      return { ok: true };
    });

    await act(async () => {
      root.render(
        React.createElement(AccountInvestigatePanel, {
          accountId: 'A05',
          account: testAccounts[2],
          accounts: testAccounts,
          transactions: testTxs,
          accountFindings: testFindings,
          findings: testFindings,
          decisionStore,
          onRecordAudit: onAudit
        })
      );
    });

    // Lower action enabled because hold = 10000 > provable = 0
    const lowerBtn = container.querySelector('[data-testid="action-option-LOWER_HOLD_TO_PROVABLE"]');
    expect(lowerBtn.disabled).toBe(false);

    // 1. Missing mandatory reason on LOWER_HOLD_TO_PROVABLE is rejected safely
    await act(async () => {
      lowerBtn.click();
    });
    await act(async () => {
      container.querySelector('[data-testid="save-proportionate-decision-btn"]').click();
    });
    expect(container.querySelector('[data-testid="decision-save-error"]')).toBeTruthy();
    expect(decisionStore.getDecisionsForAccount('A05').length).toBe(0);

    // 2. Valid LOWER_HOLD_TO_PROVABLE saves + logs audit event
    await act(async () => {
      setTextareaValue(
        container.querySelector('#investigate-decision-reason'),
        'Legitimate salary covers withdrawal ambiguity.'
      );
    });
    await act(async () => {
      container.querySelector('[data-testid="save-proportionate-decision-btn"]').click();
    });
    expect(container.querySelector('[data-testid="decision-save-success"]')).toBeTruthy();
    expect(decisionStore.getDecisionsForAccount('A05').length).toBe(1);
    expect(recordedAuditPayloads.length).toBe(1);
    expect(recordedAuditPayloads[0].action).toBe('PROPORTIONATE_DECISION_SAVED');

    // 3. Confirm action + Advisory Full Hold Override both append without overwriting
    await act(async () => {
      container.querySelector('[data-testid="action-option-PROPORTIONATE_HOLD_CONFIRMED"]').click();
    });
    await act(async () => {
      container.querySelector('[data-testid="save-proportionate-decision-btn"]').click();
    });
    expect(decisionStore.getDecisionsForAccount('A05').length).toBe(2);

    await act(async () => {
      container.querySelector('[data-testid="action-option-ADVISORY_FULL_HOLD_OVERRIDE"]').click();
    });
    expect(container.querySelector('[data-testid="advisory-full-hold-warning"]').textContent).toContain(
      'ADVISORY ONLY — THIS DOES NOT FREEZE THE ACCOUNT OR BLOCK TRANSFERS.'
    );
    await act(async () => {
      setTextareaValue(
        container.querySelector('#investigate-decision-reason'),
        'Pending supervisor compliance review (advisory).'
      );
    });
    await act(async () => {
      container.querySelector('[data-testid="save-proportionate-decision-btn"]').click();
    });
    const history = decisionStore.getDecisionsForAccount('A05');
    expect(history.length).toBe(3);
    expect(history.map((d) => d.decisionKind)).toEqual([
      'LOWER_HOLD_TO_PROVABLE',
      'PROPORTIONATE_HOLD_CONFIRMED',
      'ADVISORY_FULL_HOLD_OVERRIDE'
    ]);
    expect(container.querySelector('[data-testid="decision-history-list"]').textContent).toContain('PDEC-0003');

    // Reload history via fresh store backed by same storage
    const reloadedStore = createProportionateDecisionStore({ storage: sharedStorage });
    expect(reloadedStore.getDecisionsForAccount('A05').length).toBe(3);

    // 4. Verify bankStore freezes and transfers are 100% untouched
    const afterBank = bStore.getState();
    expect(afterBank.frozenAccounts).toEqual(beforeBank.frozenAccounts);
    expect(afterBank.simulatedHolds).toEqual(beforeBank.simulatedHolds);
    const txAttempt = bStore.submitTransfer({ from: 'A05', to: 'A01', amount: 100, channel: 'UPI' });
    expect(txAttempt.ok).toBe(true);

    // 5. Audit failure must NOT hide a successfully saved decision
    const failingAudit = vi.fn(async () => {
      throw new Error('WebCrypto subtle unavailable');
    });
    await act(async () => {
      root.render(
        React.createElement(AccountInvestigatePanel, {
          accountId: 'A05',
          account: testAccounts[2],
          accounts: testAccounts,
          transactions: testTxs,
          accountFindings: testFindings,
          findings: testFindings,
          decisionStore: reloadedStore,
          onRecordAudit: failingAudit
        })
      );
    });
    await act(async () => {
      container.querySelector('[data-testid="action-option-PROPORTIONATE_HOLD_CONFIRMED"]').click();
    });
    await act(async () => {
      container.querySelector('[data-testid="save-proportionate-decision-btn"]').click();
    });
    expect(reloadedStore.getDecisionsForAccount('A05').length).toBe(4);
    expect(container.querySelector('[data-testid="decision-save-success"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="decision-audit-warning"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="decision-save-error"]')).toBeNull();

    // 6. Corrupt storage triggers visible STORAGE_RECOVERY_REQUIRED banner & rejects writes without overwriting raw value
    const corruptStorage = createMemoryStorage({
      [PROPORTIONATE_DECISION_STORAGE_KEY]: '{corrupt-decision-json'
    });
    const corruptStore = createProportionateDecisionStore({ storage: corruptStorage });
    await act(async () => {
      root.render(
        React.createElement(AccountInvestigatePanel, {
          accountId: 'A05',
          account: sharedData.accounts.find((a) => a.id === 'A05'),
          accounts: sharedData.accounts,
          transactions: sharedData.transactions,
          accountFindings: [],
          findings: det.findings,
          decisionStore: corruptStore
        })
      );
    });
    expect(container.querySelector('[data-testid="storage-recovery-banner"]')).toBeTruthy();
    await act(async () => {
      container.querySelector('[data-testid="action-option-PROPORTIONATE_HOLD_CONFIRMED"]').click();
    });
    await act(async () => {
      container.querySelector('[data-testid="save-proportionate-decision-btn"]').click();
    });
    expect(container.querySelector('[data-testid="decision-save-error"]').textContent).toContain('Storage recovery');
    expect(corruptStorage.getItem(PROPORTIONATE_DECISION_STORAGE_KEY)).toBe('{corrupt-decision-json');
  });

  it('18: handles PayDemo PD-* accounts cleanly inside INVESTIGATE modal without auto-freeze', async () => {
    const pdStorage = createMemoryStorage();
    const decisionStore = createProportionateDecisionStore({ storage: pdStorage });
    const pdAccounts = [
      {
        id: 'PD-ravi@canara',
        accountId: 'PD-ravi@canara',
        holderName: 'Ravi Kumar (ravi@canara)',
        bankName: 'Canara Bank',
        declaredMonthlyIncome: null,
        balance: 0,
        status: 'active',
        externalSource: 'PAYDEMO'
      },
      {
        id: 'PD-anita@sbi',
        accountId: 'PD-anita@sbi',
        holderName: 'Anita Sharma (anita@sbi)',
        bankName: 'State Bank',
        declaredMonthlyIncome: null,
        balance: 100000,
        status: 'active',
        externalSource: 'PAYDEMO'
      }
    ];
    const pdTxs = [
      {
        id: 'PD-TXN_PD1',
        txId: 'PD-TXN_PD1',
        from: 'PD-ravi@canara',
        to: 'PD-anita@sbi',
        amount: 100000,
        timestamp: '2026-12-12T06:00:00Z',
        channel: 'UPI',
        status: 'settled',
        externalSource: 'PAYDEMO'
      }
    ];
    const pdFindings = [
      {
        caseId: 'PD-C01',
        accountId: 'PD-anita@sbi',
        relatedAccountIds: ['PD-ravi@canara', 'PD-anita@sbi'],
        evidenceTxIds: ['PD-TXN_PD1'],
        globalTrailIds: new Set(['PD-TXN_PD1']),
        reasons: ['Pass-through test']
      }
    ];

    await act(async () => {
      root.render(
        React.createElement(AccountDetailModal, {
          accountId: 'PD-anita@sbi',
          accounts: pdAccounts,
          transactions: pdTxs,
          findings: pdFindings,
          notices: [],
          auditLog: [],
          decisionStore,
          onClose: () => {},
          onSelectAccount: () => {}
        })
      );
    });

    await act(async () => {
      container.querySelector('[data-testid="account-investigate-btn"]').click();
    });

    expect(container.querySelector('[data-testid="fundtank-hold"]').textContent).toContain('₹1,00,000');
    // When hold === provable === 100000 (contested === 0), LOWER_HOLD_TO_PROVABLE must be disabled
    expect(container.querySelector('[data-testid="action-option-LOWER_HOLD_TO_PROVABLE"]').disabled).toBe(true);

    await act(async () => {
      container.querySelector('[data-testid="action-option-PROPORTIONATE_HOLD_CONFIRMED"]').click();
    });
    await act(async () => {
      container.querySelector('[data-testid="save-proportionate-decision-btn"]').click();
    });
    const saved = decisionStore.getDecisionsForAccount('PD-anita@sbi');
    expect(saved.length).toBe(1);
    expect(saved[0].accountId).toBe('PD-anita@sbi');
    expect(saved[0].advisoryOnly).toBe(true);
    expect(saved[0].enforcesFreeze).toBe(false);
  });

  it('Phase B regression: renders outgoing lead recipient toName/toId accurately without Upstream placeholder, and preserves incoming & partial leads safely', async () => {
    const bStore = createBankStore({ storage: createMemoryStorage(), enableBroadcast: false });
    const bankState = bStore.getState();
    const det = runDetectionIntegration({
      accounts: bankState.accounts,
      transactions: bankState.transactions
    });
    const decisionStore = createProportionateDecisionStore({ storage: createMemoryStorage() });

    // 1. Real data.json A05 outgoing leads must show actual downstream recipient names (e.g. Mahesh Gowda) and never 'Upstream'
    await act(async () => {
      root.render(
        React.createElement(AccountInvestigatePanel, {
          accountId: 'A05',
          account: bankState.accounts.find((a) => a.accountId === 'A05'),
          accounts: bankState.accounts,
          transactions: bankState.transactions,
          accountFindings: det.findings.filter(
            (f) => f.accountId === 'A05' || (f.relatedAccountIds || []).includes('A05')
          ),
          findings: det.findings,
          decisionStore
        })
      );
    });

    const realLeadText = container.querySelector('[data-testid="investigate-leads-list"]')?.textContent || '';
    expect(realLeadText).toContain('T097');
    expect(realLeadText).toContain('Mahesh Gowda');
    expect(realLeadText).toContain('₹45,449');
    expect(realLeadText).not.toContain('Upstream');

    // 2. Inject edge-case lead shapes: toName only, toId fallback without toName, missing optional fields, and incoming lead
    const edgeInvestigation = computeProportionateInvestigation({
      accountId: 'A05',
      accounts: bankState.accounts,
      transactions: bankState.transactions,
      findings: det.findings,
      scope: 'global'
    });
    const fakeInvestigate = () => ({
      ...edgeInvestigation,
      leads: [
        { txId: 'TX_OUT_NAMED', toId: 'A07', toName: 'Mahesh Gowda', amount: 12000, hi: 12000 },
        { txId: 'TX_OUT_ID_ONLY', toId: 'PD-ravi@canara', toName: '', amount: 5500, hi: 5500 },
        { txId: 'TX_MISSING', amount: 1500 },
        { txId: 'TX_INCOMING', fromId: 'A01', fromName: 'Ravi Kumar', amount: 3100 }
      ]
    });

    await act(async () => {
      root.render(
        React.createElement(AccountInvestigatePanel, {
          accountId: 'A05',
          account: bankState.accounts.find((a) => a.accountId === 'A05'),
          accounts: bankState.accounts,
          transactions: bankState.transactions,
          accountFindings: [],
          findings: det.findings,
          decisionStore,
          computeInvestigation: fakeInvestigate
        })
      );
    });

    const leadItems = Array.from(container.querySelectorAll('[data-testid="investigate-lead-item"]')).map(
      (el) => el.textContent
    );
    expect(leadItems.length).toBe(4);
    expect(leadItems[0]).toContain('TX_OUT_NAMED');
    expect(leadItems[0]).toContain('→ Mahesh Gowda');
    expect(leadItems[0]).toContain('₹12,000');
    expect(leadItems[0]).not.toContain('Upstream');

    expect(leadItems[1]).toContain('TX_OUT_ID_ONLY');
    expect(leadItems[1]).toContain('→ PD-ravi@canara');
    expect(leadItems[1]).toContain('₹5,500');
    expect(leadItems[1]).not.toContain('Upstream');

    expect(leadItems[2]).toContain('TX_MISSING');
    expect(leadItems[2]).toContain('Counterparty unavailable');
    expect(leadItems[2]).toContain('₹1,500');
    expect(leadItems[2]).not.toContain('Upstream');

    expect(leadItems[3]).toContain('TX_INCOMING');
    expect(leadItems[3]).toContain('Ravi Kumar → ₹3,100');
  });
});

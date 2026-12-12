import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sharedData from '../src/data/data.json' with { type: 'json' };
import InvestigatorDashboard from '../src/components/InvestigatorDashboard.jsx';
import { runSourceAwareDetection, mergeDatasetWithPayDemo } from '../src/integration/paydemoAdapter.js';
import { AccountInspectContext } from '../src/components/TypologyBadge.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Phase 3 UI — PayDemo Feed Panel & Source Filtering in InvestigatorDashboard', () => {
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

  it('starts DISCONNECTED by default, wires URL connect/disconnect actions, filters All/Baseline/PayDemo cleanly, and labels simulated PayDemo rows', async () => {
    const pdAccount = {
      id: 'PD-ravi@canara',
      accountId: 'PD-ravi@canara',
      holderName: 'Ravi Kumar (ravi@canara)',
      bankName: 'Canara Bank',
      declaredMonthlyIncome: null,
      lastActiveDate: '2026-12-01',
      balance: 25000,
      status: 'active',
      externalSource: 'PAYDEMO',
      source: 'paydemo'
    };
    const pdReceiver = {
      ...pdAccount,
      id: 'PD-anita@sbi',
      accountId: 'PD-anita@sbi',
      holderName: 'Anita Sharma (anita@sbi)',
      externalSource: 'PAYDEMO',
      source: 'paydemo'
    };
    const pdTx = {
      id: 'PD-TXN_UI_1',
      txId: 'PD-TXN_UI_1',
      from: 'PD-ravi@canara',
      to: 'PD-anita@sbi',
      amount: 1500,
      amountPaise: 150000,
      timestamp: '2026-12-12T06:00:00.000Z',
      channel: 'UPI',
      status: 'settled',
      note: 'Simulated phone test',
      externalSource: 'PAYDEMO',
      source: 'paydemo',
      isSimulated: true
    };

    const merged = mergeDatasetWithPayDemo({
      baselineAccounts: sharedData.accounts,
      baselineTransactions: sharedData.transactions,
      paydemoAccounts: [pdAccount, pdReceiver],
      paydemoTransactions: [pdTx]
    });

    const detection = runSourceAwareDetection({
      baselineAccounts: sharedData.accounts,
      baselineTransactions: sharedData.transactions,
      paydemoAccounts: [pdAccount, pdReceiver],
      paydemoTransactions: [pdTx]
    });

    const onConnect = vi.fn();
    const onDisconnect = vi.fn();
    let currentFilter = 'all';

    function Harness({ paydemoStatus = 'DISCONNECTED', settledTxs = [pdTx] }) {
      const [sourceFilter, setSourceFilter] = React.useState(currentFilter);
      currentFilter = sourceFilter;
      const ds = mergeDatasetWithPayDemo({
        baselineAccounts: sharedData.accounts,
        baselineTransactions: sharedData.transactions,
        paydemoAccounts: [pdAccount, pdReceiver],
        paydemoTransactions: settledTxs
      });

      return React.createElement(
        AccountInspectContext.Provider,
        { value: () => {} },
        React.createElement(InvestigatorDashboard, {
          accounts: ds.accounts,
          transactions: ds.transactions,
          simulatedTime: '2026-12-12T06:01:00.000Z',
          priorityQueue: [],
          findings: detection.findings,
          detectionSource: detection.source,
          mlStatus: detection.mlStatus,
          notices: [],
          auditLog: [],
          thresholdConfig: {},
          newAlertCaseIds: new Set(),
          newNoticeAlert: null,
          paydemoState: {
            connectionStatus: paydemoStatus,
            backendUrl: 'http://localhost:4000',
            settledCount: settledTxs.length,
            telemetryCount: 1,
            lastSyncAt: '2026-12-12T06:00:30.000Z'
          },
          sourceFilter,
          onChangeSourceFilter: setSourceFilter,
          onPayDemoConnect: onConnect,
          onPayDemoDisconnect: onDisconnect
        })
      );
    }

    await act(async () => {
      root.render(React.createElement(Harness));
    });

    expect(container.querySelector('[data-testid="paydemo-connection-status"]').textContent).toBe('DISCONNECTED');
    expect(container.textContent).toContain('PAYDEMO SIMULATED');
    expect(container.textContent).toContain('PD-TXN_UI_1');

    // Update URL and click Enable & Connect
    const urlInput = container.querySelector('#paydemo-backend-url');
    await act(async () => {
      setInputValue(urlInput, 'http://192.168.1.99:4000');
    });
    await act(async () => {
      container.querySelector('#paydemo-connect-btn').click();
    });
    expect(onConnect).toHaveBeenCalledWith('http://192.168.1.99:4000');

    // Baseline filter hides PD-TXN_UI_1 without deleting underlying data
    await act(async () => {
      container.querySelector('#source-filter-baseline').click();
    });
    expect(container.textContent).not.toContain('PD-TXN_UI_1');

    // Switch to Transactions tab and select PayDemo filter
    const txTabBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Transactions')
    );
    await act(async () => {
      txTabBtn.click();
    });
    await act(async () => {
      container.querySelector('#source-filter-paydemo').click();
    });

    expect(container.textContent).toContain('Shared Ledger Transactions (1)');
    expect(container.textContent).toContain('PD-TXN_UI_1');
    expect(container.textContent).toContain('PAYDEMO SIMULATED');
    expect(container.textContent).not.toContain('T001');

    // Switching back to All shows combined 131 transactions
    await act(async () => {
      container.querySelector('#source-filter-all').click();
    });
    expect(container.textContent).toContain(`Shared Ledger Transactions (${merged.transactions.length})`);

    // Connected state allows Disconnect and still keeps imported count
    await act(async () => {
      root.render(React.createElement(Harness, { paydemoStatus: 'CONNECTED', settledTxs: [pdTx] }));
    });
    await act(async () => {
      container.querySelector('#paydemo-disconnect-btn').click();
    });
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Settled: 1');
  });
});

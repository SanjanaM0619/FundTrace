import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuditLog from '../src/components/AuditLog.jsx';
import ErrorBoundary from '../src/components/ErrorBoundary.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function findButton(container, labelText) {
  return Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent.trim().includes(labelText)
  );
}

describe('Phase 5 — Combined Three-Project Integration, Error Boundary & Reliability Validation', () => {
  let container;
  let root;
  const origFetch = globalThis.fetch;
  const origEventSource = globalThis.EventSource;

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    globalThis.fetch = origFetch;
    globalThis.EventSource = origEventSource;
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/');
    vi.resetModules();
  });

  it('ErrorBoundary isolates render failures cleanly and AuditLog safely formats malformed/partial audit rows', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onReset = vi.fn();

    function Bomb({ shouldThrow }) {
      if (shouldThrow) {
        throw new Error('Synthetic view render failure');
      }
      return React.createElement('div', { 'data-testid': 'recovered-view' }, 'Recovered Healthy View');
    }

    await act(async () => {
      root.render(
        React.createElement(
          ErrorBoundary,
          { onReset },
          React.createElement(Bomb, { shouldThrow: true })
        )
      );
    });

    expect(container.querySelector('[data-testid="app-error-boundary"]')).toBeTruthy();
    expect(container.textContent).toContain('FundTrace Workspace Recovery');
    expect(container.textContent).toContain('Synthetic view render failure');

    // Recover back to healthy child
    await act(async () => {
      root.render(
        React.createElement(
          ErrorBoundary,
          { onReset },
          React.createElement(Bomb, { shouldThrow: false })
        )
      );
      container.querySelector('[data-testid="error-boundary-recover-btn"]').click();
    });

    expect(onReset).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="recovered-view"]').textContent).toBe('Recovered Healthy View');
    consoleSpy.mockRestore();

    // AuditLog defensive guards for malformed / incomplete entries
    await act(async () => {
      root.render(
        React.createElement(AuditLog, {
          auditLog: [
            {
              eventId: 'AUD-PARTIAL',
              timestamp: null,
              actor: 'INV-TEST',
              action: 'PARTIAL_ROW',
              targetId: null,
              prevHash: undefined,
              currentHash: ''
            }
          ]
        })
      );
    });

    expect(container.textContent).toContain('AUD-PARTIAL');
    expect(container.textContent).toContain('N/A');
  });

  it('Full <App /> E2E: connects PayDemo feed, preserves Baseline + investigates PD-neha@hdfc (₹50,000) & A05 leads, logs audit, keeps freezes/transfers intact after disconnect', async () => {
    const sockets = [];
    const fetchCalls = [];

    const makePayDemoTxn = (overrides) => ({
      utr: '123456789012',
      currency: 'INR',
      channel: 'UPI',
      note: 'Simulated Phase 5 test',
      fromName: 'Anita Sharma',
      fromBank: 'State Bank',
      toName: 'Counterparty',
      toBank: 'HDFC Bank',
      status: 'SUCCESS',
      source: 'app',
      ...overrides
    });

    const bootstrapTxs = [
      makePayDemoTxn({
        txnId: 'CYC1',
        fromUpi: 'anita@sbi',
        toUpi: 'priya@hdfc',
        toName: 'Priya Nair',
        amountPaise: 10000000,
        amount: 100000,
        timestamp: '2026-12-12T06:00:00.000Z',
        balanceAfterSender: 0,
        balanceAfterReceiver: 100000
      }),
      makePayDemoTxn({
        txnId: 'CYC2',
        fromUpi: 'priya@hdfc',
        fromName: 'Priya Nair',
        toUpi: 'ravi@canara',
        toName: 'Ravi Kumar',
        fromBank: 'HDFC Bank',
        toBank: 'Canara Bank',
        amountPaise: 10000000,
        amount: 100000,
        timestamp: '2026-12-12T06:05:00.000Z',
        balanceAfterSender: 0,
        balanceAfterReceiver: 100000
      }),
      makePayDemoTxn({
        txnId: 'CYC3',
        fromUpi: 'ravi@canara',
        fromName: 'Ravi Kumar',
        fromBank: 'Canara Bank',
        toUpi: 'anita@sbi',
        toName: 'Anita Sharma',
        toBank: 'State Bank',
        amountPaise: 10000000,
        amount: 100000,
        timestamp: '2026-12-12T06:10:00.000Z',
        balanceAfterSender: 0,
        balanceAfterReceiver: 100000
      }),
      makePayDemoTxn({
        txnId: 'FAIL1',
        fromUpi: 'ravi@canara',
        toUpi: 'neha@hdfc',
        amountPaise: 99000,
        amount: 990,
        status: 'FAILED',
        timestamp: '2026-12-12T06:11:00.000Z'
      })
    ];

    globalThis.fetch = async (url, init = {}) => {
      fetchCalls.push({ url: String(url), method: init.method || 'GET' });
      const parsed = new URL(String(url));
      if (parsed.pathname === '/api/health') {
        return { ok: true, status: 200, json: async () => ({ ok: true, transactions: bootstrapTxs.length }) };
      }
      if (parsed.pathname === '/api/users') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            users: [
              { id: 'U1', name: 'Anita Sharma', upi: 'anita@sbi', bank: 'State Bank', createdAt: '2026-12-01T00:00:00Z' },
              { id: 'U2', name: 'Priya Nair', upi: 'priya@hdfc', bank: 'HDFC Bank', createdAt: '2026-12-01T00:00:00Z' },
              { id: 'U3', name: 'Ravi Kumar', upi: 'ravi@canara', bank: 'Canara Bank', createdAt: '2026-12-01T00:00:00Z' },
              { id: 'U4', name: 'Neha Gupta', upi: 'neha@hdfc', bank: 'HDFC Bank', createdAt: '2026-12-01T00:00:00Z' }
            ]
          })
        };
      }
      if (parsed.pathname === '/api/transactions/export') {
        return { ok: true, status: 200, json: async () => ({ ok: true, transactions: bootstrapTxs }) };
      }
      if (parsed.pathname === '/api/transactions') {
        return { ok: true, status: 200, json: async () => ({ ok: true, transactions: [] }) };
      }
      return { ok: false, status: 404, json: async () => ({ ok: false }) };
    };

    class FakeEventSource {
      constructor(url) {
        this.url = url;
        this.listeners = new Map();
        this.closed = false;
        this.onopen = null;
        this.onerror = null;
        sockets.push(this);
      }
      addEventListener(name, fn) {
        const arr = this.listeners.get(name) || [];
        arr.push(fn);
        this.listeners.set(name, arr);
      }
      emit(name, payload) {
        if (this.closed) return;
        const evt = { data: JSON.stringify(payload) };
        for (const fn of this.listeners.get(name) || []) fn(evt);
        if (name === 'open' && typeof this.onopen === 'function') this.onopen(evt);
      }
      close() {
        this.closed = true;
      }
    }

    globalThis.EventSource = FakeEventSource;
    vi.resetModules();

    const [{ default: App }, { bankStore }] = await Promise.all([
      import('../src/App.jsx'),
      import('../src/bankStore.js')
    ]);
    bankStore.reset();
    const initialFrozen = { ...bankStore.getState().frozenAccounts };
    const initialSimHolds = { ...bankStore.getState().simulatedHolds };

    await act(async () => {
      root.render(React.createElement(App));
    });

    // Enter Investigator Portal directly from landing screen
    await act(async () => {
      findButton(container, 'Investigator Portal').click();
    });
    expect(container.querySelector('[data-testid="paydemo-connection-status"]').textContent).toBe('DISCONNECTED');

    // Configure LAN backend URL & opt in to live feed
    await act(async () => {
      setInputValue(container.querySelector('#paydemo-backend-url'), 'http://192.168.1.40:4000');
    });
    await act(async () => {
      container.querySelector('#paydemo-connect-btn').click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(sockets.length).toBe(1);
    await act(async () => {
      sockets[0].emit('hello', { message: 'connected', transactions: 4 });
      sockets[0].emit(
        'transaction',
        makePayDemoTxn({
          txnId: 'HOP4',
          fromUpi: 'anita@sbi',
          toUpi: 'neha@hdfc',
          toName: 'Neha Gupta',
          amountPaise: 5000000,
          amount: 50000,
          timestamp: '2026-12-12T06:15:00.000Z',
          balanceAfterSender: 50000,
          balanceAfterReceiver: 50000
        })
      );
    });

    expect(container.querySelector('[data-testid="paydemo-connection-status"]').textContent).toBe('CONNECTED');
    expect(container.textContent).toContain('Settled: 4');
    expect(container.textContent).toContain('Telemetry (Pending/Failed): 1');
    expect(container.textContent).toContain('PD-CASE-01');
    expect(container.textContent).toContain('PD-HOP4');

    // Verify Transactions tab filtering + inspect downstream PD-neha@hdfc -> INVESTIGATE
    await act(async () => {
      findButton(container, 'Transactions').click();
    });
    await act(async () => {
      container.querySelector('#source-filter-paydemo').click();
    });
    expect(container.textContent).toContain('Shared Ledger Transactions (4)');
    expect(container.textContent).toContain('PAYDEMO SIMULATED');

    const nehaTagBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      String(b.title || '').includes('PD-neha@hdfc')
    );
    expect(nehaTagBtn).toBeTruthy();

    await act(async () => {
      nehaTagBtn.click();
    });
    expect(container.querySelector('[data-testid="account-investigate-btn"]')).toBeNull();
    await act(async () => {
      container.querySelector('[data-testid="account-open-workspace-btn"]').click();
    });

    // Global multi-hop must resolve PD-CASE-01 seeds and yield ₹50,000 hold on PD-neha@hdfc
    expect(container.querySelector('[data-testid="investigation-workspace"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="fundtank-hold"]').textContent).toContain('₹50,000');
    expect(container.textContent).toContain('PD-CYC1');

    await act(async () => {
      container.querySelector('[data-testid="save-proportionate-decision-btn"]').click();
    });
    await act(async () => {
      await bankStore.flushAuditQueue();
    });
    expect(container.querySelector('[data-testid="decision-save-success"]')).toBeTruthy();

    // Return from workspace to InvestigatorDashboard, switch to Transactions -> Baseline A05 -> Officer Console
    await act(async () => {
      container.querySelector('[data-testid="workspace-back-to-evidence"]').click();
    });
    await act(async () => {
      findButton(container, 'Transactions').click();
    });
    await act(async () => {
      container.querySelector('#source-filter-baseline').click();
    });
    const a05TagBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      String(b.title || '').includes('A05')
    );
    await act(async () => {
      a05TagBtn.click();
    });
    await act(async () => {
      container.querySelector('[data-testid="account-open-workspace-btn"]').click();
    });
    const a05Leads = container.querySelector('[data-testid="investigate-leads-list"]')?.textContent || '';
    expect(a05Leads).toContain('Mahesh Gowda');
    expect(a05Leads).not.toContain('Upstream');

    // Return from workspace, disconnect PayDemo feed, confirm imported data + audit log stay intact
    await act(async () => {
      container.querySelector('[data-testid="workspace-back-to-evidence"]').click();
    });
    await act(async () => {
      container.querySelector('#paydemo-disconnect-btn').click();
    });
    expect(container.querySelector('[data-testid="paydemo-connection-status"]').textContent).toBe('DISCONNECTED');
    expect(container.textContent).toContain('Settled: 4');
    expect(sockets[0].closed).toBe(true);

    await act(async () => {
      findButton(container, 'Audit Log').click();
    });
    expect(container.textContent).toContain('PROPORTIONATE_DECISION_SAVED');
    expect(container.textContent).toContain('PD-neha@hdfc');

    // Verify inbound-only GET calls & intact bankStore freezes/transfers
    for (const c of fetchCalls) {
      expect(c.method).toBe('GET');
      expect(c.url.includes('/fraud/alert')).toBe(false);
      expect(c.url.includes('/admin/')).toBe(false);
    }
    expect(bankStore.getState().frozenAccounts).toEqual(initialFrozen);
    expect(bankStore.getState().simulatedHolds).toEqual(initialSimHolds);
    const txRes = bankStore.submitTransfer({ from: 'A01', to: 'A02', amount: 250, channel: 'UPI' });
    expect(txRes.ok).toBe(true);
  }, 15000);
});

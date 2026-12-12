import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bankStore } from '../src/bankStore.js';
import App from '../src/App.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function setNativeInputValue(input, value) {
  const proto = input instanceof window.HTMLSelectElement
    ? window.HTMLSelectElement.prototype
    : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event(input instanceof window.HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
}

function findButton(container, labelText) {
  return Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent.trim().includes(labelText)
  );
}

describe('FundTrace Direct Portal Flow — Investigator-Only Landing Page & Preserved Workflows', () => {
  let container;
  let root;

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    bankStore.reset();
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
    window.sessionStorage.clear();
    bankStore.reset();
    window.localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('displays only the Investigator Portal on the Landing page (Customer Portal card removed, no login inputs)', async () => {
    await act(async () => {
      root.render(React.createElement(App));
    });

    expect(container.textContent).toContain('Select FundTrace Portal');
    expect(container.textContent).toContain('SIMULATED – NO REAL MONEY');
    expect(findButton(container, 'Investigator Portal')).toBeTruthy();
    expect(findButton(container, 'Customer Portal')).toBeUndefined();
    expect(container.textContent).not.toContain('Personal Banking');
    expect(container.querySelector('#customer-account-input')).toBeNull();
    expect(container.querySelector('#investigator-username-input')).toBeNull();
    expect(container.querySelector('#investigator-password-input')).toBeNull();
  });

  it('opens Investigator Dashboard directly from Landing, preserves all 9 tabs & refresh, and returns to Landing on Exit', async () => {
    await act(async () => {
      root.render(React.createElement(App));
    });

    await act(async () => {
      findButton(container, 'Investigator Portal').click();
    });

    expect(container.querySelector('#investigator-username-input')).toBeNull();
    expect(container.querySelector('#investigator-password-input')).toBeNull();
    expect(container.textContent).toContain('FundTrace Investigator');
    expect(window.location.search).toBe('?view=investigator');

    for (const label of [
      'Priority Queue',
      'Transactions',
      'Evidence',
      'Report',
      'Bank Inbox',
      'Lien Packet',
      'Fraud Gym',
      'CSV & Rules',
      'Audit Log'
    ]) {
      expect(findButton(container, label)).toBeTruthy();
    }

    // Refresh restores Investigator Dashboard directly
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(React.createElement(App));
    });
    expect(container.textContent).toContain('FundTrace Investigator');
    expect(container.textContent).toContain('Priority Queue');

    // Exit returns cleanly to Landing page showing only Investigator Portal
    await act(async () => {
      findButton(container, 'Exit Portal').click();
    });
    expect(container.textContent).toContain('Select FundTrace Portal');
    expect(findButton(container, 'Customer Portal')).toBeUndefined();
  });

  it('preserves Customer Dashboard functionality & routes (?view=customer / Investigator header switch) intact', async () => {
    window.history.replaceState({}, '', '/?view=customer');
    await act(async () => {
      root.render(React.createElement(App));
    });

    expect(container.querySelector('#customer-account-input')).toBeNull();
    expect(container.textContent).toContain('Ravi Kumar');
    expect(container.textContent).toContain('*01');
    expect(container.textContent).toContain('Available Balance');
    expect(findButton(container, 'Send Money')).toBeTruthy();
    expect(findButton(container, 'Receive Money')).toBeTruthy();
    expect(findButton(container, 'Bank Transfer')).toBeTruthy();
    expect(findButton(container, 'Transaction History')).toBeTruthy();
    expect(findButton(container, 'View Account Details')).toBeTruthy();

    // Switching demo account cleanly via in-dashboard selector works
    const accountSelect = container.querySelector('select[aria-label="Demo Customer Account"]');
    expect(accountSelect).toBeTruthy();
    await act(async () => {
      setNativeInputValue(accountSelect, 'A11');
    });
    expect(container.textContent).toContain('Vinay Naik');
    expect(window.location.search).toContain('account=A11');
  });

  it('commits A01 -> A02 transfer via bankStore and shows exact matching tx immediately in Investigator Portal without duplication', async () => {
    const initialSnap = bankStore.getState();
    const initialMoney = initialSnap.totalSystemMoney;
    const initialTxCount = initialSnap.transactions.length;
    const a01Before = initialSnap.accounts.find((a) => a.accountId === 'A01').balance;
    const a02Before = initialSnap.accounts.find((a) => a.accountId === 'A02').balance;

    await act(async () => {
      root.render(React.createElement(App));
    });

    // Open Investigator Portal from Landing, then switch to Customer Portal via preserved header navigation
    await act(async () => {
      findButton(container, 'Investigator Portal').click();
    });
    await act(async () => {
      findButton(container, 'Customer Portal').click();
    });

    // Reject overdraft without polluting store
    await act(async () => {
      findButton(container, 'Send Money').click();
    });
    await act(async () => {
      setNativeInputValue(container.querySelector('#recipient-account-input'), 'A02');
      setNativeInputValue(container.querySelector('#transfer-amount-input'), '999999999');
    });
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      findButton(container, 'Confirm').click();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/Insufficient balance/i);
    expect(container.textContent).not.toContain('Transaction Successful');
    expect(bankStore.getState().transactions.length).toBe(initialTxCount);

    // Valid transfer A01 -> A02 ₹1,500 UPI
    await act(async () => {
      setNativeInputValue(container.querySelector('#recipient-account-input'), 'A02');
      setNativeInputValue(container.querySelector('#transfer-amount-input'), '1500');
      setNativeInputValue(container.querySelector('#transfer-channel-select'), 'UPI');
      setNativeInputValue(container.querySelector('#transfer-remark-input'), 'Direct portal sync');
    });
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      findButton(container, 'Confirm').click();
    });

    expect(container.textContent).toContain('Transaction Successful');
    expect(container.textContent).toContain('T131');

    await bankStore.flushAuditQueue();
    const afterStore = bankStore.getState();
    expect(afterStore.transactions.length).toBe(initialTxCount + 1);
    expect(afterStore.accounts.find((a) => a.accountId === 'A01').balance).toBe(a01Before - 1500);
    expect(afterStore.accounts.find((a) => a.accountId === 'A02').balance).toBe(a02Before + 1500);
    expect(afterStore.totalSystemMoney).toBe(initialMoney);

    // Switch back to Investigator Portal
    await act(async () => {
      findButton(container, 'Investigator Portal').click();
    });

    expect(container.textContent).toContain(`${initialTxCount + 1} transactions`);
    expect(container.textContent).toContain('T131');
    expect(container.textContent).toContain('₹1,500');

    await act(async () => {
      findButton(container, 'Transactions').click();
    });
    const rowsForT131 = Array.from(container.querySelectorAll('tbody tr')).filter((row) =>
      row.textContent.includes('T131')
    );
    expect(rowsForT131).toHaveLength(1);
    expect(rowsForT131[0].textContent).toContain('*01');
    expect(rowsForT131[0].textContent).toContain('*02');
    expect(rowsForT131[0].textContent).toContain('₹1,500');
    expect(rowsForT131[0].textContent).toContain('UPI');
    expect(rowsForT131[0].textContent).toContain('settled');
    expect(rowsForT131[0].textContent).toContain('Direct portal sync');
  });
});

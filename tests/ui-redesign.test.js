import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bankStore } from '../src/bankStore.js';
import App from '../src/App.jsx';
import {
  clearInvestigatorSession,
  getDemoOfficerConfig,
  verifyDemoOfficerCredentials
} from '../src/utils/demoAuth.js';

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

async function signInAsCustomer(container, accountId) {
  await act(async () => {
    findButton(container, 'Customer Login').click();
  });
  await act(async () => {
    setNativeInputValue(container.querySelector('#customer-account-input'), accountId);
  });
  await act(async () => {
    container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

async function signInAsInvestigator(container, username, password) {
  await act(async () => {
    setNativeInputValue(container.querySelector('#investigator-username-input'), username);
    setNativeInputValue(container.querySelector('#investigator-password-input'), password);
  });
  await act(async () => {
    container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

describe('FundTrace UI Redesign — Transaction Visibility & Officer Authentication', () => {
  let container;
  let root;

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    clearInvestigatorSession();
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
    clearInvestigatorSession();
    window.sessionStorage.clear();
    bankStore.reset();
    window.localStorage.clear();
  });

  it('starts on Role Selection screen without exposing private customer accounts before login', async () => {
    await act(async () => {
      root.render(React.createElement(App));
    });

    expect(container.textContent).toContain('Sign in to FundTrace');
    expect(findButton(container, 'Customer Login')).toBeTruthy();
    expect(findButton(container, 'Bank / Investigator Login')).toBeTruthy();
    expect(container.textContent).not.toContain('Ravi Kumar');
    expect(container.textContent).not.toContain('A01');
  });

  it('validates manual customer account login (no dropdown) and rejects invalid account numbers', async () => {
    await act(async () => {
      root.render(React.createElement(App));
    });

    await act(async () => {
      findButton(container, 'Customer Login').click();
    });

    expect(container.querySelectorAll('select')).toHaveLength(0);
    const input = container.querySelector('#customer-account-input');
    expect(input).toBeTruthy();

    await act(async () => {
      setNativeInputValue(input, 'UNKNOWN99');
    });
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('UNKNOWN99');

    await act(async () => {
      setNativeInputValue(container.querySelector('#customer-account-input'), 'a01');
    });
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(container.textContent).toContain('Ravi Kumar');
    expect(container.textContent).toContain('*01');
    expect(container.textContent).toContain('Available Balance');
    expect(findButton(container, 'Send Money')).toBeTruthy();
    expect(findButton(container, 'Receive Money')).toBeTruthy();
    expect(findButton(container, 'Bank Transfer')).toBeTruthy();
    expect(findButton(container, 'Transaction History')).toBeTruthy();
    expect(findButton(container, 'View Account Details')).toBeTruthy();
  });

  it('requires valid username and password for Investigator login, blocks ?view=investigator bypass, and returns to Role Selection on Logout', async () => {
    const demoCfg = getDemoOfficerConfig();
    expect(demoCfg.isSimulatedDemo).toBe(true);
    expect(verifyDemoOfficerCredentials('', '').ok).toBe(false);
    expect(verifyDemoOfficerCredentials(demoCfg.username, 'wrong-pass').ok).toBe(false);
    expect(verifyDemoOfficerCredentials(demoCfg.username, demoCfg.passcode).ok).toBe(true);

    // Direct URL ?view=investigator must NOT bypass login when unauthenticated
    window.history.replaceState({}, '', '/?view=investigator');
    await act(async () => {
      root.render(React.createElement(App));
    });
    expect(container.textContent).toContain('Bank / Investigator Sign In');
    expect(container.querySelector('#investigator-username-input')).toBeTruthy();
    expect(container.querySelector('#investigator-password-input')).toBeTruthy();
    expect(container.textContent).not.toContain('Priority Queue');

    // Missing credentials rejected
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('required');
    expect(container.textContent).not.toContain('Priority Queue');

    // Invalid credentials rejected
    await signInAsInvestigator(container, demoCfg.username, 'wrong-password');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Invalid officer username or password');
    expect(container.textContent).not.toContain('Priority Queue');

    // Valid credentials grant access and preserve all workbench tabs
    await signInAsInvestigator(container, demoCfg.username, demoCfg.passcode);
    expect(container.textContent).toContain('FundTrace Investigator');
    expect(container.textContent).toContain(demoCfg.username);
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

    // Logout clears session and returns to Role Selection; re-entering requires credentials again
    await act(async () => {
      findButton(container, 'Logout').click();
    });
    expect(container.textContent).toContain('Sign in to FundTrace');

    await act(async () => {
      findButton(container, 'Bank / Investigator Login').click();
    });
    expect(container.textContent).toContain('Bank / Investigator Sign In');
    expect(container.querySelector('#investigator-password-input')).toBeTruthy();
  });

  it('commits A01 -> A02 transfer via bankStore, shows exact matching tx in Investigator Transactions & Feed without duplication, and blocks rejected txs', async () => {
    const initialSnap = bankStore.getState();
    const initialMoney = initialSnap.totalSystemMoney;
    const initialTxCount = initialSnap.transactions.length;
    const a01Before = initialSnap.accounts.find((a) => a.accountId === 'A01').balance;
    const a02Before = initialSnap.accounts.find((a) => a.accountId === 'A02').balance;
    const demoCfg = getDemoOfficerConfig();

    await act(async () => {
      root.render(React.createElement(App));
    });

    await signInAsCustomer(container, 'A01');

    // 1. Attempt overdraft transfer (must fail and must NOT appear in bankStore or Investigator)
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

    // 2. Submit valid customer transfer A01 -> A02 ₹1,500 UPI
    await act(async () => {
      setNativeInputValue(container.querySelector('#recipient-account-input'), 'A02');
      setNativeInputValue(container.querySelector('#transfer-amount-input'), '1500');
      setNativeInputValue(container.querySelector('#transfer-channel-select'), 'UPI');
      setNativeInputValue(container.querySelector('#transfer-remark-input'), 'Rent split with A02');
    });
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      findButton(container, 'Confirm').click();
    });

    expect(container.textContent).toContain('Transaction Successful');
    expect(container.textContent).toContain('T131');
    expect(container.textContent).toContain('settled');

    // Verify exact shared store commit and conservation of money
    await bankStore.flushAuditQueue();
    const afterStore = bankStore.getState();
    expect(afterStore.transactions.length).toBe(initialTxCount + 1);
    const committedTx = afterStore.transactions.find((t) => (t.txId ?? t.id) === 'T131');
    expect(committedTx).toBeTruthy();
    expect(committedTx.from).toBe('A01');
    expect(committedTx.to).toBe('A02');
    expect(committedTx.amount).toBe(1500);
    expect(committedTx.channel).toBe('UPI');
    expect(committedTx.status).toBe('settled');
    expect(afterStore.accounts.find((a) => a.accountId === 'A01').balance).toBe(a01Before - 1500);
    expect(afterStore.accounts.find((a) => a.accountId === 'A02').balance).toBe(a02Before + 1500);
    expect(afterStore.totalSystemMoney).toBe(initialMoney);

    // 3. Switch to Investigator Login and authenticate
    await act(async () => {
      findButton(container, 'Investigator Login').click();
    });
    await signInAsInvestigator(container, demoCfg.username, demoCfg.passcode);

    // Verify immediate visibility on default Investigator dashboard (KPI + Live Feed)
    expect(container.textContent).toContain(`${initialTxCount + 1} transactions`);
    expect(container.textContent).toContain('T131');
    expect(container.textContent).toContain('₹1,500');
    expect(container.textContent).toContain('*01');
    expect(container.textContent).toContain('*02');
    expect(container.textContent).toContain('LIVE');

    // Open full Shared Ledger Transactions tab and verify single non-duplicated row with exact details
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
    expect(rowsForT131[0].textContent).toContain('Rent split with A02');

    // Repeated re-render & role switching must preserve and never duplicate T131
    await act(async () => {
      root.render(React.createElement(App));
    });
    const rowsAfterRerender = Array.from(container.querySelectorAll('tbody tr')).filter((row) =>
      row.textContent.includes('T131')
    );
    expect(rowsAfterRerender).toHaveLength(1);

    // Switch back to Customer A02 and back to Investigator -> T131 still intact and visible
    await act(async () => {
      findButton(container, 'Customer Login').click();
    });
    await act(async () => {
      setNativeInputValue(container.querySelector('#customer-account-input'), 'A02');
    });
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(container.textContent).toContain('T131');

    await act(async () => {
      findButton(container, 'Investigator Login').click();
    });
    await signInAsInvestigator(container, demoCfg.username, demoCfg.passcode);
    await act(async () => {
      findButton(container, 'Transactions').click();
    });
    expect(
      Array.from(container.querySelectorAll('tbody tr')).filter((row) => row.textContent.includes('T131'))
    ).toHaveLength(1);
  });
});

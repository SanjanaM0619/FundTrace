// Intervention Engine: Simulated Bank Store.
// Contract defined in FUNCTION_CONTRACTS.md Section 5.

import defaultData from './data/data.json' with { type: 'json' };

const VALID_CHANNELS = new Set(['UPI', 'NEFT', 'IMPS', 'RTGS']);

function cloneAccount(acc) {
  return { ...acc };
}

function cloneTx(tx) {
  return { ...tx };
}

function isSettledTx(tx) {
  return tx != null && (tx.status === undefined || tx.status === 'settled');
}

function parseMaxTxMs(transactions) {
  let maxMs = 0;
  for (const tx of transactions) {
    const t = Date.parse(tx.timestamp);
    if (Number.isFinite(t) && t > maxMs) maxMs = t;
  }
  return maxMs;
}

function computeNextSeq(transactions) {
  let maxNum = 0;
  for (const tx of transactions) {
    const match = typeof tx.id === 'string' && /^T(\d+)$/.exec(tx.id);
    if (match) {
      const n = Number(match[1]);
      if (Number.isSafeInteger(n) && n > maxNum) maxNum = n;
    }
  }
  return maxNum + 1;
}

function createInitialState(initialState) {
  const source = initialState ?? defaultData;
  const rawAccounts = Array.isArray(source.accounts) ? source.accounts : defaultData.accounts;
  const rawTxs = Array.isArray(source.transactions) ? source.transactions : defaultData.transactions;

  const accounts = rawAccounts.map(cloneAccount);
  const transactions = rawTxs.filter(isSettledTx).map(cloneTx);
  const existingIds = new Set(transactions.map((tx) => tx.id));
  const clockFn = typeof initialState?.clock === 'function' ? initialState.clock : () => Date.now();

  return {
    accounts,
    transactions,
    existingIds,
    nextSeq: computeNextSeq(transactions),
    lastTxMs: parseMaxTxMs(transactions),
    clockFn,
  };
}

let internal = createInitialState();
const listeners = new Set();

function snapshot() {
  return {
    accounts: internal.accounts.map(cloneAccount),
    transactions: internal.transactions.map(cloneTx),
  };
}

function notifyAll() {
  for (const fn of listeners) {
    fn(snapshot());
  }
}

function nextUniqueId() {
  let seq = internal.nextSeq;
  let candidate = `T${String(seq).padStart(3, '0')}`;
  while (internal.existingIds.has(candidate)) {
    seq += 1;
    candidate = `T${String(seq).padStart(3, '0')}`;
  }
  internal.existingIds.add(candidate);
  internal.nextSeq = seq + 1;
  return candidate;
}

function reject(reason) {
  return { ok: false, tx: null, reason };
}

/**
 * Simulated bank store managing defensive state snapshots, validated transfers,
 * subscriber notifications, and deterministic test resets.
 */
export const bankStore = {
  /**
   * Return a defensive snapshot of accounts and settled transactions.
   * @returns {{ accounts: Array<object>, transactions: Array<object> }}
   */
  getState() {
    return snapshot();
  },

  /**
   * Validate and execute a simulated transfer, keeping rejected transfers out of state.
   * @param {{ from: string, to: string, amount: number, channel: string }} transfer
   * @returns {{ ok: boolean, tx: object|null, reason: string|null }}
   */
  submitTransfer(transfer) {
    if (!transfer || typeof transfer !== 'object') {
      return reject('Invalid transfer payload');
    }
    const { from, to, amount, channel } = transfer;

    if (typeof from !== 'string' || typeof to !== 'string' || !from || !to) {
      return reject('Sender and receiver account IDs are required');
    }
    if (from === to) {
      return reject('Self-transfers are not allowed');
    }
    if (!VALID_CHANNELS.has(channel)) {
      return reject(`Invalid channel: ${String(channel)}`);
    }
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      return reject('Transfer amount must be a positive finite number');
    }

    const fromAcc = internal.accounts.find((a) => a.id === from);
    if (!fromAcc) {
      return reject(`Unknown sender account: ${from}`);
    }
    const toAcc = internal.accounts.find((a) => a.id === to);
    if (!toAcc) {
      return reject(`Unknown receiver account: ${to}`);
    }
    if (fromAcc.status === 'frozen') {
      return reject(`Sender account ${from} is frozen`);
    }
    if (fromAcc.balance < amount) {
      return reject(`Insufficient balance in ${from}`);
    }

    const clockMs = internal.clockFn();
    if (typeof clockMs !== 'number' || !Number.isFinite(clockMs)) {
      return reject('Invalid store clock timestamp');
    }

    const txMs = Math.max(clockMs, internal.lastTxMs + 1);
    internal.lastTxMs = txMs;
    const timestamp = new Date(txMs).toISOString();
    const dateStr = timestamp.slice(0, 10);

    fromAcc.balance -= amount;
    toAcc.balance += amount;
    fromAcc.lastActiveDate = dateStr;
    toAcc.lastActiveDate = dateStr;

    const tx = {
      id: nextUniqueId(),
      from,
      to,
      amount,
      timestamp,
      channel,
      status: 'settled',
    };

    internal.transactions.push(tx);
    notifyAll();

    return { ok: true, tx: cloneTx(tx), reason: null };
  },

  /**
   * Subscribe to state changes; returns an unsubscribe callback.
   * @param {(state: { accounts: Array<object>, transactions: Array<object> }) => void} fn
   * @returns {() => void}
   */
  subscribe(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('Subscriber must be a function');
    }
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },

  /**
   * Restore initial state (defaulting to src/data/data.json) and notify subscribers.
   * @param {{ accounts?: Array<object>, transactions?: Array<object>, clock?: () => number }} [initialState]
   */
  reset(initialState) {
    internal = createInitialState(initialState);
    notifyAll();
  },
};

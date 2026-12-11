import initialAccounts from '../sample_data/accounts.json';
import initialTransactions from '../sample_data/transactions.json';
import { getInitialBankNotices, normalizeNotice } from './integration/noticeAdapter.js';
import { DEFAULT_DETECTION_CONFIG } from './integration/detectionAdapter.js';
import { createAuditEntry } from './audit.js';

export const STORAGE_KEY = 'f4_fund_trail_bank_store_v1';
export const BROADCAST_CHANNEL_NAME = 'f4_fund_trail_sync';
export const SUPPORTED_CHANNELS = ['UPI', 'IMPS', 'NEFT', 'RTGS'];
export const INITIAL_SIMULATED_TIME = '2026-12-10T10:00:00.000Z';

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function computeNextTxId(transactions) {
  let maxNum = 0;
  for (const tx of transactions) {
    const m = /^TX-(\d+)$/.exec(tx.txId || '');
    if (m) {
      maxNum = Math.max(maxNum, Number(m[1]));
    }
  }
  return `TX-${String(maxNum + 1).padStart(4, '0')}`;
}

function computeNextNoticeId(notices) {
  let maxNum = 1000;
  for (const n of notices) {
    const m = /^NTC-(\d+)$/.exec(n.noticeId || '');
    if (m) {
      maxNum = Math.max(maxNum, Number(m[1]));
    }
  }
  return `NTC-${maxNum + 1}`;
}

/**
 * Factory to create an isolated or shared bankStore instance.
 * Keeps accounts, transactions, simulated clock, notices, threshold config, and hash-chained audit log.
 */
export function createBankStore({
  storage = typeof window !== 'undefined' ? window.localStorage : null,
  storageKey = STORAGE_KEY,
  enableBroadcast = typeof BroadcastChannel !== 'undefined'
} = {}) {
  const tabId = `TAB-${Math.random().toString(36).slice(2, 10)}`;
  const subscribers = new Set();
  let channel = null;
  let auditQueue = Promise.resolve();

  function buildInitialState() {
    return {
      accounts: clone(initialAccounts),
      transactions: clone(initialTransactions),
      simulatedTime: INITIAL_SIMULATED_TIME,
      notices: getInitialBankNotices(),
      auditLog: [],
      thresholdConfig: { ...DEFAULT_DETECTION_CONFIG },
      caseStatuses: {},
      lastTransferResult: null
    };
  }

  function loadState() {
    if (storage) {
      try {
        const raw = storage.getItem(storageKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed.accounts) && Array.isArray(parsed.transactions)) {
            return {
              ...buildInitialState(),
              ...parsed
            };
          }
        }
      } catch {
        // Ignore corrupted localStorage and fall back to seed data
      }
    }
    return buildInitialState();
  }

  let state = loadState();

  function persistAndNotify({ broadcast = true } = {}) {
    if (storage) {
      try {
        storage.setItem(storageKey, JSON.stringify(state));
      } catch {
        // Ignore storage quota errors in constrained environments
      }
    }
    if (broadcast && channel) {
      try {
        channel.postMessage({
          type: 'STATE_SYNC',
          senderTabId: tabId,
          payload: state
        });
      } catch {
        // Ignore closed channel errors
      }
    }
    const snapshot = getState();
    for (const fn of subscribers) {
      fn(snapshot);
    }
  }

  if (enableBroadcast) {
    try {
      channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      channel.onmessage = (event) => {
        const msg = event?.data;
        if (!msg || msg.senderTabId === tabId || msg.type !== 'STATE_SYNC') return;
        if (msg.payload && Array.isArray(msg.payload.accounts)) {
          state = clone(msg.payload);
          const snapshot = getState();
          for (const fn of subscribers) {
            fn(snapshot);
          }
        }
      };
    } catch {
      channel = null;
    }
  }

  function queueAuditEvent({ actor = 'INV-DEMO-01', action, targetId = null, details = null }) {
    const timestamp = state.simulatedTime;
    auditQueue = auditQueue.then(async () => {
      const entry = await createAuditEntry({
        previousEntries: state.auditLog,
        timestamp,
        actor,
        action,
        targetId,
        details
      });
      state = {
        ...state,
        auditLog: [...state.auditLog, entry]
      };
      persistAndNotify({ broadcast: true });
      return entry;
    });
    return auditQueue;
  }

  function getState() {
    const totalSystemMoney = state.accounts.reduce((sum, acc) => sum + Number(acc.balance || 0), 0);
    return {
      ...clone(state),
      totalSystemMoney
    };
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') {
      throw new Error('subscribe(fn) requires a callback function');
    }
    subscribers.add(fn);
    return () => {
      subscribers.delete(fn);
    };
  }

  function submitTransfer({ from, to, amount, channel: paymentChannel, note = '' }) {
    const numAmount = Number(amount);

    if (!Number.isFinite(numAmount) || numAmount <= 0) {
      const res = { ok: false, tx: null, reason: 'Transfer amount must be greater than zero.' };
      state = { ...state, lastTransferResult: res };
      persistAndNotify();
      return res;
    }

    if (!SUPPORTED_CHANNELS.includes(paymentChannel)) {
      const res = {
        ok: false,
        tx: null,
        reason: `Unsupported payment channel "${paymentChannel}". Allowed: ${SUPPORTED_CHANNELS.join(', ')}.`
      };
      state = { ...state, lastTransferResult: res };
      persistAndNotify();
      return res;
    }

    if (!from || !to) {
      const res = { ok: false, tx: null, reason: 'Both sender and receiver accounts are required.' };
      state = { ...state, lastTransferResult: res };
      persistAndNotify();
      return res;
    }

    if (from === to) {
      const res = { ok: false, tx: null, reason: 'Sender and receiver cannot be the same account.' };
      state = { ...state, lastTransferResult: res };
      persistAndNotify();
      return res;
    }

    const senderIdx = state.accounts.findIndex((a) => a.accountId === from);
    if (senderIdx === -1) {
      const res = { ok: false, tx: null, reason: `Sender account "${from}" does not exist.` };
      state = { ...state, lastTransferResult: res };
      persistAndNotify();
      return res;
    }

    const receiverIdx = state.accounts.findIndex((a) => a.accountId === to);
    if (receiverIdx === -1) {
      const res = { ok: false, tx: null, reason: `Receiver account "${to}" does not exist.` };
      state = { ...state, lastTransferResult: res };
      persistAndNotify();
      return res;
    }

    const sender = state.accounts[senderIdx];
    const receiver = state.accounts[receiverIdx];

    if (sender.balance < numAmount) {
      const res = {
        ok: false,
        tx: null,
        reason: `Insufficient balance in ${from} (available: ${sender.balance}, requested: ${numAmount}).`
      };
      state = { ...state, lastTransferResult: res };
      persistAndNotify();
      return res;
    }

    // Advance simulated clock by 1 minute per transfer
    const nextClockMs = Date.parse(state.simulatedTime) + 60 * 1000;
    const txTimestamp = new Date(nextClockMs).toISOString();
    const tx = {
      txId: computeNextTxId(state.transactions),
      from,
      to,
      amount: numAmount,
      channel: paymentChannel,
      timestamp: txTimestamp,
      note: note || `Simulated ${paymentChannel} transfer`
    };

    const nextAccounts = state.accounts.map((acc) => {
      if (acc.accountId === from) {
        return { ...acc, balance: Number((acc.balance - numAmount).toFixed(2)) };
      }
      if (acc.accountId === to) {
        return { ...acc, balance: Number((acc.balance + numAmount).toFixed(2)) };
      }
      return acc;
    });

    const result = { ok: true, tx };
    state = {
      ...state,
      accounts: nextAccounts,
      transactions: [...state.transactions, tx],
      simulatedTime: txTimestamp,
      lastTransferResult: result
    };

    persistAndNotify();
    queueAuditEvent({
      actor: `CUST-${from}`,
      action: 'TRANSFER_SUBMITTED',
      targetId: tx.txId,
      details: { from, to, amount: numAmount, channel: paymentChannel }
    });

    return result;
  }

  function advanceTime(minutes = 15, actor = 'SIM-CLOCK') {
    const mins = Number(minutes);
    if (!Number.isFinite(mins) || mins <= 0) return state.simulatedTime;
    const nextIso = new Date(Date.parse(state.simulatedTime) + mins * 60 * 1000).toISOString();
    state = { ...state, simulatedTime: nextIso };
    persistAndNotify();
    queueAuditEvent({
      actor,
      action: 'CLOCK_ADVANCED',
      targetId: nextIso,
      details: { minutes: mins }
    });
    return nextIso;
  }

  function addCsvTransactions(validRows = [], actor = 'INV-DEMO-01') {
    if (!Array.isArray(validRows) || validRows.length === 0) return 0;
    const existingIds = new Set(state.transactions.map((t) => t.txId));
    const freshRows = validRows.filter((r) => !existingIds.has(r.txId));
    if (freshRows.length === 0) return 0;

    state = {
      ...state,
      transactions: [...state.transactions, ...freshRows]
    };
    persistAndNotify();
    queueAuditEvent({
      actor,
      action: 'CSV_UPLOADED',
      targetId: `BATCH-${freshRows.length}`,
      details: { importedTxIds: freshRows.map((r) => r.txId) }
    });
    return freshRows.length;
  }

  function respondToNotice({ noticeId, action, actingBank, actor = 'INV-DEMO-01', note = '', followUpNotice = null }) {
    const statusMap = {
      ACKNOWLEDGE: 'ACKNOWLEDGED',
      REQUEST_INFO: 'INFO_REQUESTED',
      SIMULATED_HOLD: 'SIMULATED_HOLD'
    };
    const nextStatus = statusMap[action] || action;
    const timestamp = state.simulatedTime;

    let updatedNotice = null;
    const nextNotices = state.notices.map((n) => {
      if (n.noticeId !== noticeId) return n;
      const responseEntry = {
        action: nextStatus,
        actingBank: actingBank || n.toBank,
        actor,
        note: note || `${nextStatus} recorded by ${actingBank || n.toBank}`,
        timestamp
      };
      updatedNotice = {
        ...n,
        status: nextStatus,
        responses: [...(n.responses || []), responseEntry]
      };
      return updatedNotice;
    });

    if (!updatedNotice) return null;

    let finalNotices = nextNotices;
    if (followUpNotice) {
      const normalized = normalizeNotice({
        ...followUpNotice,
        noticeId: followUpNotice.noticeId || computeNextNoticeId(nextNotices),
        parentNoticeId: noticeId,
        createdAt: timestamp
      });
      finalNotices = [...nextNotices, normalized];
    }

    // If simulated hold placed, reflect simulated status on target account if present
    let nextAccounts = state.accounts;
    if (nextStatus === 'SIMULATED_HOLD') {
      nextAccounts = state.accounts.map((acc) =>
        acc.accountId === updatedNotice.toAccount ? { ...acc, status: 'SIMULATED_HOLD' } : acc
      );
    }

    state = {
      ...state,
      notices: finalNotices,
      accounts: nextAccounts
    };
    persistAndNotify();

    const auditActionMap = {
      ACKNOWLEDGE: 'NOTICE_ACKNOWLEDGED',
      REQUEST_INFO: 'INFO_REQUESTED',
      SIMULATED_HOLD: 'SIMULATED_HOLD_PLACED'
    };

    queueAuditEvent({
      actor,
      action: auditActionMap[action] || 'INVESTIGATOR_ACTION',
      targetId: noticeId,
      details: { caseId: updatedNotice.caseId, actingBank: actingBank || updatedNotice.toBank, note }
    });

    return updatedNotice;
  }

  function addIncomingNotice(rawNotice, actor = 'NOTICE-ENGINE') {
    const normalized = normalizeNotice({
      ...rawNotice,
      noticeId: rawNotice.noticeId || computeNextNoticeId(state.notices),
      createdAt: rawNotice.createdAt || state.simulatedTime
    });
    state = {
      ...state,
      notices: [...state.notices, normalized]
    };
    persistAndNotify();
    queueAuditEvent({
      actor,
      action: 'FOLLOWUP_NOTICE_RECEIVED',
      targetId: normalized.noticeId,
      details: { caseId: normalized.caseId, parentNoticeId: normalized.parentNoticeId }
    });
    return normalized;
  }

  function updateThresholdConfig(nextConfig, actor = 'INV-DEMO-01') {
    state = {
      ...state,
      thresholdConfig: {
        ...state.thresholdConfig,
        ...nextConfig
      }
    };
    persistAndNotify();
    queueAuditEvent({
      actor,
      action: 'CONFIG_CHANGED',
      targetId: 'DETECTION_CONFIG',
      details: nextConfig
    });
  }

  function updateCaseStatus(caseId, status, actor = 'INV-DEMO-01') {
    state = {
      ...state,
      caseStatuses: {
        ...state.caseStatuses,
        [caseId]: status
      }
    };
    persistAndNotify();
    queueAuditEvent({
      actor,
      action: 'CASE_STATUS_UPDATED',
      targetId: caseId,
      details: { status }
    });
  }

  function recordAuditEvent(payload) {
    return queueAuditEvent(payload);
  }

  function resetDemo() {
    state = buildInitialState();
    persistAndNotify();
    return getState();
  }

  function close() {
    if (channel) {
      channel.close();
      channel = null;
    }
    subscribers.clear();
  }

  return {
    getState,
    subscribe,
    submitTransfer,
    advanceTime,
    addCsvTransactions,
    respondToNotice,
    addIncomingNotice,
    updateThresholdConfig,
    updateCaseStatus,
    recordAuditEvent,
    resetDemo,
    flushAuditQueue: () => auditQueue,
    close
  };
}

export const bankStore = createBankStore();

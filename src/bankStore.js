import sharedData from './data/data.json' with { type: 'json' };
import { detect } from './detect.js';
import { runInterbankNotices, normalizeNotice } from './integration/noticeAdapter.js';
import { DEFAULT_DETECTION_CONFIG } from './integration/detectionAdapter.js';
import { toBackendAccounts, toBackendTransactions } from './integration/attributionAdapter.js';
import { createAuditEntry } from './audit.js';

export const STORAGE_KEY = 'f4_fund_trail_bank_store_v2';
export const BROADCAST_CHANNEL_NAME = 'f4_fund_trail_sync';
export const SUPPORTED_CHANNELS = ['UPI', 'IMPS', 'NEFT', 'RTGS'];
const VALID_CHANNELS = new Set(SUPPORTED_CHANNELS);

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

function computeMaxTxIso(transactions) {
  let maxMs = Date.parse('2026-11-20T21:24:00.000Z');
  for (const tx of transactions) {
    const ms = Date.parse(tx.timestamp);
    if (Number.isFinite(ms) && ms > maxMs) maxMs = ms;
  }
  return new Date(maxMs + 60 * 1000).toISOString();
}

export const INITIAL_SIMULATED_TIME = computeMaxTxIso(sharedData.transactions || []);

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function normalizeSeedAccounts(accounts) {
  return accounts.map((acc) => ({
    ...acc,
    id: acc.id ?? acc.accountId,
    accountId: acc.accountId ?? acc.id,
    holderName: acc.holderName ?? acc.name ?? '',
    bankName: acc.bankName ?? acc.branch ?? 'Branch',
    accountType: acc.accountType ?? 'SAVINGS',
    kycTier: acc.kycTier ?? (acc.declaredMonthlyIncome ? 'FULL_KYC' : 'MIN_KYC'),
    simulatedHold: Boolean(acc.simulatedHold)
  }));
}

function normalizeSeedTransactions(transactions) {
  return transactions.filter(isSettledTx).map((tx) => ({
    ...tx,
    id: tx.id ?? tx.txId,
    txId: tx.txId ?? tx.id,
    status: tx.status ?? 'settled',
    note: tx.note ?? `${tx.channel} transfer`
  }));
}

function computeNextTxSpec(transactions) {
  let maxNum = 0;
  let usesShortPrefix = true;
  for (const tx of transactions) {
    const id = tx.id ?? tx.txId ?? '';
    const mShort = /^T(\d+)$/.exec(id);
    if (mShort) {
      maxNum = Math.max(maxNum, Number(mShort[1]));
      continue;
    }
    const mLong = /^TX-(\d+)$/.exec(id);
    if (mLong) {
      usesShortPrefix = false;
      maxNum = Math.max(maxNum, Number(mLong[1]));
    }
  }
  return { nextSeq: maxNum + 1, usesShortPrefix };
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
 * Recomputes P2 interbank notices using ONLY real P2 frozenAccounts (not simulated dashboard holds).
 */
function recomputeBackendNotices({
  accounts,
  transactions,
  frozenAccounts,
  simulatedHolds = {},
  simulatedTime,
  previousNotices = []
}) {
  const backendAccounts = toBackendAccounts(accounts).map((acc) => ({
    ...acc,
    declaredMonthlyIncome:
      acc.declaredMonthlyIncome === null || acc.externalSource === 'PAYDEMO' || acc.source === 'paydemo'
        ? (typeof acc.declaredMonthlyIncome === 'number' ? acc.declaredMonthlyIncome : null)
        : (acc.declaredMonthlyIncome ?? 100000),
    lastActiveDate: acc.lastActiveDate ?? '2026-01-01',
    // Preserve P2 status; never coerce dashboard SIMULATED_HOLD into P2 'frozen'
    status: acc.status === 'frozen' ? 'frozen' : (acc.status === 'dormant' ? 'dormant' : 'active')
  }));
  const backendTxs = toBackendTransactions(transactions).filter(isSettledTx);
  if (backendAccounts.length === 0 || backendTxs.length === 0) {
    return previousNotices;
  }

  const R = detect({ accounts: backendAccounts, transactions: backendTxs });
  const nowMs = Date.parse(simulatedTime) || Date.now();
  const batch = runInterbankNotices({
    accounts: backendAccounts,
    transactions: backendTxs,
    trailIds: R.trailIds,
    holds: R.holds,
    frozen: frozenAccounts,
    nowMs
  });

  const prevById = new Map(previousNotices.map((n) => [n.noticeId, n]));
  const merged = batch.notices.map((n) => {
    const prev = prevById.get(n.noticeId);
    const simHoldMs = simulatedHolds?.[n.accountId] ?? null;
    const prevStatus =
      prev?.status && prev.status !== 'SENT' && prev.status !== 'SIMULATED_HOLD'
        ? prev.status
        : null;
    return {
      ...n,
      simulatedHoldAtMs: simHoldMs,
      status: n.frozenAtMs ? 'ENGINE_FROZEN' : (prev?.status === 'SIMULATED_HOLD' ? 'SIMULATED_HOLD' : (prevStatus ?? n.status)),
      responses: prev?.responses || []
    };
  });

  // Preserve manually triggered follow-up notices linked via parentNoticeId
  const mergedIds = new Set(merged.map((n) => n.noticeId));
  for (const prev of previousNotices) {
    if (!mergedIds.has(prev.noticeId) && prev.parentNoticeId) {
      merged.push(prev);
    }
  }
  return merged;
}

/**
 * Centralized bankStore compatible with P2 BankStore contract (getState, submitTransfer, subscribe, reset)
 * while preserving F4 localStorage, BroadcastChannel, simulated clock, notices, and audit log.
 * Clearly separates simulated dashboard holds (simulatedHolds) from real P2 freeze decisions (frozenAccounts).
 */
export function createBankStore({
  storage = typeof window !== 'undefined' ? window.localStorage : null,
  storageKey = STORAGE_KEY,
  enableBroadcast = typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined'
} = {}) {
  const tabId = `TAB-${Math.random().toString(36).slice(2, 10)}`;
  const subscribers = new Set();
  let channel = null;
  let auditQueue = Promise.resolve();
  let generation = 0;

  let existingIds = new Set();
  let nextSeq = 1;
  let usesShortPrefix = true;
  let lastTxMs = 0;
  let customClockFn = null;

  function syncRuntimeCounters(txs, clockFn = null) {
    existingIds = new Set(txs.map((tx) => tx.id ?? tx.txId).filter(Boolean));
    const spec = computeNextTxSpec(txs);
    nextSeq = spec.nextSeq;
    usesShortPrefix = spec.usesShortPrefix;
    lastTxMs = parseMaxTxMs(txs);
    customClockFn = typeof clockFn === 'function' ? clockFn : null;
  }

  function nextUniqueId() {
    let seq = nextSeq;
    const formatId = (n) =>
      usesShortPrefix ? `T${String(n).padStart(3, '0')}` : `TX-${String(n).padStart(4, '0')}`;
    let candidate = formatId(seq);
    while (existingIds.has(candidate)) {
      seq += 1;
      candidate = formatId(seq);
    }
    existingIds.add(candidate);
    nextSeq = seq + 1;
    return candidate;
  }

  function buildInitialState(initialOverride = null) {
    const src = initialOverride ?? sharedData;
    const rawAccounts = Array.isArray(src.accounts) ? src.accounts : sharedData.accounts;
    const rawTxs = Array.isArray(src.transactions) ? src.transactions : sharedData.transactions;

    const accounts = normalizeSeedAccounts(clone(rawAccounts));
    const transactions = normalizeSeedTransactions(clone(rawTxs));
    const clockFn = typeof initialOverride?.clock === 'function' ? initialOverride.clock : null;

    syncRuntimeCounters(transactions, clockFn);

    let simulatedTime = src.simulatedTime;
    if (!simulatedTime) {
      if (clockFn) {
        const initMs = clockFn();
        simulatedTime = Number.isFinite(initMs) ? new Date(initMs).toISOString() : computeMaxTxIso(transactions);
      } else {
        simulatedTime = computeMaxTxIso(transactions);
      }
    }

    const frozenAccounts = {};
    const simulatedHolds = {};
    for (const acc of accounts) {
      if (acc.status === 'frozen') {
        frozenAccounts[acc.accountId] = Date.parse(simulatedTime) || Date.now();
      } else if (acc.simulatedHold || acc.status === 'SIMULATED_HOLD') {
        simulatedHolds[acc.accountId] = Date.parse(simulatedTime) || Date.now();
      }
    }

    const notices = recomputeBackendNotices({
      accounts,
      transactions,
      frozenAccounts,
      simulatedHolds,
      simulatedTime
    });

    return {
      accounts,
      transactions,
      simulatedTime,
      frozenAccounts,
      simulatedHolds,
      notices,
      auditLog: [],
      reported1930Accounts: {},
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
            const loaded = {
              ...buildInitialState(),
              ...parsed,
              accounts: normalizeSeedAccounts(parsed.accounts),
              transactions: normalizeSeedTransactions(parsed.transactions),
              simulatedHolds: parsed.simulatedHolds || {},
              frozenAccounts: parsed.frozenAccounts || {},
              reported1930Accounts:
                parsed.reported1930Accounts && typeof parsed.reported1930Accounts === 'object'
                  ? parsed.reported1930Accounts
                  : reconstructReported1930FromAudit(parsed.auditLog)
            };
            syncRuntimeCounters(loaded.transactions, null);
            return loaded;
          }
        }
      } catch {
        // Ignore corrupted localStorage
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
        // Ignore storage quota errors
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
        // Ignore closed channel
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
      if (typeof channel.unref === 'function') {
        channel.unref();
      }
      channel.onmessage = (event) => {
        const msg = event?.data;
        if (!msg || msg.senderTabId === tabId || msg.type !== 'STATE_SYNC') return;
        if (msg.payload && Array.isArray(msg.payload.accounts)) {
          state = clone(msg.payload);
          syncRuntimeCounters(state.transactions || [], customClockFn);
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

  function reconstructReported1930FromAudit(auditEntries = []) {
    const out = {};
    for (const entry of Array.isArray(auditEntries) ? auditEntries : []) {
      if (!entry?.targetId) continue;
      if (entry.action === 'NCRP_1930_REPORTED') {
        out[entry.targetId] = {
          reported: true,
          reportedAt: entry.timestamp || null,
          actor: entry.actor || 'INVESTIGATOR'
        };
      } else if (entry.action === 'NCRP_1930_CLEARED') {
        delete out[entry.targetId];
      }
    }
    return out;
  }

  function queueAuditEvent({ actor = 'INV-DEMO-01', action, targetId = null, details = null }) {
    if (targetId && (action === 'NCRP_1930_REPORTED' || action === 'NCRP_1930_CLEARED')) {
      const nextReported = { ...(state.reported1930Accounts || {}) };
      if (action === 'NCRP_1930_REPORTED') {
        nextReported[targetId] = {
          reported: true,
          reportedAt: state.simulatedTime,
          actor
        };
      } else {
        delete nextReported[targetId];
      }
      state = {
        ...state,
        reported1930Accounts: nextReported
      };
      persistAndNotify({ broadcast: true });
    }
    const timestamp = state.simulatedTime;
    const expectedGeneration = generation;
    auditQueue = auditQueue.then(async () => {
      if (generation !== expectedGeneration) return null;
      const entry = await createAuditEntry({
        previousEntries: state.auditLog,
        timestamp,
        actor,
        action,
        targetId,
        details
      });
      if (generation !== expectedGeneration) return null;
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
      throw new TypeError('Subscriber must be a function');
    }
    subscribers.add(fn);
    return () => {
      subscribers.delete(fn);
    };
  }

  function rejectTransfer(reason) {
    const res = { ok: false, tx: null, reason };
    state = { ...state, lastTransferResult: res };
    return res;
  }

  function submitTransfer(transfer) {
    if (!transfer || typeof transfer !== 'object') {
      return rejectTransfer('Invalid transfer payload.');
    }

    const { from, to, amount, channel: paymentChannel, note = '' } = transfer;

    if (typeof from !== 'string' || typeof to !== 'string' || !from || !to) {
      return rejectTransfer('Sender and receiver account IDs are required.');
    }

    if (from === to) {
      return rejectTransfer('Sender and receiver cannot be the same account.');
    }

    if (!VALID_CHANNELS.has(paymentChannel)) {
      return rejectTransfer(
        `Unsupported payment channel "${String(paymentChannel)}". Allowed: ${SUPPORTED_CHANNELS.join(', ')}.`
      );
    }

    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      return rejectTransfer('Transfer amount must be a positive finite number.');
    }

    const sender = state.accounts.find((a) => (a.accountId ?? a.id) === from);
    if (!sender) {
      return rejectTransfer(`Sender account "${from}" does not exist.`);
    }

    const receiver = state.accounts.find((a) => (a.accountId ?? a.id) === to);
    if (!receiver) {
      return rejectTransfer(`Receiver account "${to}" does not exist.`);
    }

    // Distinguish real P2 engine freeze vs simulated dashboard hold
    if (sender.status === 'frozen') {
      return rejectTransfer(`Sender account ${from} is frozen (P2 engine freeze).`);
    }

    if (sender.simulatedHold || sender.status === 'SIMULATED_HOLD') {
      return rejectTransfer(
        `Blocked by simulated dashboard hold on ${from} (demo hold, not a real bank freeze).`
      );
    }

    if (sender.balance < amount) {
      return rejectTransfer(
        `Insufficient balance in ${from} (available: ${sender.balance}, requested: ${amount}).`
      );
    }

    let txMs;
    if (customClockFn) {
      const clockMs = customClockFn();
      if (typeof clockMs !== 'number' || !Number.isFinite(clockMs)) {
        return rejectTransfer('Invalid store clock timestamp.');
      }
      txMs = Math.max(clockMs, lastTxMs + 1);
    } else {
      const currentSimMs = Date.parse(state.simulatedTime);
      const nextSimMs = Number.isFinite(currentSimMs) ? currentSimMs + 60 * 1000 : Date.now();
      txMs = Math.max(nextSimMs, lastTxMs + 1);
    }

    lastTxMs = txMs;
    const txTimestamp = new Date(txMs).toISOString();
    const txId = nextUniqueId();
    const tx = {
      id: txId,
      txId,
      from,
      to,
      amount,
      channel: paymentChannel,
      timestamp: txTimestamp,
      status: 'settled',
      note: note || `Simulated ${paymentChannel} transfer`
    };

    const nextAccounts = state.accounts.map((acc) => {
      const id = acc.accountId ?? acc.id;
      if (id === from) {
        return {
          ...acc,
          balance: Number((acc.balance - amount).toFixed(2)),
          lastActiveDate: txTimestamp.slice(0, 10)
        };
      }
      if (id === to) {
        return {
          ...acc,
          balance: Number((acc.balance + amount).toFixed(2)),
          lastActiveDate: txTimestamp.slice(0, 10)
        };
      }
      return acc;
    });

    const nextTransactions = [...state.transactions, tx];
    const nextNotices = recomputeBackendNotices({
      accounts: nextAccounts,
      transactions: nextTransactions,
      frozenAccounts: state.frozenAccounts,
      simulatedHolds: state.simulatedHolds,
      simulatedTime: txTimestamp,
      previousNotices: state.notices
    });

    const result = { ok: true, tx: clone(tx), reason: null };
    state = {
      ...state,
      accounts: nextAccounts,
      transactions: nextTransactions,
      simulatedTime: txTimestamp,
      notices: nextNotices,
      lastTransferResult: result
    };

    persistAndNotify();
    queueAuditEvent({
      actor: `CUST-${from}`,
      action: 'TRANSFER_SUBMITTED',
      targetId: tx.txId,
      details: { from, to, amount, channel: paymentChannel }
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
    const freshRows = validRows
      .filter((r) => !existingIds.has(r.txId ?? r.id))
      .map((r) => {
        const id = r.txId ?? r.id;
        return { ...r, id, txId: id, status: 'settled' };
      });
    if (freshRows.length === 0) return 0;

    const nextTransactions = [...state.transactions, ...freshRows];
    syncRuntimeCounters(nextTransactions, customClockFn);
    const nextNotices = recomputeBackendNotices({
      accounts: state.accounts,
      transactions: nextTransactions,
      frozenAccounts: state.frozenAccounts,
      simulatedHolds: state.simulatedHolds,
      simulatedTime: state.simulatedTime,
      previousNotices: state.notices
    });

    state = {
      ...state,
      transactions: nextTransactions,
      notices: nextNotices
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

  /**
   * Explicit P2 engine freeze action (distinct from dashboard SIMULATED_HOLD).
   */
  function applyEngineFreeze(accountId, freezeMs = Date.parse(state.simulatedTime), actor = 'P2-FREEZE-ENGINE') {
    const ms = typeof freezeMs === 'number' && Number.isFinite(freezeMs) ? freezeMs : Date.now();
    const nextFrozen = { ...(state.frozenAccounts || {}), [accountId]: ms };
    const nextAccounts = state.accounts.map((acc) =>
      (acc.accountId ?? acc.id) === accountId
        ? { ...acc, status: 'frozen', simulatedHold: false, holdKind: 'P2_ENGINE_FREEZE' }
        : acc
    );
    const nextNotices = recomputeBackendNotices({
      accounts: nextAccounts,
      transactions: state.transactions,
      frozenAccounts: nextFrozen,
      simulatedHolds: state.simulatedHolds,
      simulatedTime: state.simulatedTime,
      previousNotices: state.notices
    });
    state = {
      ...state,
      accounts: nextAccounts,
      frozenAccounts: nextFrozen,
      notices: nextNotices
    };
    persistAndNotify();
    queueAuditEvent({
      actor,
      action: 'P2_FREEZE_APPLIED',
      targetId: accountId,
      details: { freezeMs: ms }
    });
    return getState();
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
      const bankLabel = actingBank || n.toBank || n.bankName || n.branch || 'Target Bank';
      const responseEntry = {
        action: nextStatus,
        actingBank: bankLabel,
        actor,
        note: note || `${nextStatus} recorded by ${bankLabel}`,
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

    const nextSimHolds = { ...(state.simulatedHolds || {}) };
    let nextAccounts = state.accounts;
    let finalNotices = nextNotices;

    if (nextStatus === 'SIMULATED_HOLD') {
      const targetAccId = updatedNotice.accountId ?? updatedNotice.toAccount;
      if (targetAccId) {
        const holdMs = Date.parse(timestamp) || Date.now();
        nextSimHolds[targetAccId] = holdMs;
        // Record simulated dashboard hold WITHOUT setting P2 'frozen' status or frozenAccounts
        nextAccounts = state.accounts.map((acc) =>
          (acc.accountId ?? acc.id) === targetAccId
            ? { ...acc, status: 'SIMULATED_HOLD', simulatedHold: true, holdKind: 'SIMULATED_DASHBOARD_HOLD' }
            : acc
        );
        finalNotices = recomputeBackendNotices({
          accounts: nextAccounts,
          transactions: state.transactions,
          frozenAccounts: state.frozenAccounts,
          simulatedHolds: nextSimHolds,
          simulatedTime: timestamp,
          previousNotices: nextNotices
        });
        updatedNotice = finalNotices.find((n) => n.noticeId === noticeId) || updatedNotice;
      }
    }

    if (followUpNotice) {
      const normalized = normalizeNotice({
        ...followUpNotice,
        noticeId: followUpNotice.noticeId || computeNextNoticeId(finalNotices),
        parentNoticeId: noticeId,
        createdAt: timestamp
      });
      finalNotices = [...finalNotices, normalized];
    }

    state = {
      ...state,
      notices: finalNotices,
      accounts: nextAccounts,
      simulatedHolds: nextSimHolds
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
      details: {
        caseId: updatedNotice.caseId,
        accountId: updatedNotice.accountId ?? updatedNotice.toAccount,
        actingBank: actingBank || updatedNotice.toBank || updatedNotice.branch,
        holdKind: nextStatus === 'SIMULATED_HOLD' ? 'SIMULATED_DASHBOARD_HOLD' : null,
        note
      }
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

  function report1930Account({
    accountId,
    reported = true,
    actor = 'INVESTIGATOR',
    details = null
  }) {
    if (!accountId) {
      return Promise.resolve(null);
    }
    return queueAuditEvent({
      actor,
      action: reported ? 'NCRP_1930_REPORTED' : 'NCRP_1930_CLEARED',
      targetId: accountId,
      details: details || { advisoryOnly: true, reported }
    });
  }

  function reset(initialOverride) {
    generation += 1;
    state = buildInitialState(initialOverride === undefined ? null : initialOverride);
    persistAndNotify();
    return getState();
  }

  function resetDemo() {
    return reset(null);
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
    applyEngineFreeze,
    respondToNotice,
    addIncomingNotice,
    updateThresholdConfig,
    updateCaseStatus,
    recordAuditEvent,
    report1930Account,
    reset,
    resetDemo,
    flushAuditQueue: () => auditQueue,
    close
  };
}

export const bankStore = createBankStore();

/**
 * Phase 3 — PayDemo Simulated UPI Inbound Integration Adapter (Pure ESM)
 *
 * Bridges Friend 2's standalone PayDemo Express/SSE backend into FundTrace
 * using strictly read-only GET / EventSource ingestion:
 * - Zero outbound mutating calls (never calls POST /api/fraud/alert or block APIs).
 * - Strict integer-paise to INR conversion (amountINR = amountPaise / 100).
 * - Strict 'PD-<upi>' account namespacing & 'PD-<txnId>' tx ID namespacing.
 * - Unknown income preserved as declaredMonthlyIncome: null (never fabricated 100000).
 * - Dedicated versioned persistence ('fundtrace_paydemo_feed_v1') with fail-closed
 *   corruption protection (never destroys raw storage or baseline data).
 */

import { CONFIG as ENGINE_CONFIG, computeHold, ledgerFor } from '../detect.js';
import { buildTimeGraph } from '../timegraph.js';
import { toBackendAccounts, toBackendTransactions } from './attributionAdapter.js';
import { runDetectionIntegration } from './detectionAdapter.js';

export const PAYDEMO_STORAGE_KEY = 'fundtrace_paydemo_feed_v1';
export const PAYDEMO_SCHEMA_VERSION = 1;
export const DEFAULT_PAYDEMO_BACKEND_URL = 'http://localhost:4000';
export const PAYDEMO_SOURCE_TAG = 'PAYDEMO';
export const SOURCE_FILTER_MODES = Object.freeze(['all', 'baseline', 'paydemo']);

const UPI_RE = /^[a-z0-9][a-z0-9._-]*@[a-z0-9][a-z0-9.-]*$/i;
const VALID_PAYDEMO_STATUSES = new Set(['SUCCESS', 'FAILED', 'PENDING']);
const SAFE_ID_RE = /^[A-Za-z0-9._:-]+$/;
const BACKFILL_OVERLAP_MS = 30000;
const MAX_TELEMETRY_RECORDS = 500;

function roundMoney(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deepClone(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepClone(item));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = deepClone(v);
  }
  return out;
}

function cleanText(value, maxLen = 200) {
  if (typeof value !== 'string') return '';
  // Strip control characters and angle brackets to ensure safe plain text storage/rendering
  return value
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .trim()
    .slice(0, maxLen);
}

function idCmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareChronological(a, b) {
  const ta = Date.parse(a?.timestamp || '');
  const tb = Date.parse(b?.timestamp || '');
  const safeA = Number.isFinite(ta) ? ta : 0;
  const safeB = Number.isFinite(tb) ? tb : 0;
  if (safeA !== safeB) return safeA - safeB;
  return idCmp(String(a?.txnId ?? a?.id ?? ''), String(b?.txnId ?? b?.id ?? ''));
}

/**
 * Validates a user-configured PayDemo backend base URL.
 * Allows http/https URLs without credentials, query strings, fragments, or control characters.
 *
 * @param {string} rawUrl
 * @returns {{ valid: boolean, url: string | null, error: string | null }}
 */
export function validatePayDemoBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return { valid: false, url: null, error: 'Backend URL must be a string.' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\s<>]/.test(trimmed)) {
    return { valid: false, url: null, error: 'Enter a valid http(s) PayDemo backend URL without spaces.' };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, url: null, error: 'Invalid backend URL format.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, url: null, error: 'Backend URL must use http:// or https://.' };
  }
  if (!parsed.hostname) {
    return { valid: false, url: null, error: 'Backend URL must include a hostname or LAN IP.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, url: null, error: 'Embedded credentials are not permitted in backend URL.' };
  }
  if (parsed.search || parsed.hash) {
    return { valid: false, url: null, error: 'Backend base URL must not include query strings or hashes.' };
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return {
    valid: true,
    url: `${parsed.origin}${normalizedPath}`,
    error: null
  };
}

/**
 * Namespaces a PayDemo UPI handle into a collision-free FundTrace external account ID.
 */
export function toPayDemoAccountId(upi) {
  if (typeof upi !== 'string') return null;
  const clean = upi.trim().toLowerCase();
  if (!UPI_RE.test(clean)) return null;
  return `PD-${clean}`;
}

/**
 * Namespaces a PayDemo transaction ID into a collision-free FundTrace transaction ID.
 */
export function toPayDemoTxId(txnId) {
  if (typeof txnId !== 'string') return null;
  const clean = txnId.trim();
  if (!clean || !SAFE_ID_RE.test(clean)) return null;
  return `PD-${clean}`;
}

function validDateOnly(rawIso) {
  if (typeof rawIso === 'string') {
    const ms = Date.parse(rawIso);
    if (Number.isFinite(ms)) {
      return new Date(ms).toISOString().slice(0, 10);
    }
  }
  return '2026-01-01';
}

/**
 * Maps a PayDemo /api/users record into FundTrace's account schema.
 * Strictly preserves declaredMonthlyIncome as null (unknown) rather than fabricating 100000.
 */
export function mapPayDemoUserToAccount(rawUser) {
  if (!isPlainObject(rawUser)) {
    return null;
  }
  const cleanUpi = typeof rawUser.upi === 'string' ? rawUser.upi.trim().toLowerCase() : '';
  const accountId = toPayDemoAccountId(cleanUpi);
  if (!accountId) {
    return null;
  }

  const displayName = cleanText(rawUser.name, 80) || cleanUpi;
  const bankName = cleanText(rawUser.bank, 80) || 'PayDemo Bank';
  const rawBalance = rawUser.balance;
  const hasRealBalance = typeof rawBalance === 'number' && Number.isFinite(rawBalance);
  const safeBalance = hasRealBalance ? roundMoney(rawBalance) : 0;

  return {
    id: accountId,
    accountId,
    externalSource: PAYDEMO_SOURCE_TAG,
    source: 'paydemo',
    isSimulatedExternal: true,
    externalUpi: cleanUpi,
    externalUserId: cleanText(rawUser.id, 40) || null,
    externalAccountNo: cleanText(rawUser.accountNo, 40) || null,
    name: `${displayName} (${cleanUpi})`,
    holderName: `${displayName} (${cleanUpi})`,
    bank: bankName,
    bankName,
    branch: `${bankName} • PayDemo UPI`,
    declaredMonthlyIncome: null,
    lastActiveDate: validDateOnly(rawUser.createdAt),
    balance: safeBalance,
    balanceAvailable: hasRealBalance,
    balanceHistoryAvailable: Boolean(rawUser.balanceHistoryAvailable ?? hasRealBalance),
    status: rawUser.blocked ? 'frozen' : 'active',
    isMule: Boolean(rawUser.isMule),
    accountType: 'UPI_EXTERNAL',
    kycTier: 'UNKNOWN',
    simulatedHold: false
  };
}

/**
 * Validates and normalizes a raw PayDemo publicTxn payload.
 * Enforces positive integer-paise conversion (amountINR = amountPaise / 100)
 * and routes SUCCESS vs FAILED/PENDING eligibility cleanly.
 */
export function normalizePayDemoTransaction(rawTxn) {
  if (!isPlainObject(rawTxn)) {
    return { ok: false, error: 'PayDemo transaction must be a plain object.' };
  }

  const cleanTxnId = typeof rawTxn.txnId === 'string' ? rawTxn.txnId.trim() : '';
  const namespacedId = toPayDemoTxId(cleanTxnId);
  if (!namespacedId) {
    return { ok: false, error: 'Missing or invalid PayDemo txnId.' };
  }

  const fromUpi = typeof rawTxn.fromUpi === 'string' ? rawTxn.fromUpi.trim().toLowerCase() : '';
  const toUpi = typeof rawTxn.toUpi === 'string' ? rawTxn.toUpi.trim().toLowerCase() : '';
  const fromId = toPayDemoAccountId(fromUpi);
  const toId = toPayDemoAccountId(toUpi);
  if (!fromId || !toId) {
    return { ok: false, error: 'Transaction has invalid sender or receiver UPI ID.' };
  }
  if (fromUpi === toUpi) {
    return { ok: false, error: 'Self-transfer PayDemo payload rejected.' };
  }

  const statusUpper = typeof rawTxn.status === 'string' ? rawTxn.status.trim().toUpperCase() : '';
  if (!VALID_PAYDEMO_STATUSES.has(statusUpper)) {
    return { ok: false, error: `Unsupported PayDemo transaction status: ${String(rawTxn.status)}` };
  }

  if (
    typeof rawTxn.amountPaise !== 'number' ||
    !Number.isSafeInteger(rawTxn.amountPaise) ||
    rawTxn.amountPaise <= 0
  ) {
    return { ok: false, error: 'amountPaise must be a positive safe integer.' };
  }

  // Exact integer division by 100 with no floating-point intermediate paise math
  const amountINR = rawTxn.amountPaise / 100;

  if (rawTxn.amount !== undefined && rawTxn.amount !== null) {
    if (
      typeof rawTxn.amount !== 'number' ||
      !Number.isFinite(rawTxn.amount) ||
      Math.round(rawTxn.amount * 100) !== rawTxn.amountPaise
    ) {
      return { ok: false, error: 'Transaction amount does not match amountPaise.' };
    }
  }

  if (typeof rawTxn.timestamp !== 'string' || !Number.isFinite(Date.parse(rawTxn.timestamp))) {
    return { ok: false, error: 'Transaction timestamp must be a valid parseable ISO timestamp.' };
  }
  const timestampIso = new Date(Date.parse(rawTxn.timestamp)).toISOString();

  const balanceAfterSender =
    typeof rawTxn.balanceAfterSender === 'number' && Number.isFinite(rawTxn.balanceAfterSender)
      ? roundMoney(rawTxn.balanceAfterSender)
      : null;
  const balanceAfterReceiver =
    typeof rawTxn.balanceAfterReceiver === 'number' && Number.isFinite(rawTxn.balanceAfterReceiver)
      ? roundMoney(rawTxn.balanceAfterReceiver)
      : null;

  const isSuccess = statusUpper === 'SUCCESS';
  const mappedStatus = isSuccess ? 'settled' : statusUpper === 'FAILED' ? 'rejected' : 'pending';
  const cleanChannel = cleanText(rawTxn.channel || 'UPI', 24).toUpperCase() || 'UPI';
  const cleanNote = cleanText(rawTxn.note || '', 160);
  const utr = cleanText(rawTxn.utr || '', 40) || null;
  const externalKey = `paydemo:${cleanTxnId}`;

  const senderAccount = mapPayDemoUserToAccount({
    upi: fromUpi,
    name: rawTxn.fromName,
    bank: rawTxn.fromBank,
    accountNo: rawTxn.fromAccountNo,
    balance: isSuccess && balanceAfterSender !== null ? balanceAfterSender : undefined,
    createdAt: timestampIso
  });

  const receiverAccount = mapPayDemoUserToAccount({
    upi: toUpi,
    name: rawTxn.toName,
    bank: rawTxn.toBank,
    accountNo: rawTxn.toAccountNo,
    balance: isSuccess && balanceAfterReceiver !== null ? balanceAfterReceiver : undefined,
    createdAt: timestampIso
  });

  const baseRecord = {
    id: namespacedId,
    txId: namespacedId,
    from: fromId,
    to: toId,
    amount: amountINR,
    amountPaise: rawTxn.amountPaise,
    currency: 'INR',
    timestamp: timestampIso,
    status: mappedStatus,
    originalStatus: statusUpper,
    channel: cleanChannel,
    note: cleanNote || `PayDemo UPI (${cleanTxnId})`,
    externalSource: PAYDEMO_SOURCE_TAG,
    source: 'paydemo',
    isSimulated: true,
    externalTxnId: cleanTxnId,
    externalKey,
    utr,
    fromUpi,
    toUpi,
    fromName: cleanText(rawTxn.fromName, 80) || fromUpi,
    toName: cleanText(rawTxn.toName, 80) || toUpi,
    fromBank: cleanText(rawTxn.fromBank, 80) || null,
    toBank: cleanText(rawTxn.toBank, 80) || null,
    deviceId: cleanText(rawTxn.deviceId, 60) || null,
    ipAddress: cleanText(rawTxn.ipAddress, 60) || null,
    paydemoFeedSource: cleanText(rawTxn.source || 'app', 30) || 'app',
    balanceAfterSender,
    balanceAfterReceiver
  };

  return {
    ok: true,
    error: null,
    eligibility: isSuccess ? 'SETTLED' : 'TELEMETRY',
    externalTxnId: cleanTxnId,
    externalKey,
    tx: baseRecord,
    participantAccounts: [senderAccount, receiverAccount].filter(Boolean)
  };
}

function resolveStorage(explicitStorage) {
  if (explicitStorage !== undefined) {
    return explicitStorage;
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Dedicated versioned store for imported PayDemo accounts, settled transactions,
 * and non-settled telemetry. Isolated from baseline bankStore ('f4_fund_trail_bank_store_v2').
 */
export function createPayDemoStore({
  storage,
  storageKey = PAYDEMO_STORAGE_KEY
} = {}) {
  let backendUrl = DEFAULT_PAYDEMO_BACKEND_URL;
  let accountsById = new Map();
  let settledTransactions = [];
  let telemetryEvents = [];
  let seenSettledIds = new Set();
  let seenTelemetryIds = new Set();
  let lastSyncAt = null;
  let lastSeenIso = null;
  let lastServerTxCount = null;
  let lastError = null;
  let recoveryRequired = false;

  function inspectStoredPayload(rawText) {
    if (rawText === null || rawText === undefined || rawText === '') {
      return { status: 'EMPTY', data: null, error: null };
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (err) {
      return {
        status: 'CORRUPT_JSON',
        data: null,
        error: {
          code: 'CORRUPT_STORAGE_JSON',
          message: err?.message || 'Stored PayDemo integration payload is not valid JSON.'
        }
      };
    }

    if (
      !isPlainObject(parsed) ||
      parsed.schemaVersion !== PAYDEMO_SCHEMA_VERSION ||
      !Array.isArray(parsed.accounts) ||
      !Array.isArray(parsed.settledTransactions) ||
      !Array.isArray(parsed.telemetryEvents)
    ) {
      return {
        status: 'INVALID_SCHEMA',
        data: null,
        error: {
          code: 'INVALID_STORAGE_SCHEMA',
          message: 'Stored PayDemo integration payload has unsupported or malformed schema.'
        }
      };
    }

    const validAccounts = [];
    for (const acc of parsed.accounts) {
      if (isPlainObject(acc) && typeof acc.id === 'string' && acc.id.startsWith('PD-')) {
        validAccounts.push(deepClone(acc));
      } else {
        return {
          status: 'PARTIAL_CORRUPT',
          data: parsed,
          error: {
            code: 'PARTIAL_CORRUPT_RECORDS_SKIPPED',
            message: 'Stored PayDemo accounts contain malformed entries; raw storage preserved.'
          }
        };
      }
    }

    const validSettled = [];
    for (const tx of parsed.settledTransactions) {
      if (
        isPlainObject(tx) &&
        typeof tx.id === 'string' &&
        tx.id.startsWith('PD-') &&
        typeof tx.externalTxnId === 'string' &&
        typeof tx.amountPaise === 'number' &&
        Number.isSafeInteger(tx.amountPaise) &&
        tx.amountPaise > 0 &&
        tx.status === 'settled'
      ) {
        validSettled.push(deepClone(tx));
      } else {
        return {
          status: 'PARTIAL_CORRUPT',
          data: parsed,
          error: {
            code: 'PARTIAL_CORRUPT_RECORDS_SKIPPED',
            message: 'Stored PayDemo settled transactions contain malformed entries; raw storage preserved.'
          }
        };
      }
    }

    const validTelemetry = [];
    for (const tel of parsed.telemetryEvents) {
      if (isPlainObject(tel) && typeof tel.externalTxnId === 'string') {
        validTelemetry.push(deepClone(tel));
      } else {
        return {
          status: 'PARTIAL_CORRUPT',
          data: parsed,
          error: {
            code: 'PARTIAL_CORRUPT_RECORDS_SKIPPED',
            message: 'Stored PayDemo telemetry records contain malformed entries; raw storage preserved.'
          }
        };
      }
    }

    return {
      status: 'VALID',
      data: {
        ...parsed,
        accounts: validAccounts,
        settledTransactions: validSettled,
        telemetryEvents: validTelemetry
      },
      error: null
    };
  }

  function hydrateFromParsed(data) {
    const urlCheck = validatePayDemoBaseUrl(data.backendUrl || DEFAULT_PAYDEMO_BACKEND_URL);
    backendUrl = urlCheck.valid ? urlCheck.url : DEFAULT_PAYDEMO_BACKEND_URL;

    accountsById = new Map();
    for (const acc of data.accounts) {
      accountsById.set(acc.id, {
        ...deepClone(acc),
        declaredMonthlyIncome: null
      });
    }

    settledTransactions = [...data.settledTransactions].sort(compareChronological);
    telemetryEvents = [...data.telemetryEvents].sort(compareChronological).slice(-MAX_TELEMETRY_RECORDS);

    seenSettledIds = new Set(settledTransactions.map((t) => t.externalTxnId));
    seenTelemetryIds = new Set(telemetryEvents.map((t) => t.externalTxnId));
    lastSyncAt = typeof data.lastSyncAt === 'string' ? data.lastSyncAt : null;
    lastSeenIso = typeof data.lastSeenIso === 'string' ? data.lastSeenIso : null;
    lastServerTxCount = typeof data.lastServerTxCount === 'number' ? data.lastServerTxCount : null;
  }

  function loadFromStorage() {
    const targetStorage = resolveStorage(storage);
    if (!targetStorage || typeof targetStorage.getItem !== 'function') {
      if (targetStorage && typeof targetStorage.setItem === 'function') {
        recoveryRequired = true;
        lastError = {
          code: 'STORAGE_READ_UNAVAILABLE',
          message: 'PayDemo storage adapter exposes setItem without getItem; persistent writes blocked.'
        };
      } else {
        recoveryRequired = false;
        lastError = null;
      }
      return;
    }

    let raw = null;
    try {
      raw = targetStorage.getItem(storageKey);
    } catch (err) {
      recoveryRequired = true;
      lastError = {
        code: 'STORAGE_READ_ERROR',
        message: err?.message || 'Unable to read persisted PayDemo feed.'
      };
      return;
    }

    const inspected = inspectStoredPayload(raw);
    if (inspected.status === 'EMPTY') {
      recoveryRequired = false;
      lastError = null;
      return;
    }

    if (inspected.status === 'VALID') {
      recoveryRequired = false;
      lastError = null;
      hydrateFromParsed(inspected.data);
      return;
    }

    recoveryRequired = true;
    lastError = inspected.error;
  }

  function verifyWritable() {
    if (recoveryRequired) {
      return { ok: false, code: 'STORAGE_RECOVERY_REQUIRED', error: lastError };
    }
    const targetStorage = resolveStorage(storage);
    if (!targetStorage) {
      return { ok: true, code: 'OK', error: null };
    }
    if (typeof targetStorage.getItem !== 'function') {
      if (typeof targetStorage.setItem === 'function') {
        recoveryRequired = true;
        lastError = {
          code: 'STORAGE_READ_UNAVAILABLE',
          message: 'Cannot safely persist without getItem() to inspect existing PayDemo storage.'
        };
        return { ok: false, code: 'STORAGE_RECOVERY_REQUIRED', error: lastError };
      }
      return { ok: true, code: 'OK', error: null };
    }

    let raw = null;
    try {
      raw = targetStorage.getItem(storageKey);
    } catch (err) {
      recoveryRequired = true;
      lastError = {
        code: 'STORAGE_READ_ERROR',
        message: err?.message || 'Failed reading PayDemo storage before write.'
      };
      return { ok: false, code: 'STORAGE_RECOVERY_REQUIRED', error: lastError };
    }

    const inspected = inspectStoredPayload(raw);
    if (inspected.status !== 'EMPTY' && inspected.status !== 'VALID') {
      recoveryRequired = true;
      lastError = inspected.error;
      return { ok: false, code: 'STORAGE_RECOVERY_REQUIRED', error: inspected.error };
    }
    return { ok: true, code: 'OK', error: null };
  }

  function persistState(snapshotObj) {
    const targetStorage = resolveStorage(storage);
    if (!targetStorage || typeof targetStorage.setItem !== 'function') {
      return { persisted: false, code: 'STORAGE_UNAVAILABLE', error: null };
    }

    const payload = {
      schemaVersion: PAYDEMO_SCHEMA_VERSION,
      namespace: 'fundtrace_paydemo_feed',
      backendUrl: snapshotObj.backendUrl,
      lastSyncAt: snapshotObj.lastSyncAt,
      lastSeenIso: snapshotObj.lastSeenIso,
      lastServerTxCount: snapshotObj.lastServerTxCount,
      accounts: snapshotObj.accounts,
      settledTransactions: snapshotObj.settledTransactions,
      telemetryEvents: snapshotObj.telemetryEvents
    };

    try {
      targetStorage.setItem(storageKey, JSON.stringify(payload));
      return { persisted: true, code: 'OK', error: null };
    } catch (err) {
      const msg = err?.message || 'Unable to persist PayDemo feed state.';
      return { persisted: false, code: 'STORAGE_WRITE_ERROR', error: msg };
    }
  }

  loadFromStorage();

  function upsertAccount(candidate, { updateBalance = false } = {}) {
    if (!candidate || !candidate.id) return;
    const prev = accountsById.get(candidate.id);
    if (!prev) {
      accountsById.set(candidate.id, {
        ...deepClone(candidate),
        declaredMonthlyIncome: null
      });
      return;
    }
    accountsById.set(candidate.id, {
      ...prev,
      name: candidate.name || prev.name,
      holderName: candidate.holderName || prev.holderName,
      bank: candidate.bank || prev.bank,
      bankName: candidate.bankName || prev.bankName,
      branch: candidate.branch || prev.branch,
      externalAccountNo: candidate.externalAccountNo || prev.externalAccountNo,
      externalUserId: candidate.externalUserId || prev.externalUserId,
      status: candidate.status || prev.status,
      isMule: Boolean(prev.isMule || candidate.isMule),
      declaredMonthlyIncome: null,
      balance: updateBalance ? candidate.balance : prev.balance,
      balanceAvailable: Boolean(
        prev.balanceAvailable || (updateBalance && candidate.balanceAvailable)
      ),
      balanceHistoryAvailable: Boolean(
        prev.balanceHistoryAvailable || (updateBalance && candidate.balanceHistoryAvailable)
      )
    });
  }

  function setBackendUrl(nextUrl) {
    const check = validatePayDemoBaseUrl(nextUrl);
    if (!check.valid) {
      return { ok: false, error: check.error };
    }
    const integrity = verifyWritable();
    if (!integrity.ok) {
      return { ok: false, error: integrity.error?.message || 'Storage recovery required.' };
    }
    backendUrl = check.url;
    persistState(getRawSnapshot());
    return { ok: true, backendUrl };
  }

  function getRawSnapshot() {
    return {
      backendUrl,
      accounts: Array.from(accountsById.values()).map((a) => deepClone(a)),
      settledTransactions: settledTransactions.map((t) => deepClone(t)),
      telemetryEvents: telemetryEvents.map((t) => deepClone(t)),
      lastSyncAt,
      lastSeenIso,
      lastServerTxCount
    };
  }

  /**
   * Validates, deduplicates, and commits a batch of PayDemo users and/or transactions.
   * Never mutates inputs; leaves failed writes rolled back cleanly.
   */
  function ingestBatch({
    users = [],
    transactions = [],
    syncTimestamp = null,
    serverTxCount = undefined,
    sourceUrl = undefined
  } = {}) {
    const integrity = verifyWritable();
    if (!integrity.ok) {
      const msg =
        integrity.error?.message ||
        'Storage recovery required before saving PayDemo integration state.';
      return {
        ok: false,
        persisted: false,
        code: integrity.code,
        error: msg,
        addedSettled: 0,
        addedTelemetry: 0,
        duplicatesSkipped: 0,
        rejectedCount: 0,
        rejectedReasons: []
      };
    }

    const prevAccounts = new Map(
      Array.from(accountsById.entries()).map(([k, v]) => [k, deepClone(v)])
    );
    const prevSettled = settledTransactions.map((t) => deepClone(t));
    const prevTelemetry = telemetryEvents.map((t) => deepClone(t));
    const prevSeenSettled = new Set(seenSettledIds);
    const prevSeenTelemetry = new Set(seenTelemetryIds);
    const prevSyncAt = lastSyncAt;
    const prevSeenIso = lastSeenIso;
    const prevServerCount = lastServerTxCount;
    const prevBackendUrl = backendUrl;

    if (sourceUrl !== undefined) {
      const urlCheck = validatePayDemoBaseUrl(sourceUrl);
      if (urlCheck.valid) {
        backendUrl = urlCheck.url;
      }
    }

    if (Array.isArray(users)) {
      for (const u of users) {
        const mapped = mapPayDemoUserToAccount(u);
        if (mapped) {
          upsertAccount(mapped, { updateBalance: false });
        }
      }
    }

    const orderedTxs = Array.isArray(transactions)
      ? [...transactions].sort(compareChronological)
      : [];

    let addedSettled = 0;
    let addedTelemetry = 0;
    let duplicatesSkipped = 0;
    const rejectedReasons = [];

    for (const rawTx of orderedTxs) {
      const res = normalizePayDemoTransaction(rawTx);
      if (!res.ok) {
        rejectedReasons.push(res.error);
        continue;
      }

      const extId = res.externalTxnId;
      if (res.eligibility === 'SETTLED') {
        if (seenSettledIds.has(extId)) {
          duplicatesSkipped += 1;
          continue;
        }
        seenSettledIds.add(extId);
        settledTransactions.push(res.tx);
        addedSettled += 1;

        for (const participant of res.participantAccounts) {
          const hasAuthoritativeBal =
            (participant.id === res.tx.from && res.tx.balanceAfterSender !== null) ||
            (participant.id === res.tx.to && res.tx.balanceAfterReceiver !== null);
          upsertAccount(participant, { updateBalance: hasAuthoritativeBal });
        }
      } else {
        if (seenTelemetryIds.has(extId)) {
          duplicatesSkipped += 1;
          continue;
        }
        seenTelemetryIds.add(extId);
        telemetryEvents.push(res.tx);
        addedTelemetry += 1;

        for (const participant of res.participantAccounts) {
          if (!accountsById.has(participant.id)) {
            upsertAccount(participant, { updateBalance: false });
          }
        }
      }

      if (!lastSeenIso || Date.parse(res.tx.timestamp) > Date.parse(lastSeenIso)) {
        lastSeenIso = res.tx.timestamp;
      }
    }

    if (addedSettled > 0) {
      settledTransactions.sort(compareChronological);
    }
    if (addedTelemetry > 0) {
      telemetryEvents = telemetryEvents
        .sort(compareChronological)
        .slice(-MAX_TELEMETRY_RECORDS);
      seenTelemetryIds = new Set(telemetryEvents.map((t) => t.externalTxnId));
    }

    if (typeof syncTimestamp === 'string' && Number.isFinite(Date.parse(syncTimestamp))) {
      lastSyncAt = new Date(Date.parse(syncTimestamp)).toISOString();
    } else if (syncTimestamp === null && !lastSyncAt) {
      lastSyncAt = null;
    }

    if (typeof serverTxCount === 'number' && Number.isFinite(serverTxCount) && serverTxCount >= 0) {
      lastServerTxCount = serverTxCount;
    }

    const persistResult = persistState(getRawSnapshot());
    if (persistResult.code === 'STORAGE_WRITE_ERROR') {
      accountsById = prevAccounts;
      settledTransactions = prevSettled;
      telemetryEvents = prevTelemetry;
      seenSettledIds = prevSeenSettled;
      seenTelemetryIds = prevSeenTelemetry;
      lastSyncAt = prevSyncAt;
      lastSeenIso = prevSeenIso;
      lastServerTxCount = prevServerCount;
      backendUrl = prevBackendUrl;
      lastError = { code: 'STORAGE_WRITE_ERROR', message: persistResult.error };

      return {
        ok: false,
        persisted: false,
        code: 'STORAGE_WRITE_ERROR',
        error: persistResult.error,
        addedSettled: 0,
        addedTelemetry: 0,
        duplicatesSkipped: 0,
        rejectedCount: rejectedReasons.length,
        rejectedReasons
      };
    }

    lastError = null;
    return {
      ok: true,
      persisted: persistResult.persisted,
      code: persistResult.code,
      error: null,
      addedSettled,
      addedTelemetry,
      duplicatesSkipped,
      rejectedCount: rejectedReasons.length,
      rejectedReasons
    };
  }

  function updateSyncMetadata({ syncTimestamp, serverTxCount } = {}) {
    const integrity = verifyWritable();
    if (!integrity.ok) {
      return false;
    }
    if (typeof syncTimestamp === 'string' && Number.isFinite(Date.parse(syncTimestamp))) {
      lastSyncAt = new Date(Date.parse(syncTimestamp)).toISOString();
    }
    if (typeof serverTxCount === 'number' && Number.isFinite(serverTxCount) && serverTxCount >= 0) {
      lastServerTxCount = serverTxCount;
    }
    persistState(getRawSnapshot());
    return true;
  }

  function getState() {
    const raw = getRawSnapshot();
    const failedCount = raw.telemetryEvents.filter((t) => t.originalStatus === 'FAILED').length;
    const pendingCount = raw.telemetryEvents.filter((t) => t.originalStatus === 'PENDING').length;

    return {
      ...raw,
      settledCount: raw.settledTransactions.length,
      telemetryCount: raw.telemetryEvents.length,
      failedTelemetryCount: failedCount,
      pendingTelemetryCount: pendingCount,
      recoveryRequired,
      lastError: lastError ? deepClone(lastError) : null
    };
  }

  return {
    getState,
    setBackendUrl,
    ingestBatch,
    updateSyncMetadata
  };
}

/**
 * Orchestrates explicit opt-in connection to the PayDemo backend:
 * GET /api/health, GET /api/users, GET /api/transactions/export?format=json,
 * GET /api/transactions?since=... backfill, and SSE GET /api/stream.
 *
 * Disabled by default; never automatically freezes accounts or calls POST /api/fraud/alert.
 */
export function createPayDemoConnector({
  store = createPayDemoStore(),
  fetchImpl = typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null,
  EventSourceImpl = typeof EventSource !== 'undefined' ? EventSource : null,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
  clock = () => Date.now(),
  maxReconnectAttempts = 5,
  baseBackoffMs = 1000,
  backfillIntervalMs = 15000
} = {}) {
  const subscribers = new Set();
  let connectionStatus = 'DISCONNECTED'; // DISCONNECTED | CONNECTING | CONNECTED | RECONNECTING | ERROR
  let enabled = false;
  let activeUrl = store.getState().backendUrl || DEFAULT_PAYDEMO_BACKEND_URL;
  let errorMessage = null;
  let warningMessage = null;
  let malformedEventsCount = 0;
  let reconnectAttempts = 0;
  let sessionEpoch = 0;
  let eventSource = null;
  let reconnectTimer = null;
  let sweepTimer = null;
  let abortController = null;
  let pendingReconnectBackfill = false;

  function getSnapshot() {
    const st = store.getState();
    return {
      enabled,
      connectionStatus,
      backendUrl: activeUrl,
      errorMessage,
      warningMessage,
      malformedEventsCount,
      reconnectAttempts,
      accounts: st.accounts,
      settledTransactions: st.settledTransactions,
      telemetryEvents: st.telemetryEvents,
      settledCount: st.settledCount,
      telemetryCount: st.telemetryCount,
      failedTelemetryCount: st.failedTelemetryCount,
      pendingTelemetryCount: st.pendingTelemetryCount,
      lastSyncAt: st.lastSyncAt,
      lastSeenIso: st.lastSeenIso,
      lastServerTxCount: st.lastServerTxCount,
      recoveryRequired: st.recoveryRequired,
      storageError: st.lastError
    };
  }

  function emit() {
    const snap = getSnapshot();
    for (const fn of subscribers) {
      try {
        fn(snap);
      } catch {
        // Isolate subscriber failures
      }
    }
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  }

  function clearTimersAndSocket() {
    if (reconnectTimer) {
      clearTimeoutImpl(reconnectTimer);
      reconnectTimer = null;
    }
    if (sweepTimer) {
      clearIntervalImpl(sweepTimer);
      sweepTimer = null;
    }
    if (abortController) {
      try {
        abortController.abort();
      } catch {
        // Ignore abort cleanup errors
      }
      abortController = null;
    }
    if (eventSource) {
      try {
        eventSource.close();
      } catch {
        // Ignore close errors
      }
      eventSource = null;
    }
  }

  async function fetchJson(url, epoch) {
    if (typeof fetchImpl !== 'function') {
      throw new Error('Fetch API is unavailable in this environment.');
    }
    const signal = abortController?.signal;
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      ...(signal ? { signal } : {})
    });
    if (epoch !== sessionEpoch || !enabled) {
      throw new Error('SESSION_ABORTED');
    }
    if (!response || !response.ok) {
      throw new Error(`HTTP ${response?.status ?? 'ERR'} from PayDemo backend.`);
    }
    const data = await response.json();
    if (!isPlainObject(data)) {
      throw new Error('Unexpected non-object JSON payload from PayDemo backend.');
    }
    return data;
  }

  async function runSinceBackfill(epoch = sessionEpoch) {
    if (!enabled || epoch !== sessionEpoch) return null;
    const st = store.getState();
    const anchorMs = st.lastSeenIso ? Date.parse(st.lastSeenIso) : NaN;
    const sinceIso = Number.isFinite(anchorMs)
      ? new Date(Math.max(0, anchorMs - BACKFILL_OVERLAP_MS)).toISOString()
      : new Date(0).toISOString();

    const data = await fetchJson(
      `${activeUrl}/api/transactions?since=${encodeURIComponent(sinceIso)}&limit=1000`,
      epoch
    );
    if (!Array.isArray(data.transactions)) {
      throw new Error('Invalid /api/transactions backfill payload.');
    }

    const res = store.ingestBatch({
      transactions: data.transactions,
      syncTimestamp: new Date(clock()).toISOString(),
      sourceUrl: activeUrl
    });
    if (!res.ok) {
      errorMessage = res.error;
    } else if (res.rejectedCount > 0) {
      warningMessage = `Skipped ${res.rejectedCount} malformed transaction record(s) during backfill.`;
    }
    emit();
    return res;
  }

  async function runBootstrap(epoch) {
    const health = await fetchJson(`${activeUrl}/api/health`, epoch);
    if (health.ok !== true) {
      throw new Error('PayDemo /api/health reported ok !== true.');
    }

    const usersPayload = await fetchJson(`${activeUrl}/api/users`, epoch);
    const exportPayload = await fetchJson(`${activeUrl}/api/transactions/export?format=json`, epoch);

    if (!Array.isArray(usersPayload.users)) {
      throw new Error('Invalid /api/users payload from PayDemo.');
    }
    if (!Array.isArray(exportPayload.transactions)) {
      throw new Error('Invalid /api/transactions/export payload from PayDemo.');
    }

    const serverTxCount =
      typeof health.transactions === 'number' && Number.isFinite(health.transactions)
        ? health.transactions
        : exportPayload.transactions.length;

    const prevServerCount = store.getState().lastServerTxCount;
    if (
      typeof prevServerCount === 'number' &&
      serverTxCount < prevServerCount &&
      store.getState().settledCount > 0
    ) {
      warningMessage =
        'PayDemo server transaction count decreased since last sync (possible reset or 200ms persist gap); previously imported FundTrace records preserved.';
    }

    const ingestRes = store.ingestBatch({
      users: usersPayload.users,
      transactions: exportPayload.transactions,
      syncTimestamp: new Date(clock()).toISOString(),
      serverTxCount,
      sourceUrl: activeUrl
    });

    if (!ingestRes.ok) {
      throw new Error(ingestRes.error || 'Failed to store imported PayDemo records.');
    }
    if (ingestRes.rejectedCount > 0) {
      warningMessage = `Ignored ${ingestRes.rejectedCount} malformed transaction record(s) from PayDemo bootstrap.`;
    }
    return ingestRes;
  }

  function scheduleReconnect(epoch) {
    if (!enabled || epoch !== sessionEpoch) return;
    if (reconnectAttempts >= maxReconnectAttempts) {
      connectionStatus = 'ERROR';
      errorMessage =
        'PayDemo stream disconnected and max reconnect retries were reached; previously imported transactions remain preserved.';
      clearTimersAndSocket();
      emit();
      return;
    }

    reconnectAttempts += 1;
    pendingReconnectBackfill = true;
    connectionStatus = 'RECONNECTING';
    const delayMs = Math.min(15000, baseBackoffMs * 2 ** (reconnectAttempts - 1));
    emit();

    reconnectTimer = setTimeoutImpl(() => {
      reconnectTimer = null;
      if (!enabled || epoch !== sessionEpoch) return;
      openStream(epoch);
    }, delayMs);
  }

  function openStream(epoch) {
    if (!enabled || epoch !== sessionEpoch) return;
    if (typeof EventSourceImpl !== 'function') {
      connectionStatus = 'ERROR';
      errorMessage = 'EventSource is unavailable for live PayDemo SSE streaming.';
      emit();
      return;
    }

    if (eventSource) {
      try {
        eventSource.close();
      } catch {
        // Ignore prior socket close errors
      }
      eventSource = null;
    }

    const es = new EventSourceImpl(`${activeUrl}/api/stream`);
    eventSource = es;

    const onOpenOrHello = (evt) => {
      if (!enabled || epoch !== sessionEpoch) return;
      let shouldBackfill = pendingReconnectBackfill;
      pendingReconnectBackfill = false;
      reconnectAttempts = 0;
      connectionStatus = 'CONNECTED';
      errorMessage = null;

      if (evt?.data) {
        try {
          const hello = JSON.parse(evt.data);
          const prevCount = store.getState().lastServerTxCount;
          if (typeof hello?.transactions === 'number') {
            if (typeof prevCount === 'number' && hello.transactions !== prevCount) {
              shouldBackfill = true;
              if (hello.transactions < prevCount) {
                warningMessage =
                  'PayDemo persistence mismatch or server reset detected on reconnect; existing imported history preserved.';
              }
            }
            store.updateSyncMetadata({
              syncTimestamp: new Date(clock()).toISOString(),
              serverTxCount: hello.transactions
            });
          }
        } catch {
          malformedEventsCount += 1;
        }
      }

      emit();
      if (shouldBackfill) {
        runSinceBackfill(epoch).catch(() => {
          // Non-fatal; periodic sweep or next reconnect will retry
        });
      }
    };

    const onTransaction = (evt) => {
      if (!enabled || epoch !== sessionEpoch) return;
      let parsed;
      try {
        parsed = JSON.parse(evt?.data || '');
      } catch {
        malformedEventsCount += 1;
        warningMessage = 'Ignored malformed JSON on PayDemo SSE transaction event.';
        emit();
        return;
      }

      const res = store.ingestBatch({
        transactions: [parsed],
        syncTimestamp: new Date(clock()).toISOString(),
        sourceUrl: activeUrl
      });

      if (!res.ok) {
        errorMessage = res.error;
      } else if (res.rejectedCount > 0) {
        malformedEventsCount += res.rejectedCount;
        warningMessage = `Ignored invalid PayDemo SSE event: ${res.rejectedReasons[0] || 'validation error'}`;
      }
      emit();
    };

    const onReset = () => {
      if (!enabled || epoch !== sessionEpoch) return;
      warningMessage =
        'PayDemo server reset event observed; previously imported transactions in FundTrace remain preserved.';
      emit();
      runBootstrap(epoch).catch(() => {
        // Ignore transient failure while offline
      });
    };

    const onError = () => {
      if (!enabled || epoch !== sessionEpoch) return;
      if (eventSource === es) {
        try {
          es.close();
        } catch {
          // Ignore close failure
        }
        eventSource = null;
      }
      scheduleReconnect(epoch);
    };

    if (typeof es.addEventListener === 'function') {
      es.addEventListener('hello', onOpenOrHello);
      es.addEventListener('transaction', onTransaction);
      es.addEventListener('reset', onReset);
    }
    es.onopen = () => onOpenOrHello(null);
    es.onerror = onError;
  }

  /**
   * Explicitly enables and starts REST bootstrap + live SSE ingestion.
   */
  async function connect(rawUrl = activeUrl) {
    const check = validatePayDemoBaseUrl(rawUrl);
    if (!check.valid) {
      connectionStatus = 'ERROR';
      errorMessage = check.error;
      enabled = false;
      clearTimersAndSocket();
      emit();
      return { ok: false, error: check.error };
    }

    clearTimersAndSocket();
    sessionEpoch += 1;
    const myEpoch = sessionEpoch;

    activeUrl = check.url;
    enabled = true;
    reconnectAttempts = 0;
    pendingReconnectBackfill = false;
    errorMessage = null;
    warningMessage = null;
    connectionStatus = 'CONNECTING';
    abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
    store.setBackendUrl(activeUrl);
    emit();

    try {
      await runBootstrap(myEpoch);
    } catch (err) {
      if (err?.message === 'SESSION_ABORTED' || myEpoch !== sessionEpoch || !enabled) {
        return { ok: false, error: 'Connection aborted.' };
      }
      connectionStatus = 'ERROR';
      enabled = false;
      errorMessage = err?.message || 'Unable to connect to PayDemo backend.';
      clearTimersAndSocket();
      emit();
      return { ok: false, error: errorMessage };
    }

    if (myEpoch !== sessionEpoch || !enabled) {
      return { ok: false, error: 'Connection cancelled.' };
    }

    openStream(myEpoch);
    if (backfillIntervalMs > 0) {
      sweepTimer = setIntervalImpl(() => {
        if (!enabled || myEpoch !== sessionEpoch) return;
        runSinceBackfill(myEpoch).catch(() => {
          // Ignore periodic backfill error; next tick or SSE error handles retry
        });
      }, backfillIntervalMs);
      if (typeof sweepTimer?.unref === 'function') {
        sweepTimer.unref();
      }
    }

    return { ok: true, state: getSnapshot() };
  }

  /**
   * Disconnects SSE and cancels all retry/backfill timers while preserving
   * every already-imported PayDemo account, transaction, and telemetry item.
   */
  function disconnect() {
    enabled = false;
    pendingReconnectBackfill = false;
    sessionEpoch += 1;
    clearTimersAndSocket();
    connectionStatus = 'DISCONNECTED';
    reconnectAttempts = 0;
    errorMessage = null;
    emit();
    return getSnapshot();
  }

  function setBackendUrl(nextUrl) {
    const check = validatePayDemoBaseUrl(nextUrl);
    if (!check.valid) {
      errorMessage = check.error;
      emit();
      return { ok: false, error: check.error };
    }
    activeUrl = check.url;
    errorMessage = null;
    store.setBackendUrl(activeUrl);
    emit();
    return { ok: true, backendUrl: activeUrl };
  }

  return {
    connect,
    disconnect,
    backfillNow: () => runSinceBackfill(sessionEpoch),
    setBackendUrl,
    getState: getSnapshot,
    subscribe,
    getStore: () => store
  };
}

/**
 * Pure source filter without mutating underlying transactions.
 */
export function filterTransactionsBySource(transactions = [], mode = 'all', baselineTxIds = null) {
  const list = Array.isArray(transactions) ? transactions : [];
  if (mode === 'paydemo') {
    return list.filter((tx) => tx?.externalSource === PAYDEMO_SOURCE_TAG || tx?.source === 'paydemo');
  }
  if (mode === 'baseline') {
    return list.filter((tx) => {
      if (tx?.externalSource === PAYDEMO_SOURCE_TAG || tx?.source === 'paydemo') {
        return false;
      }
      if (baselineTxIds instanceof Set) {
        return baselineTxIds.has(tx.txId ?? tx.id);
      }
      return true;
    });
  }
  return list;
}

/**
 * Combines FundTrace accounts/transactions with imported PayDemo accounts/transactions
 * without merging A01-A28 with PD-* or mutating either input list.
 */
export function mergeDatasetWithPayDemo({
  baselineAccounts = [],
  baselineTransactions = [],
  paydemoAccounts = [],
  paydemoTransactions = []
} = {}) {
  const accMap = new Map();
  for (const a of baselineAccounts) {
    const id = a?.accountId ?? a?.id;
    if (id) accMap.set(id, a);
  }
  for (const a of paydemoAccounts) {
    const id = a?.accountId ?? a?.id;
    if (id && !accMap.has(id)) {
      accMap.set(id, { ...a, declaredMonthlyIncome: null });
    }
  }

  const txMap = new Map();
  for (const t of baselineTransactions) {
    const id = t?.txId ?? t?.id;
    if (id) txMap.set(id, t);
  }
  for (const t of paydemoTransactions) {
    const id = t?.txId ?? t?.id;
    if (id && !txMap.has(id)) {
      txMap.set(id, t);
    }
  }

  return {
    accounts: Array.from(accMap.values()),
    transactions: Array.from(txMap.values())
  };
}

function formatPayDemoUpi(id) {
  return typeof id === 'string' && id.startsWith('PD-') ? id.slice(3) : String(id || '');
}

/**
 * Builds an Evidence Graph descriptor purely from settled PayDemo transactions
 * without inventing a fake suspicious pattern case.
 */
export function buildPayDemoLiveGraphFinding(paydemoAccounts = [], paydemoTransactions = []) {
  const settled = toBackendTransactions(paydemoTransactions).filter(
    (tx) => (tx.status || 'settled') === 'settled' && tx.from && tx.to && tx.from !== tx.to
  );
  if (settled.length === 0) return null;

  const sorted = [...settled].sort(
    (a, b) => Date.parse(a.timestamp || 0) - Date.parse(b.timestamp || 0) || String(a.id).localeCompare(String(b.id))
  );
  const participants = [...new Set(sorted.flatMap((tx) => [tx.from, tx.to]))];
  const txIds = sorted.map((tx) => tx.id);
  const trailSet = new Set(txIds);
  const timeGraph = buildTimeGraph(sorted, trailSet);
  const graphEdges = timeGraph.edges
    .filter((e) => e.kind === 'transfer')
    .map((e) => ({
      id: e.id,
      source: e.from,
      target: e.to,
      txId: e.txId,
      amount: e.amount,
      channel: e.channel,
      timestamp: sorted.find((t) => t.id === e.txId)?.timestamp || new Date(e.t).toISOString()
    }));

  const backendAccs = toBackendAccounts(paydemoAccounts);
  const ledger = {};
  for (const acc of backendAccs) {
    const touching = sorted.filter((t) => t.from === acc.id || t.to === acc.id);
    ledger[acc.id] = ledgerFor(acc.id, Number(acc.balance || 0), touching, trailSet);
  }

  return {
    caseId: 'PD-LIVE-FEED',
    accountId: sorted[0].from,
    ruleRisk: 0,
    mlScore: null,
    mlMissing: true,
    status: 'OPEN',
    detectedAt: sorted[sorted.length - 1].timestamp,
    lastHopTimestamp: sorted[sorted.length - 1].timestamp,
    reasons: [],
    reasonDetails: [],
    evidenceTxIds: txIds,
    relatedAccountIds: participants,
    graphEdges,
    trailIds: trailSet,
    globalTrailIds: trailSet,
    ledger,
    holds: [],
    externalSource: PAYDEMO_SOURCE_TAG,
    sourceLabel: 'PayDemo (Simulated UPI)',
    contributingSources: [PAYDEMO_SOURCE_TAG],
    isSimulatedExternal: true,
    isLiveFeedPreview: true
  };
}

function detectSupplementalPayDemoFindings({
  paydemoAccounts = [],
  paydemoTransactions = [],
  config = undefined,
  existingFindings = [],
  mlScores = {},
  mlEvaluation = null
}) {
  const settled = toBackendTransactions(paydemoTransactions)
    .filter((tx) => (tx.status || 'settled') === 'settled' && tx.from && tx.to && tx.from !== tx.to)
    .sort((a, b) => Date.parse(a.timestamp || 0) - Date.parse(b.timestamp || 0) || String(a.id).localeCompare(String(b.id)));

  if (settled.length === 0 || paydemoAccounts.length === 0) {
    return [];
  }

  const backendAccs = toBackendAccounts(paydemoAccounts);
  const accMap = Object.fromEntries(backendAccs.map((a) => [a.id, a]));
  const existingRuleKeys = new Set();
  const existingCaseIds = new Set();
  for (const f of existingFindings) {
    existingCaseIds.add(String(f.caseId || ''));
    for (const r of f.reasons || []) {
      for (const accId of [f.accountId, ...(f.relatedAccountIds || [])].filter(Boolean)) {
        existingRuleKeys.add(`${r}:${accId}`);
      }
    }
  }

  const outMap = {};
  const inMap = {};
  const byAccAll = {};
  for (const tx of settled) {
    (outMap[tx.from] ??= []).push(tx);
    (inMap[tx.to] ??= []).push(tx);
    (byAccAll[tx.from] ??= []).push(tx);
    (byAccAll[tx.to] ??= []).push(tx);
  }

  const rawFlags = [];
  const DAY_MS = 24 * 60 * 60 * 1000;
  const HOUR_MS = 60 * 60 * 1000;
  const tsMs = (x) => Date.parse(x.timestamp || 0) || 0;

  // 1. Circular transfers (time-ordered >= 2 hops returning to start within 24h)
  const seenCycles = new Set();
  const dfsCycle = (start, path, txs) => {
    const last = txs[txs.length - 1];
    for (const edge of outMap[path[path.length - 1]] || []) {
      if (txs.length > 0 && (tsMs(edge) < tsMs(last) || tsMs(edge) - tsMs(txs[0]) > DAY_MS)) {
        continue;
      }
      if (edge.to === start && path.length >= 2) {
        const cycleKey = [...path].sort().join('|');
        const alreadyStrict = path.every((a) => existingRuleKeys.has(`Cycle detection:${a}`));
        if (!seenCycles.has(cycleKey) && !alreadyStrict) {
          seenCycles.add(cycleKey);
          const allTxs = [...txs, edge];
          const pathLabel = [...path, start].map(formatPayDemoUpi).join(' → ');
          rawFlags.push({
            rule: 'Cycle detection',
            accounts: [...path],
            related: [],
            txIds: allTxs.map((x) => x.id),
            w: 40,
            why: `Funds returned to origin via PayDemo UPI cycle ${pathLabel} (${allTxs.length} hops, total ₹${Math.round(allTxs[0].amount).toLocaleString('en-IN')}).`
          });
        }
      } else if (!path.includes(edge.to) && path.length < 6 && edge.to !== start) {
        dfsCycle(start, [...path, edge.to], [...txs, edge]);
      }
    }
  };
  for (const startId of Object.keys(outMap).sort()) {
    dfsCycle(startId, [startId], []);
  }

  // 2. Rapid fan-out (one sender -> >= 2 distinct recipients within 60 minutes)
  for (const [senderId, list] of Object.entries(outMap)) {
    if (existingRuleKeys.has(`Rapid fan-out:${senderId}`)) continue;
    let bestWindow = null;
    for (let i = 0; i < list.length; i += 1) {
      const t0 = tsMs(list[i]);
      const win = [];
      const recs = new Set();
      for (let j = i; j < list.length; j += 1) {
        if (tsMs(list[j]) - t0 <= HOUR_MS) {
          win.push(list[j]);
          recs.add(list[j].to);
        } else {
          break;
        }
      }
      if (recs.size >= 2 && win.length >= 2) {
        if (!bestWindow || win.length > bestWindow.txs.length) {
          bestWindow = { txs: win, recs: [...recs] };
        }
      }
    }
    if (bestWindow) {
      const total = bestWindow.txs.reduce((s, x) => s + Number(x.amount || 0), 0);
      rawFlags.push({
        rule: 'Rapid fan-out',
        accounts: [senderId],
        related: bestWindow.recs,
        txIds: bestWindow.txs.map((x) => x.id),
        w: 30,
        why: `${formatPayDemoUpi(senderId)} sent ${bestWindow.txs.length} PayDemo transfers to ${bestWindow.recs.length} distinct UPI recipients within 60 min (₹${Math.round(total).toLocaleString('en-IN')}).`
      });
    }
  }

  // 3. Layering chain (multi-hop forwarding A -> B -> C within 24h)
  const seenLayerEdges = new Set();
  const layerTxs = [];
  const layerAccounts = new Set();
  for (const bId of Object.keys(inMap)) {
    const incoming = inMap[bId] || [];
    const outgoing = outMap[bId] || [];
    for (const inTx of incoming) {
      for (const outTx of outgoing) {
        if (
          outTx.to !== inTx.from &&
          tsMs(outTx) >= tsMs(inTx) &&
          tsMs(outTx) - tsMs(inTx) <= DAY_MS
        ) {
          if (!seenLayerEdges.has(inTx.id)) {
            seenLayerEdges.add(inTx.id);
            layerTxs.push(inTx);
          }
          if (!seenLayerEdges.has(outTx.id)) {
            seenLayerEdges.add(outTx.id);
            layerTxs.push(outTx);
          }
          layerAccounts.add(inTx.from);
          layerAccounts.add(bId);
          layerAccounts.add(outTx.to);
        }
      }
    }
  }
  if (layerTxs.length >= 2 && layerAccounts.size >= 3) {
    const orderedAccounts = [...layerAccounts];
    const notAllStrict = orderedAccounts.some((a) => !existingRuleKeys.has(`Layering chain:${a}`));
    if (notAllStrict) {
      rawFlags.push({
        rule: 'Layering chain',
        accounts: [orderedAccounts[0]],
        related: orderedAccounts.slice(1),
        txIds: layerTxs.map((x) => x.id),
        w: 25,
        why: `Multi-hop PayDemo UPI layering chain across ${orderedAccounts.map(formatPayDemoUpi).join(' → ')} (${layerTxs.length} forwarded transfers).`
      });
    }
  }

  // 4. Structuring (>= 3 repeated outbound transfers below 50,000 inside 24h from one sender)
  for (const [senderId, list] of Object.entries(outMap)) {
    if (existingRuleKeys.has(`Structuring (smurfing):${senderId}`)) continue;
    const subLimit = list.filter((x) => Number(x.amount || 0) < 50000);
    let bestBurst = null;
    for (let i = 0; i < subLimit.length; i += 1) {
      const t0 = tsMs(subLimit[i]);
      const burst = [];
      for (let j = i; j < subLimit.length; j += 1) {
        if (tsMs(subLimit[j]) - t0 <= DAY_MS) {
          burst.push(subLimit[j]);
        } else {
          break;
        }
      }
      if (burst.length >= 3 && (!bestBurst || burst.length > bestBurst.length)) {
        bestBurst = burst;
      }
    }
    if (bestBurst) {
      const tot = bestBurst.reduce((s, x) => s + Number(x.amount || 0), 0);
      const recs = [...new Set(bestBurst.map((x) => x.to))];
      rawFlags.push({
        rule: 'Structuring (smurfing)',
        accounts: [senderId],
        related: recs,
        txIds: bestBurst.map((x) => x.id),
        w: 35,
        why: `${bestBurst.length} split PayDemo transfers below ₹50,000 within 24h from ${formatPayDemoUpi(senderId)} (total ₹${Math.round(tot).toLocaleString('en-IN')}).`
      });
    }
  }

  // 5. Sudden large transfer (>= configured large threshold OR >= 3x account's prior settled median with >= 2 prior txs)
  const largeLimit = Number(config?.suddenLargeThreshold || 50000);
  for (const [accId, list] of Object.entries(byAccAll)) {
    if (existingRuleKeys.has(`Dormant spike:${accId}`)) continue;
    const sortedAccTxs = [...list].sort((a, b) => tsMs(a) - tsMs(b));
    const spikeTxs = [];
    for (let i = 0; i < sortedAccTxs.length; i += 1) {
      const curr = sortedAccTxs[i];
      const amt = Number(curr.amount || 0);
      if (amt >= largeLimit) {
        spikeTxs.push(curr);
        continue;
      }
      if (i >= 2) {
        const priors = sortedAccTxs
          .slice(0, i)
          .map((t) => Number(t.amount || 0))
          .sort((a, b) => a - b);
        const mid = priors[Math.floor(priors.length / 2)];
        if (mid > 0 && amt >= 3 * mid && amt >= 1000) {
          spikeTxs.push(curr);
        }
      }
    }
    if (spikeTxs.length > 0) {
      const peak = spikeTxs.reduce((m, x) => (x.amount > m.amount ? x : m), spikeTxs[0]);
      rawFlags.push({
        rule: 'Dormant spike',
        accounts: [accId],
        related: [...new Set(spikeTxs.flatMap((t) => [t.from, t.to]).filter((a) => a !== accId))],
        txIds: spikeTxs.map((t) => t.id),
        w: 30,
        why: `Sudden large PayDemo transfer of ₹${Math.round(peak.amount).toLocaleString('en-IN')} involving ${formatPayDemoUpi(accId)} compared to threshold/history.`
      });
    }
  }

  if (rawFlags.length === 0) {
    return [];
  }

  // Union-find group supplemental PayDemo flags cleanly by shared accounts/transactions
  const txById = Object.fromEntries(settled.map((t) => [t.id, t]));
  const P = {};
  const find = (k) => {
    if (P[k] === undefined) P[k] = k;
    return P[k] === k ? k : (P[k] = find(P[k]));
  };
  const uni = (a, b) => {
    P[find(a)] = find(b);
  };

  rawFlags.forEach((f, idx) => {
    const fk = `f:${idx}`;
    find(fk);
    [...f.accounts, ...f.related].forEach((a) => uni(fk, `a:${a}`));
    f.txIds.forEach((tid) => {
      uni(fk, `t:${tid}`);
      const x = txById[tid];
      if (x) {
        uni(`t:${tid}`, `a:${x.from}`);
        uni(`t:${tid}`, `a:${x.to}`);
      }
    });
  });

  const groups = {};
  rawFlags.forEach((f, idx) => {
    const root = find(`f:${idx}`);
    (groups[root] ??= []).push(f);
  });

  const allSuppTxIds = new Set(rawFlags.flatMap((f) => f.txIds));
  const combinedGlobalTrailIds = new Set([
    ...allSuppTxIds,
    ...existingFindings.flatMap((f) => [...(f.globalTrailIds || f.evidenceTxIds || [])])
  ]);
  const fullTimeGraph = buildTimeGraph(settled, combinedGlobalTrailIds);
  const transferEdges = fullTimeGraph.edges.filter((e) => e.kind === 'transfer');

  const ledger = Object.fromEntries(
    backendAccs.map((a) => [
      a.id,
      ledgerFor(a.id, Number(a.balance || 0), byAccAll[a.id] || [], combinedGlobalTrailIds)
    ])
  );

  const sumFn = (arr, fn) => arr.reduce((s, x) => s + fn(x), 0);
  const allInvolvedAccs = new Set(rawFlags.flatMap((f) => [...f.accounts, ...f.related]));
  const holds = [...allInvolvedAccs]
    .filter((id) => accMap[id])
    .map((id) => {
      const ti = sumFn((inMap[id] || []).filter((x) => combinedGlobalTrailIds.has(x.id)), (x) => x.amount);
      return { id, name: accMap[id].name, ...computeHold(ledger[id], ti, Number(accMap[id].balance || 0)) };
    })
    .sort((a, b) => b.fraudLinked - a.fraudLinked);

  let nextCaseNum = existingFindings.length + 1;
  return Object.values(groups)
    .map((fl) => {
      const accounts = [
        ...new Set(
          fl.flatMap((f) => [
            ...f.accounts,
            ...f.related,
            ...f.txIds.flatMap((tid) => (txById[tid] ? [txById[tid].from, txById[tid].to] : []))
          ])
        )
      ].sort();
      const txIds = [...new Set(fl.flatMap((f) => f.txIds))];
      const acctSet = new Set(accounts);
      const caseEdges = transferEdges
        .filter((e) => txIds.includes(e.txId) || (acctSet.has(e.from) && acctSet.has(e.to)))
        .map((e) => ({
          id: e.id,
          source: e.from,
          target: e.to,
          txId: e.txId,
          amount: e.amount,
          channel: e.channel,
          timestamp: txById[e.txId]?.timestamp || new Date(e.t).toISOString()
        }));
      const primaryAccountId = fl[0]?.accounts[0] || accounts[0];
      const score = Math.min(
        100,
        fl.reduce((s, f) => s + Number(f.w || 25), 0)
      );
      const ruleRisk = Number(Math.min(1, score / 100).toFixed(2));
      const lastHopTs = txIds
        .map((tid) => txById[tid]?.timestamp)
        .filter(Boolean)
        .sort()
        .at(-1);

      let candidateId = `PD-CASE-${String(nextCaseNum).padStart(2, '0')}`;
      while (existingCaseIds.has(candidateId)) {
        nextCaseNum += 1;
        candidateId = `PD-CASE-${String(nextCaseNum).padStart(2, '0')}`;
      }
      existingCaseIds.add(candidateId);
      nextCaseNum += 1;

      const rawMl = Object.prototype.hasOwnProperty.call(mlScores, primaryAccountId)
        ? mlScores[primaryAccountId]
        : null;
      const hasValidMl = typeof rawMl === 'number' && Number.isFinite(rawMl);
      const mlScore = hasValidMl ? rawMl : null;

      return {
        caseId: candidateId,
        accountId: primaryAccountId,
        ruleRisk,
        mlScore,
        mlMissing: mlScore === null,
        mlUnavailableReason: mlScore === null ? mlEvaluation?.reason || null : null,
        status: 'OPEN',
        detectedAt: lastHopTs || new Date().toISOString(),
        lastHopTimestamp: lastHopTs || new Date().toISOString(),
        reasons: [...new Set(fl.map((f) => f.rule))],
        reasonDetails: fl.map((f) => ({
          ruleId: f.rule,
          label: f.rule,
          severity: f.w >= 35 ? 'HIGH' : f.w >= 25 ? 'MEDIUM' : 'LOW',
          detail: f.why,
          observedTxIds: f.txIds || []
        })),
        evidenceTxIds: txIds,
        relatedAccountIds: accounts,
        graphEdges: caseEdges,
        trailIds: new Set(txIds),
        globalTrailIds: combinedGlobalTrailIds,
        ledger,
        holds,
        modelOutputs: {
          ruleEngineScore: ruleRisk,
          mlAnomalyScore: mlScore,
          mlAvailable: Boolean(mlEvaluation?.available),
          note: 'Derived directly from settled PayDemo UPI transactions.'
        },
        assumptions: [...ENGINE_CONFIG ? ['PayDemo settled-only pattern classification'] : []],
        uncertainty: holds
          .filter((h) => acctSet.has(h.id) && h.mixed)
          .map((h) => `${formatPayDemoUpi(h.id)} has interleaved transactions (requires manual review).`),
        externalSource: PAYDEMO_SOURCE_TAG,
        sourceLabel: 'PayDemo (Simulated UPI)',
        contributingSources: [PAYDEMO_SOURCE_TAG],
        isSimulatedExternal: true
      };
    })
    .sort((a, b) => b.ruleRisk - a.ruleRisk || a.caseId.localeCompare(b.caseId));
}

/**
 * Runs source-isolated detection so importing PayDemo records NEVER shifts or
 * alters original A01-A28 baseline detection findings, risk scores, or ML outputs.
 */
export function runSourceAwareDetection({
  baselineAccounts = [],
  baselineTransactions = [],
  paydemoAccounts = [],
  paydemoTransactions = [],
  config = undefined,
  mlModel = undefined,
  mlThreshold = undefined,
  mlOptions = undefined
} = {}) {
  const baselineResult = runDetectionIntegration({
    accounts: baselineAccounts,
    transactions: baselineTransactions,
    config,
    mlModel,
    mlThreshold,
    mlOptions
  });

  const taggedBaselineFindings = (baselineResult.findings || []).map((f) => ({
    ...f,
    externalSource: null,
    sourceLabel: 'FundTrace Baseline',
    contributingSources: ['BASELINE']
  }));

  const settledPayDemoTxs = Array.isArray(paydemoTransactions)
    ? paydemoTransactions.filter((t) => (t?.status || 'settled') === 'settled')
    : [];

  if (settledPayDemoTxs.length === 0 || paydemoAccounts.length === 0) {
    return {
      ...baselineResult,
      findings: taggedBaselineFindings,
      paydemoFindingsCount: 0
    };
  }

  const paydemoResult = runDetectionIntegration({
    accounts: paydemoAccounts,
    transactions: settledPayDemoTxs,
    config,
    mlModel,
    mlThreshold,
    mlOptions
  });

  const taggedStrictPayDemoFindings = (paydemoResult.findings || []).map((f) => ({
    ...f,
    caseId: `PD-${f.caseId}`,
    externalSource: PAYDEMO_SOURCE_TAG,
    sourceLabel: 'PayDemo (Simulated UPI)',
    contributingSources: [PAYDEMO_SOURCE_TAG],
    isSimulatedExternal: true
  }));

  const supplementalPayDemoFindings = detectSupplementalPayDemoFindings({
    paydemoAccounts,
    paydemoTransactions: settledPayDemoTxs,
    config,
    existingFindings: taggedStrictPayDemoFindings,
    mlScores: paydemoResult.mlScores || {},
    mlEvaluation: paydemoResult.mlStatus || null
  });

  const allPayDemoFindings = [...taggedStrictPayDemoFindings, ...supplementalPayDemoFindings];

  const mergedMlScores = {
    ...(baselineResult.mlScores || {})
  };
  for (const [k, v] of Object.entries(paydemoResult.mlScores || {})) {
    if (!(k in mergedMlScores)) {
      mergedMlScores[k] = v;
    }
  }

  const mergedAlerts = [
    ...(baselineResult.mlStatus?.mlAlerts || []),
    ...(paydemoResult.mlStatus?.mlAlerts || []).map((a) => ({
      ...a,
      externalSource: PAYDEMO_SOURCE_TAG
    }))
  ];

  return {
    ...baselineResult,
    findings: [...taggedBaselineFindings, ...allPayDemoFindings],
    mlScores: mergedMlScores,
    mlStatus: {
      ...baselineResult.mlStatus,
      mlAlerts: mergedAlerts,
      missingScoreAccounts: [
        ...(baselineResult.mlStatus?.missingScoreAccounts || []),
        ...(paydemoResult.mlStatus?.missingScoreAccounts || [])
      ]
    },
    paydemoFindingsCount: allPayDemoFindings.length
  };
}

export const paydemoConnector = createPayDemoConnector();

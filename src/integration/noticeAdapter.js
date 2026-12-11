import defaultNotices from '../../sample_data/bank_notices.json';
import { buildInterbankNotices as backendBuildInterbankNotices } from '../interbank.js';
import {
  toBackendAccounts,
  toBackendTransactions,
  toEpochMs,
  toFrozenMsMap,
  toTrailIdSet
} from './attributionAdapter.js';

let injectedNoticeEngine = backendBuildInterbankNotices;

/**
 * Registers Person 2's src/interbank.js -> buildInterbankNotices(options).
 * Signature:
 *   buildInterbankNotices({ accounts, transactions, trailIds, holds, frozen, nowMs, caseId })
 *   -> { caseId, issuedAt, totalExposure, totalRecommendedHold, notices }
 */
export function registerNoticeEngine(fn) {
  injectedNoticeEngine = typeof fn === 'function' ? fn : null;
}

export function getInitialBankNotices() {
  return defaultNotices.map((n) => normalizeNotice(n));
}

/**
 * Normalizes notices from Person 2's buildInterbankNotices() as well as mock seed notices.
 * Does NOT assume fromBank, toBank, provable, or contested exist.
 */
export function normalizeNotice(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new TypeError('normalizeNotice expects a notice object');
  }

  const accountId = raw.accountId ?? raw.toAccount ?? null;
  const amount = Number(raw.amount ?? raw.amountSent ?? 0);
  const holdAmount = raw.holdAmount !== undefined ? raw.holdAmount : null;

  return {
    noticeId: raw.noticeId,
    caseId: raw.caseId ?? null,
    accountId,
    toAccount: raw.toAccount ?? accountId,
    accountName: raw.accountName ?? '',
    branch: raw.branch ?? null,
    bankId: raw.bankId ?? null,
    bankName: raw.bankName ?? raw.toBank ?? null,
    // Optional legacy/mock fields preserved only when supplied
    fromBank: raw.fromBank ?? null,
    toBank: raw.toBank ?? raw.bankName ?? null,
    provable: raw.provable !== undefined ? raw.provable : null,
    contested: raw.contested !== undefined ? raw.contested : null,
    parentNoticeId: raw.parentNoticeId ?? null,
    // Person 2 buildInterbankNotices fields
    action: raw.action ?? null,
    priority: raw.priority ?? null,
    amount,
    amountSent: Number(raw.amountSent ?? amount),
    holdAmount,
    mixed: Boolean(raw.mixed),
    reviewRequired: Boolean(raw.reviewRequired),
    channels: Array.isArray(raw.channels) ? raw.channels : [],
    txIds: Array.isArray(raw.txIds) ? raw.txIds : [],
    counterparties: Array.isArray(raw.counterparties) ? raw.counterparties : [],
    timestamps: Array.isArray(raw.timestamps) ? raw.timestamps : [],
    frozenAtMs: raw.frozenAtMs ?? null,
    issuedAt: raw.issuedAt ?? raw.createdAt ?? null,
    createdAt: raw.createdAt ?? raw.issuedAt ?? new Date().toISOString(),
    summary: raw.summary ?? null,
    reasons: Array.isArray(raw.reasons) ? raw.reasons : [],
    status: raw.status ?? (raw.frozenAtMs ? 'SIMULATED_HOLD' : 'SENT'),
    responses: Array.isArray(raw.responses) ? raw.responses : []
  };
}

/**
 * Executes Person 2's buildInterbankNotices({ accounts, transactions, trailIds, holds, frozen, nowMs, caseId }).
 * Normalizes F4 store fields (accountId->id, txId->id, frozen->epoch ms) before invoking backend engine.
 */
export function runInterbankNotices({
  accounts = [],
  transactions = [],
  trailIds = new Set(),
  holds = undefined,
  frozen = undefined,
  nowMs = undefined,
  caseId = null
}) {
  if (!injectedNoticeEngine) {
    return {
      caseId,
      issuedAt: nowMs !== undefined ? new Date(toEpochMs(nowMs)).toISOString() : null,
      totalExposure: 0,
      totalRecommendedHold: 0,
      notices: []
    };
  }

  const options = {
    accounts: toBackendAccounts(accounts),
    transactions: toBackendTransactions(transactions),
    trailIds: toTrailIdSet(trailIds),
    caseId
  };

  if (holds !== undefined) options.holds = holds;
  if (frozen !== undefined && frozen !== null) options.frozen = toFrozenMsMap(frozen);
  if (nowMs !== undefined && nowMs !== null) options.nowMs = toEpochMs(nowMs);

  const result = injectedNoticeEngine(options);
  const rawNotices = Array.isArray(result) ? result : result?.notices || [];
  const normalizedNotices = rawNotices.map((n) =>
    normalizeNotice({
      ...n,
      caseId: n.caseId ?? result?.caseId ?? caseId
    })
  );

  return {
    caseId: result?.caseId ?? caseId,
    issuedAt: result?.issuedAt ?? null,
    totalExposure: Number(result?.totalExposure ?? normalizedNotices.reduce((s, n) => s + n.amount, 0)),
    totalRecommendedHold: Number(
      result?.totalRecommendedHold ??
        normalizedNotices.reduce((s, n) => s + (n.holdAmount !== null ? n.holdAmount : 0), 0)
    ),
    notices: normalizedNotices
  };
}

/**
 * Compatibility helper invoked by App.jsx / BankInbox for fetching follow-up notices.
 */
export function fetchFollowUpNotices(context = {}) {
  if (!injectedNoticeEngine) return [];
  if (context.accounts && context.transactions && context.trailIds) {
    return runInterbankNotices(context).notices;
  }
  const generated = injectedNoticeEngine(context);
  const list = Array.isArray(generated) ? generated : generated?.notices || [];
  return list.map((n) => normalizeNotice(n));
}

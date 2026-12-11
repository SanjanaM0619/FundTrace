// Intervention Engine: F7 Inter-Bank Notice Engine.
// Contract defined in FUNCTION_CONTRACTS.md Section 8.

import { inr } from './detect.js';

const PRIORITY_ORDER = { high: 0, med: 1, low: 2 };

function compareIds(a, b) {
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function normalizeTrailIds(trailIds) {
  if (trailIds instanceof Set) {
    return new Set(trailIds);
  }
  if (Array.isArray(trailIds)) {
    return new Set(trailIds);
  }
  throw new TypeError('trailIds must be a Set or Array');
}

function normalizeValidTransactions(transactions) {
  if (!Array.isArray(transactions)) {
    throw new TypeError('transactions must be an Array');
  }
  const list = [];
  for (const tx of transactions) {
    if (!tx || typeof tx !== 'object') {
      throw new TypeError('Each transaction must be an object');
    }
    if (tx.from === tx.to) continue;
    if (tx.status !== undefined && tx.status !== 'settled') continue;

    const t = Date.parse(tx.timestamp);
    if (!Number.isFinite(t)) {
      throw new Error(`Invalid transaction timestamp: ${String(tx.timestamp)}`);
    }
    if (typeof tx.amount !== 'number' || !Number.isFinite(tx.amount) || tx.amount <= 0) {
      throw new Error(`Invalid transaction amount for ${String(tx.id)}`);
    }
    list.push({ ...tx, t });
  }
  list.sort((a, b) => a.t - b.t || compareIds(a.id, b.id));
  return list;
}

function validateFrozen(frozen) {
  if (frozen === undefined || frozen === null) {
    return null;
  }
  if (typeof frozen !== 'object' || Array.isArray(frozen)) {
    throw new TypeError('frozen must be a plain object mapping accountId to epoch ms');
  }
  for (const [accId, ms] of Object.entries(frozen)) {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) {
      throw new TypeError(`Invalid freeze timestamp for ${accId}`);
    }
  }
  return frozen;
}

function resolveHoldState(acc, holdsById) {
  if (!holdsById) {
    return { mixed: false, reviewRequired: true, holdAmount: null };
  }
  const row = holdsById.get(acc.id);
  if (!row) {
    return { mixed: false, reviewRequired: true, holdAmount: null };
  }
  if (row.mixed === true) {
    return { mixed: true, reviewRequired: true, holdAmount: null };
  }
  const rawHold = typeof row.hold === 'number' && Number.isFinite(row.hold) ? row.hold : 0;
  const clamped = Math.max(0, Math.min(rawHold, acc.balance));
  return { mixed: false, reviewRequired: false, holdAmount: clamped };
}

function selectAction(mixed, holdAmount, isFrozen) {
  if (mixed || holdAmount === null) {
    return 'ACCOUNT_LEVEL_REVIEW';
  }
  if (isFrozen && holdAmount > 0) {
    return 'FREEZE_AND_HOLD';
  }
  if (!isFrozen && holdAmount > 0) {
    return 'HOLD_REQUEST';
  }
  return 'ALERT_ONLY';
}

function selectPriority(action, amount, reviewRequired) {
  if (action === 'FREEZE_AND_HOLD' || amount >= 500000 || (reviewRequired && amount >= 200000)) {
    return 'high';
  }
  if (action === 'HOLD_REQUEST' || action === 'ACCOUNT_LEVEL_REVIEW' || amount >= 100000) {
    return 'med';
  }
  return 'low';
}

/**
 * Build deterministic inter-bank compliance notices from trail transactions,
 * optional detect().holds rows, and optional freeze timestamps without inventing
 * bank identities or hold amounts.
 *
 * @param {{
 *   accounts: Array<object>,
 *   transactions: Array<object>,
 *   trailIds: Set<string>|Array<string>,
 *   holds?: Array<object>,
 *   frozen?: Record<string, number>,
 *   nowMs?: number,
 *   caseId?: string|null
 * }} options
 * @returns {{
 *   caseId: string|null,
 *   issuedAt: string|null,
 *   totalExposure: number,
 *   totalRecommendedHold: number,
 *   notices: Array<object>
 * }}
 */
export function buildInterbankNotices(options) {
  if (!options || typeof options !== 'object') {
    throw new TypeError('options must be an object');
  }
  const { accounts, transactions, trailIds, holds, frozen, nowMs, caseId = null } = options;

  if (!Array.isArray(accounts)) {
    throw new TypeError('accounts must be an Array');
  }
  const validTxs = normalizeValidTransactions(transactions);
  const trailSet = normalizeTrailIds(trailIds);
  const freezeMap = validateFrozen(frozen);

  if (nowMs !== undefined && (typeof nowMs !== 'number' || !Number.isFinite(nowMs))) {
    throw new TypeError('nowMs must be a finite epoch millisecond number');
  }
  if (holds !== undefined && holds !== null && !Array.isArray(holds)) {
    throw new TypeError('holds must be an Array when provided');
  }

  let effectiveNowMs = null;
  if (nowMs !== undefined) {
    effectiveNowMs = nowMs;
  } else if (validTxs.length > 0) {
    effectiveNowMs = validTxs[validTxs.length - 1].t;
  }
  const issuedAt = effectiveNowMs !== null ? new Date(effectiveNowMs).toISOString() : null;

  if (trailSet.size === 0 || effectiveNowMs === null) {
    return {
      caseId: caseId ?? null,
      issuedAt,
      totalExposure: 0,
      totalRecommendedHold: 0,
      notices: [],
    };
  }

  const accountsById = new Map();
  for (const acc of accounts) {
    if (acc && typeof acc.id === 'string') {
      accountsById.set(acc.id, acc);
    }
  }

  let holdsById = null;
  if (Array.isArray(holds)) {
    holdsById = new Map();
    for (const row of holds) {
      if (row && typeof row.id === 'string') {
        holdsById.set(row.id, row);
      }
    }
  }

  const grouped = new Map();
  for (const tx of validTxs) {
    if (!trailSet.has(tx.id) || tx.t > effectiveNowMs) continue;
    if (!accountsById.has(tx.to)) {
      throw new Error(`Unknown destination account in trail transaction ${tx.id}: ${tx.to}`);
    }
    let entry = grouped.get(tx.to);
    if (!entry) {
      entry = { amount: 0, channels: new Set(), txIds: [], counterparties: new Set() };
      grouped.set(tx.to, entry);
    }
    entry.amount += tx.amount;
    if (tx.channel) entry.channels.add(tx.channel);
    entry.txIds.push(tx.id);
    entry.counterparties.add(tx.from);
  }

  const notices = [];
  for (const [accountId, info] of grouped.entries()) {
    const acc = accountsById.get(accountId);
    const { mixed, reviewRequired, holdAmount } = resolveHoldState(acc, holdsById);

    const hasFrozen =
      freezeMap !== null &&
      Object.prototype.hasOwnProperty.call(freezeMap, accountId) &&
      freezeMap[accountId] <= effectiveNowMs;
    const frozenAtMs = hasFrozen ? freezeMap[accountId] : null;
    const isFrozen = frozenAtMs !== null;

    const action = selectAction(mixed, holdAmount, isFrozen);
    const priority = selectPriority(action, info.amount, reviewRequired);
    const channels = [...info.channels].sort(compareIds);
    const txIds = [...info.txIds].sort(compareIds);
    const counterparties = [...info.counterparties].sort(compareIds);

    const holdDesc =
      holdAmount !== null
        ? `recommended hold ${inr(holdAmount)}`
        : 'account-level review required';

    notices.push({
      noticeId: `NTC-${caseId ?? 'ALL'}-${accountId}`,
      accountId,
      accountName: acc.name ?? '',
      branch: acc.branch ?? null,
      bankId: acc.bankId ?? null,
      bankName: acc.bankName ?? null,
      action,
      priority,
      amount: info.amount,
      holdAmount,
      mixed,
      reviewRequired,
      channels,
      txIds,
      counterparties,
      frozenAtMs,
      issuedAt,
      summary: `${action} for ${accountId} (${acc.branch ?? 'Unknown branch'}): inbound trail exposure ${inr(info.amount)}, ${holdDesc}.`,
    });
  }

  notices.sort(
    (a, b) =>
      PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] ||
      b.amount - a.amount ||
      compareIds(a.accountId, b.accountId)
  );

  const totalExposure = notices.reduce((s, n) => s + n.amount, 0);
  const totalRecommendedHold = notices.reduce(
    (s, n) => s + (n.holdAmount !== null ? n.holdAmount : 0),
    0
  );

  return {
    caseId: caseId ?? null,
    issuedAt,
    totalExposure,
    totalRecommendedHold,
    notices,
  };
}

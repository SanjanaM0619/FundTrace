import attributionData from '../../sample_data/attribution_results.json' with { type: 'json' };
import { envelope as backendEnvelope } from '../attribution.js';
import { freezeAt as backendFreezeAt, minFreezeSet as backendMinFreezeSet } from '../freeze.js';
import { buildTimeGraph as backendBuildTimeGraph } from '../timegraph.js';

let injectedAttributionEngine = null;
let injectedFreezeSimulator = backendFreezeAt;
let injectedMinFreezeEngine = backendMinFreezeSet;
let injectedEnvelopeEngine = backendEnvelope;
let injectedTimeGraphEngine = backendBuildTimeGraph;

/**
 * Shared normalizers to bridge F4 UI shapes (txId, accountId, holderName)
 * to Person 1 & Person 2 backend contracts (id, name, epoch ms).
 */
export function toBackendTransactions(transactions = []) {
  return (transactions || []).map((tx) => ({
    ...tx,
    id: tx.id ?? tx.txId,
    status: tx.status ?? 'settled'
  }));
}

export function toBackendAccounts(accounts = []) {
  return (accounts || []).map((acc) => ({
    ...acc,
    id: acc.id ?? acc.accountId,
    name: acc.name ?? acc.holderName ?? ''
  }));
}

export function toTrailIdSet(trailIds) {
  if (trailIds instanceof Set) return new Set(trailIds);
  if (Array.isArray(trailIds)) return new Set(trailIds);
  return new Set();
}

export function toEpochMs(value, fallbackMs = Date.now()) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallbackMs;
}

export function toFrozenMsMap(frozen = {}) {
  const out = {};
  if (!frozen || typeof frozen !== 'object') return out;
  for (const [accId, ts] of Object.entries(frozen)) {
    const ms = typeof ts === 'number' ? ts : Date.parse(ts);
    if (Number.isFinite(ms)) {
      out[accId] = ms;
    }
  }
  return out;
}

/**
 * Legacy combined hook (kept for backward compatibility).
 */
export function registerAttributionEngine(fn) {
  injectedAttributionEngine = typeof fn === 'function' ? fn : null;
}

/**
 * Registers Person 2's src/freeze.js -> freezeAt(transactions, trailIds, frozen).
 */
export function registerFreezeSimulator(fn) {
  injectedFreezeSimulator = typeof fn === 'function' ? fn : null;
}

/**
 * Registers Person 2's src/freeze.js -> minFreezeSet(transactions, trailIds, nowMs, initialStock?).
 */
export function registerMinFreezeEngine(fn) {
  injectedMinFreezeEngine = typeof fn === 'function' ? fn : null;
}

/**
 * Registers Person 1's src/attribution.js -> envelope(ledger, trailIds, accountId, atMs).
 */
export function registerEnvelopeEngine(fn) {
  injectedEnvelopeEngine = typeof fn === 'function' ? fn : null;
}

/**
 * Registers shared src/timegraph.js -> buildTimeGraph(transactions, trailIds).
 */
export function registerTimeGraphEngine(fn) {
  injectedTimeGraphEngine = typeof fn === 'function' ? fn : null;
}

/**
 * Normalizes Person 1's envelope() output ({ min, max, balance, bands: Array, witnessMin: {policy, amount, steps}, witnessMax, policies: {fifo,...} })
 * AND legacy mock envelopes into a consistent UI-friendly shape without discarding raw fields.
 */
export function normalizeEnvelopeResult(raw) {
  if (!raw) return null;
  const min = Number(raw.min ?? 0);
  const max = Number(raw.max ?? min);
  const balance = Number(raw.balance ?? 0);
  const posBalance = Math.max(balance, 0);

  const hasBandObject = raw.bands && !Array.isArray(raw.bands) && typeof raw.bands === 'object';
  const normalizedBands = hasBandObject
    ? raw.bands
    : {
        provable: min,
        contested: Math.max(0, max - min),
        unlinked: Math.max(0, posBalance - max)
      };

  return {
    ...raw,
    min,
    max,
    balance,
    bands: normalizedBands,
    rawBands: Array.isArray(raw.bands) ? raw.bands : null
  };
}

/**
 * Calls Person 1's envelope(ledger, trailIds, accountId, atMs) if registered,
 * or falls back to sample_data/attribution_results.json in standalone mock mode.
 */
export function getAttributionEnvelope(caseId, accounts = [], transactions = [], finding = null, options = {}) {
  const effectiveLedger = options.ledger ?? finding?.ledger;
  if (injectedEnvelopeEngine && effectiveLedger) {
    const trailIds = options.trailIds ?? finding?.globalTrailIds ?? new Set(finding?.evidenceTxIds || []);
    const atMs = toEpochMs(options.atMs ?? options.simulatedTime);
    const raw = injectedEnvelopeEngine(effectiveLedger, trailIds, finding?.accountId, atMs);
    return normalizeEnvelopeResult(raw);
  }

  if (injectedAttributionEngine) {
    return normalizeEnvelopeResult(injectedAttributionEngine(caseId, accounts, transactions)?.envelope);
  }

  const preset = attributionData.envelopes[caseId];
  if (preset) {
    return normalizeEnvelopeResult(preset);
  }

  const targetAccount = accounts.find((a) => a.accountId === finding?.accountId || a.id === finding?.accountId);
  const balance = targetAccount ? targetAccount.balance : 100000;
  const evTxs = (finding?.evidenceTxIds || [])
    .map((id) => transactions.find((t) => (t.id ?? t.txId) === id))
    .filter(Boolean);
  const totalEv = evTxs.reduce((sum, t) => sum + t.amount, 0);
  const provable = Math.min(balance, Math.round(totalEv * 0.65));
  const contested = Math.min(Math.max(0, balance - provable), Math.round(totalEv * 0.35));
  const unlinked = Math.max(0, balance - provable - contested);

  return {
    min: provable,
    max: provable + contested,
    balance,
    bands: { provable, contested, unlinked },
    witnessMin: evTxs.slice(0, 1).map((t) => t.id ?? t.txId),
    witnessMax: evTxs.map((t) => t.id ?? t.txId),
    policies: ['Mock envelope placeholder for live transfer case']
  };
}

/**
 * Calls Person 2's minFreezeSet(transactions, trailIds, nowMs, initialStock?) if registered.
 * Returns { accounts, cutValue, unsupported, reason }.
 */
export function getMinimumFreezeSet(caseId, accounts = [], transactions = [], finding = null, options = {}) {
  if (injectedMinFreezeEngine) {
    const backendTxs = toBackendTransactions(transactions);
    const trailIds = toTrailIdSet(options.trailIds ?? finding?.evidenceTxIds ?? []);
    let defaultCutMs;
    if (options.nowMs !== undefined) {
      defaultCutMs = toEpochMs(options.nowMs);
    } else if (trailIds.size > 0) {
      const matchingTimes = backendTxs
        .filter((t) => trailIds.has(t.id))
        .map((t) => Date.parse(t.timestamp))
        .filter((ms) => Number.isFinite(ms));
      defaultCutMs = matchingTimes.length > 0 ? Math.min(...matchingTimes) : toEpochMs(options.simulatedTime);
    } else {
      defaultCutMs = toEpochMs(options.simulatedTime);
    }
    const res =
      options.initialStock !== undefined
        ? injectedMinFreezeEngine(backendTxs, trailIds, defaultCutMs, options.initialStock)
        : injectedMinFreezeEngine(backendTxs, trailIds, defaultCutMs);
    return {
      accounts: res?.accounts || [],
      cutValue: Number(res?.cutValue ?? 0),
      unsupported: Boolean(res?.unsupported),
      reason: res?.reason ?? null
    };
  }

  if (injectedAttributionEngine) {
    const res = injectedAttributionEngine(caseId, accounts, transactions)?.minFreezeSet;
    return {
      accounts: res?.accounts || [],
      cutValue: Number(res?.cutValue ?? 0),
      unsupported: Boolean(res?.unsupported),
      reason: res?.reason ?? null
    };
  }

  const preset = attributionData.minFreezeSets[caseId];
  if (preset) {
    return {
      accounts: preset.accounts,
      cutValue: preset.cutValue,
      unsupported: false,
      reason: null
    };
  }

  const envelope = getAttributionEnvelope(caseId, accounts, transactions, finding, options);
  return {
    accounts: finding?.accountId ? [finding.accountId] : [],
    cutValue: envelope.max,
    unsupported: false,
    reason: null
  };
}

/**
 * Calls Person 2's freezeAt(transactions, trailIds, frozen) -> { saved, inFlight, wronglyBlocked }.
 */
export function runFreezeSimulation({ transactions = [], trailIds = new Set(), frozen = {} }) {
  const backendTxs = toBackendTransactions(transactions);
  const trailSet = toTrailIdSet(trailIds);
  const frozenMs = toFrozenMsMap(frozen);

  if (injectedFreezeSimulator) {
    return injectedFreezeSimulator(backendTxs, trailSet, frozenMs);
  }

  // Standalone mock fallback matching freezeAt contract (inFlight is always 0)
  let saved = 0;
  let wronglyBlocked = 0;
  for (const tx of backendTxs) {
    if (tx.from === tx.to) continue;
    if (tx.status !== undefined && tx.status !== 'settled') continue;
    const tMs = Date.parse(tx.timestamp);
    if (!Number.isFinite(tMs)) continue;
    if (Object.prototype.hasOwnProperty.call(frozenMs, tx.from) && tMs >= frozenMs[tx.from]) {
      if (trailSet.has(tx.id)) saved += Number(tx.amount || 0);
      else wronglyBlocked += Number(tx.amount || 0);
    }
  }
  return { saved, inFlight: 0, wronglyBlocked };
}

/**
 * Calls shared buildTimeGraph(transactions, trailIds) -> { nodes, edges }.
 */
export function getTimeGraph(transactions = [], trailIds = new Set()) {
  const backendTxs = toBackendTransactions(transactions);
  const trailSet = toTrailIdSet(trailIds);

  if (injectedTimeGraphEngine) {
    return injectedTimeGraphEngine(backendTxs, trailSet);
  }

  // Lightweight fallback returning empty/minimal nodes & transfer edges when backend module isn't mounted
  return {
    nodes: [],
    edges: backendTxs.map((tx) => ({
      id: tx.id,
      kind: 'transfer',
      txId: tx.id,
      source: `${tx.from}@${Date.parse(tx.timestamp)}`,
      target: `${tx.to}@${Date.parse(tx.timestamp)}`,
      from: tx.from,
      to: tx.to,
      t: Date.parse(tx.timestamp),
      amount: tx.amount,
      capacity: tx.amount,
      channel: tx.channel || '',
      fraud: trailSet.has(tx.id)
    }))
  };
}

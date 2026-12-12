// Pure ESM integration adapter for Friend 1 proportionate hold & LIBR/FIFO attribution.
// Implements FINAL_THREE_PROJECT_INTEGRATION_CONTRACT.md §2.1 without mutating caller data
// or relying on Friend 1's store, UI shell, or SQL schema.

import { envelope as fundTraceEnvelope } from '../attribution.js';
import { ledgerFor as fundTraceLedgerFor } from '../detect.js';

function posEq(value) {
  return Math.max(0, value);
}

function idCmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function formatINR(amount) {
  return `₹${Number(amount || 0).toLocaleString('en-IN')}`;
}

function toStringIdList(collection) {
  if (!collection) return [];
  const items = collection instanceof Set
    ? Array.from(collection)
    : Array.isArray(collection)
      ? collection
      : [];
  return items.filter((id) => typeof id === 'string' && id.trim().length > 0);
}

function cleanId(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function getFindingAccounts(f) {
  const out = [];
  if (cleanId(f?.accountId)) out.push(cleanId(f.accountId));
  if (Array.isArray(f?.relatedAccountIds)) {
    for (const id of f.relatedAccountIds) {
      if (cleanId(id)) out.push(cleanId(id));
    }
  }
  return out;
}

function isPayDemoSourceFinding(f) {
  if (!f || typeof f !== 'object') return false;
  if (f.externalSource === 'PAYDEMO' || f.source === 'paydemo') return true;
  if (typeof f.caseId === 'string' && f.caseId.startsWith('PD-')) return true;
  return getFindingAccounts(f).some((id) => id.startsWith('PD-'));
}

function getConnectedComponentForAccount(accountId, transactions) {
  const target = cleanId(accountId);
  const compAccounts = new Set(target ? [target] : []);
  const compTxIds = new Set();
  if (!target || !Array.isArray(transactions) || transactions.length === 0) {
    return { compAccounts, compTxIds, hasGraphEdges: false };
  }

  const eligible = normalizeEligibleTransactions(transactions);
  const adj = new Map();
  for (const tx of eligible) {
    if (!adj.has(tx.from_id)) adj.set(tx.from_id, []);
    if (!adj.has(tx.to_id)) adj.set(tx.to_id, []);
    adj.get(tx.from_id).push({ peer: tx.to_id, txId: tx.id });
    adj.get(tx.to_id).push({ peer: tx.from_id, txId: tx.id });
  }

  const queue = [target];
  let idx = 0;
  while (idx < queue.length) {
    const cur = queue[idx++];
    for (const edge of adj.get(cur) || []) {
      compTxIds.add(edge.txId);
      if (!compAccounts.has(edge.peer)) {
        compAccounts.add(edge.peer);
        queue.push(edge.peer);
      }
    }
  }

  return {
    compAccounts,
    compTxIds,
    hasGraphEdges: (adj.get(target)?.length ?? 0) > 0,
  };
}

function isFindingApplicableToAccount(c, targetAccount, componentInfo) {
  if (!c || typeof c !== 'object') return false;
  if (!targetAccount) return true;

  const refAccounts = getFindingAccounts(c);
  if (refAccounts.includes(targetAccount)) return true;

  if (componentInfo && componentInfo.hasGraphEdges) {
    for (const accId of refAccounts) {
      if (componentInfo.compAccounts.has(accId)) return true;
    }
    const txCandidates = [
      ...toStringIdList(c.globalTrailIds),
      ...toStringIdList(c.evidenceTxIds),
      ...toStringIdList(c.trailIds),
    ];
    for (const txId of txCandidates) {
      if (componentInfo.compTxIds.has(txId)) return true;
    }
    return false;
  }

  // Fallback when transactions are absent or targetAccount is isolated: match source namespace.
  return isPayDemoSourceFinding(c) === targetAccount.startsWith('PD-');
}

/**
 * Resolve seed trail IDs using the contract's non-empty fallback precedence:
 * - If explicit `seedTxIds` is given, normalize and return directly.
 * - For Active Case Trail (`scope === 'case'`), restrict strictly to the selected `finding`
 *   (or direct `accountId` findings when `finding` is omitted) without unrelated contamination.
 * - For Global Detection Trail (`scope !== 'case'`), aggregate all unique non-empty
 *   `globalTrailIds` across all applicable findings (so Baseline + PayDemo evidence are both
 *   considered without stopping at the first collection), falling back to applicable
 *   `evidenceTxIds` only when no applicable global collection is non-empty.
 */
export function resolveSeedTxIds({
  finding = null,
  findings = [],
  seedTxIds = undefined,
  scope = 'global',
  accountId = null,
  transactions = undefined,
} = {}) {
  if (seedTxIds !== undefined) {
    return [...new Set(toStringIdList(seedTxIds))].sort(idCmp);
  }

  const targetAccount = cleanId(accountId);
  const candidates = [];
  if (finding && typeof finding === 'object') candidates.push(finding);
  if (Array.isArray(findings)) {
    for (const f of findings) {
      if (f && typeof f === 'object' && f !== finding) candidates.push(f);
    }
  }

  if (scope === 'case') {
    const caseCandidates = finding && typeof finding === 'object'
      ? [finding]
      : targetAccount
        ? candidates.filter((c) => getFindingAccounts(c).includes(targetAccount))
        : [];
    const caseIds = new Set();
    for (const c of caseCandidates) {
      for (const id of toStringIdList(c.evidenceTxIds)) {
        caseIds.add(id);
      }
    }
    return [...caseIds].sort(idCmp);
  }

  const componentInfo = targetAccount && Array.isArray(transactions)
    ? getConnectedComponentForAccount(targetAccount, transactions)
    : null;
  const applicableCandidates = targetAccount
    ? candidates.filter((c) => isFindingApplicableToAccount(c, targetAccount, componentInfo))
    : candidates;

  const globalIds = new Set();
  for (const c of applicableCandidates) {
    const globalList = toStringIdList(c.globalTrailIds);
    if (globalList.length > 0) {
      for (const id of globalList) {
        globalIds.add(id);
      }
    }
  }
  if (globalIds.size > 0) {
    return [...globalIds].sort(idCmp);
  }

  const fallbackIds = new Set();
  for (const c of applicableCandidates) {
    for (const id of toStringIdList(c.evidenceTxIds)) {
      fallbackIds.add(id);
    }
  }
  return [...fallbackIds].sort(idCmp);
}

function normalizeAccounts(accounts = []) {
  if (!Array.isArray(accounts)) return [];
  const out = [];
  const seen = new Set();
  for (const acc of accounts) {
    if (!acc || typeof acc !== 'object') continue;
    const id = acc.accountId ?? acc.id;
    if (typeof id !== 'string' || !id.trim() || seen.has(id)) continue;
    seen.add(id);
    const bal = Number(acc.balance);
    const currentBalance = Number.isFinite(bal) ? bal : 0;
    const roleParts = [acc.accountType, acc.kycTier].filter(Boolean);
    out.push({
      id,
      name: String(acc.holderName ?? acc.name ?? id),
      bank: String(acc.bank ?? acc.bankName ?? acc.branch ?? 'Branch'),
      role: roleParts.length > 0 ? roleParts.join(' / ') : String(acc.role ?? 'Account'),
      status: String(acc.status ?? 'active'),
      currentBalance,
    });
  }
  return out;
}

function normalizeEligibleTransactions(transactions = []) {
  if (!Array.isArray(transactions)) return [];
  const eligible = [];
  for (const tx of transactions) {
    if (!tx || typeof tx !== 'object') continue;
    if (tx.status !== undefined && tx.status !== 'settled') continue;

    const id = tx.id ?? tx.txId;
    if (typeof id !== 'string' || !id.trim()) continue;

    const from = tx.from_id ?? tx.from;
    const to = tx.to_id ?? tx.to;
    if (typeof from !== 'string' || !from.trim() || typeof to !== 'string' || !to.trim()) continue;
    if (from === to) continue;

    const amount = Number(tx.amount);
    if (typeof tx.amount !== 'number' || !Number.isFinite(amount) || amount <= 0) continue;

    const ts = typeof tx.ts === 'number' && Number.isFinite(tx.ts)
      ? tx.ts
      : Date.parse(tx.timestamp);
    if (!Number.isFinite(ts)) continue;

    const iso = typeof tx.timestamp === 'string' && !Number.isNaN(Date.parse(tx.timestamp))
      ? tx.timestamp
      : new Date(ts).toISOString();

    eligible.push({
      id,
      from_id: from,
      to_id: to,
      amount,
      ts,
      timestamp: iso,
      channel: typeof tx.channel === 'string' ? tx.channel : '',
      note: typeof tx.note === 'string' ? tx.note : '',
    });
  }

  eligible.sort((a, b) => a.ts - b.ts || idCmp(a.id, b.id));
  return eligible;
}

function sumFifoQueue(queue) {
  let total = 0;
  for (const lot of queue) total += lot.susp;
  return total;
}

/**
 * Build a plain-language simulated customer hold notice (advisory-only).
 */
export function buildProportionateNotice(account, result, txIds = []) {
  const name = account?.holderName ?? account?.name ?? 'Account Holder';
  const bank = account?.bank ?? account?.bankName ?? 'Simulated Bank';
  const held = Number(result?.hold ?? 0);
  const free = Number(result?.free ?? 0);
  const balance = Number(result?.balance ?? held + free);
  const idList = Array.isArray(txIds) && txIds.length > 0 ? txIds.join(', ') : 'None';

  if (held <= 0) {
    return [
      `Notice for ${name} (${bank}):`,
      `Held amount: ${formatINR(0)}. Available to use: ${formatINR(Math.max(0, balance))}.`,
      `No suspicious funds are held under our stated model (Transactions reviewed: ${idList}).`,
      `The bank officer makes the final decision. (SIMULATED – no real money)`,
    ].join('\n');
  }

  const isAdvisoryFull = free === 0 && held === Math.max(0, balance);
  const reasonLine = isAdvisoryFull
    ? `Advisory full balance hold pending review of transaction(s): ${idList}.`
    : `Under our stated model (Lowest Intermediate Balance Rule), at most ${formatINR(held)} could be linked to reported transaction(s) ${idList}. Your remaining ${formatINR(free)} is free to use.`;

  return [
    `Notice for ${name} (${bank}):`,
    `Held amount: ${formatINR(held)} | Available to use: ${formatINR(free)} (Total balance: ${formatINR(balance)}).`,
    `Reason: ${reasonLine}`,
    `How to submit evidence: Share an invoice, UPI receipt, or delivery proof referencing ${idList} with the branch or cyber-cell desk to request release of contested funds.`,
    `The bank officer makes the final decision. (SIMULATED – no real money)`,
  ].join('\n');
}

/**
 * Compute full multi-account step-level deficit-absorbed interval bounds and
 * adapted FIFO/LIBR pools up to optional cutoff `atMs`.
 */
export function buildProportionateLedgerState({
  accounts = [],
  transactions = [],
  seedTxIds = [],
  atMs = null,
} = {}) {
  const normAccounts = normalizeAccounts(accounts);
  const sortedAllTxs = normalizeEligibleTransactions(transactions);
  const seedSet = new Set(toStringIdList(seedTxIds));

  // Reconstruct opening_balance = current_balance - net_settled_flow across all eligible txs.
  const netFlow = {};
  for (const acc of normAccounts) netFlow[acc.id] = 0;
  for (const tx of sortedAllTxs) {
    if (Object.prototype.hasOwnProperty.call(netFlow, tx.from_id)) {
      netFlow[tx.from_id] -= tx.amount;
    }
    if (Object.prototype.hasOwnProperty.call(netFlow, tx.to_id)) {
      netFlow[tx.to_id] += tx.amount;
    }
  }

  const accountsState = {};
  const fifoQueues = {};
  const librState = {};

  for (const acc of normAccounts) {
    const rawOpening = acc.currentBalance - netFlow[acc.id];
    const initPos = posEq(rawOpening);
    accountsState[acc.id] = {
      id: acc.id,
      name: acc.name,
      role: acc.role,
      bank: acc.bank,
      status: acc.status,
      currentBalance: acc.currentBalance,
      rawOpeningBalance: rawOpening,
      openingBalance: initPos,
      hasOverdraftOpening: rawOpening < 0,
      balance: rawOpening,
      sMin: 0,
      sMax: 0,
      creditedSuspicious: 0,
      hasSuspiciousInflow: false,
      lowestBalance: rawOpening,
      lowestTxId: null,
      leads: [],
    };
    fifoQueues[acc.id] = initPos > 0 ? [{ total: initPos, susp: 0 }] : [];
    librState[acc.id] = { balance: rawOpening, s: 0 };
  }

  const hasCutoff = typeof atMs === 'number' && Number.isFinite(atMs);
  const activeTxs = hasCutoff ? sortedAllTxs.filter((tx) => tx.ts <= atMs) : sortedAllTxs;
  const ledgerRows = [];

  for (const tx of activeTxs) {
    const from = accountsState[tx.from_id];
    const to = accountsState[tx.to_id];
    if (!from || !to) continue;

    const fromQueue = fifoQueues[tx.from_id];
    const toQueue = fifoQueues[tx.to_id];
    const fromLibr = librState[tx.from_id];
    const toLibr = librState[tx.to_id];

    const d = tx.amount;
    const isSeed = seedSet.has(tx.id);

    // 1. Positive-equity capacities
    const fPrevPos = posEq(from.balance);
    const fNextBal = from.balance - d;
    const fNextPos = posEq(fNextBal);
    const spentPos = fPrevPos - fNextPos;

    const tPrevPos = posEq(to.balance);
    const tNextBal = to.balance + d;
    const tNextPos = posEq(tNextBal);
    const addedPos = tNextPos - tPrevPos;
    const absorbedByDeficit = d - addedPos;

    // 2. Sender suspicious outflow bounds
    const loOut = isSeed
      ? spentPos
      : Math.max(0, spentPos - (fPrevPos - from.sMin));

    const hiOut = isSeed
      ? spentPos
      : Math.min(spentPos, from.sMax);

    // 3. Receiver suspicious inflow bounds (deficit-absorbed)
    const lo = isSeed
      ? addedPos
      : Math.max(0, loOut - absorbedByDeficit);

    const hi = isSeed
      ? addedPos
      : Math.min(hiOut, addedPos);

    const fromSMinBefore = from.sMin;
    const fromSMaxBefore = from.sMax;
    const toSMinBefore = to.sMin;
    const toSMaxBefore = to.sMax;

    // 4. Sender and receiver interval updates
    from.balance = fNextBal;
    from.sMin = Math.max(0, from.sMin - spentPos);
    from.sMax = Math.min(from.sMax, fNextPos);

    if (from.hasSuspiciousInflow && from.balance < from.lowestBalance) {
      from.lowestBalance = from.balance;
      from.lowestTxId = tx.id;
    }

    if (hi > 0) {
      from.leads.push({
        txId: tx.id,
        ts: tx.ts,
        timestamp: tx.timestamp,
        toId: to.id,
        toName: to.name,
        amount: d,
        lo,
        hi,
        channel: tx.channel,
      });
    }

    to.balance = tNextBal;
    to.sMin = Math.min(tNextPos, to.sMin + lo);
    to.sMax = Math.min(tNextPos, to.sMax + hi);
    to.creditedSuspicious += hi;

    if (hi > 0) {
      if (!to.hasSuspiciousInflow) {
        to.hasSuspiciousInflow = true;
        to.lowestBalance = to.balance;
        to.lowestTxId = tx.id;
      } else if (to.balance < to.lowestBalance) {
        to.lowestBalance = to.balance;
        to.lowestTxId = tx.id;
      }
    }

    // 5. Adapted FIFO pool updates
    let rem = spentPos;
    let fifoOut = 0;
    while (rem > 0 && fromQueue.length > 0) {
      const lot = fromQueue[0];
      const take = Math.min(rem, lot.total);
      let takeSusp = 0;
      if (take === lot.total) {
        takeSusp = lot.susp;
        fromQueue.shift();
      } else {
        const minTakeSusp = Math.max(0, take - (lot.total - lot.susp));
        const maxTakeSusp = Math.min(take, lot.susp);
        takeSusp = Math.max(
          minTakeSusp,
          Math.min(maxTakeSusp, Math.round((take * lot.susp) / lot.total))
        );
        lot.total -= take;
        lot.susp -= takeSusp;
      }
      fifoOut += takeSusp;
      rem -= take;
    }
    const fifoIn = isSeed ? addedPos : Math.max(lo, Math.min(hi, fifoOut));
    if (addedPos > 0) {
      toQueue.push({ total: addedPos, susp: fifoIn });
    }

    // 6. Adapted LIBR pool updates
    const flPrevPos = posEq(fromLibr.balance);
    const librOut = isSeed
      ? spentPos
      : Math.max(0, spentPos - (flPrevPos - fromLibr.s));
    const librIn = isSeed ? addedPos : Math.max(lo, Math.min(hi, librOut));

    fromLibr.balance = fNextBal;
    fromLibr.s = Math.min(fromLibr.s, fNextPos);

    toLibr.balance = tNextBal;
    toLibr.s = Math.min(tNextPos, toLibr.s + librIn);

    ledgerRows.push({
      ...tx,
      fromName: from.name,
      toName: to.name,
      loOut,
      hiOut,
      lo,
      hi,
      spentPos,
      addedPos,
      absorbedByDeficit,
      isSeed,
      fromBalanceAfter: from.balance,
      toBalanceAfter: to.balance,
      fromSMinBefore,
      fromSMaxBefore,
      fromSMinAfter: from.sMin,
      fromSMaxAfter: from.sMax,
      toSMinBefore,
      toSMaxBefore,
      toSMinAfter: to.sMin,
      toSMaxAfter: to.sMax,
      fromFifoAfter: sumFifoQueue(fromQueue),
      toFifoAfter: sumFifoQueue(toQueue),
      fromLibrAfter: fromLibr.s,
      toLibrAfter: toLibr.s,
    });
  }

  const policiesByAccount = {};
  for (const acc of normAccounts) {
    policiesByAccount[acc.id] = {
      fifo: sumFifoQueue(fifoQueues[acc.id]),
      libr: librState[acc.id].s,
    };
  }

  return {
    accountsState,
    policiesByAccount,
    ledgerRows,
    eligibleTransactions: sortedAllTxs,
    seedTxIds: [...seedSet].sort(idCmp),
  };
}

/**
 * Compute full advisory proportionate-hold investigation result for a selected `accountId`.
 */
export function computeProportionateInvestigation({
  accountId,
  accounts = [],
  transactions = [],
  finding = null,
  findings = [],
  seedTxIds = undefined,
  atMs = null,
  scope = 'global',
} = {}) {
  const resolvedSeeds = resolveSeedTxIds({
    finding,
    findings,
    seedTxIds,
    scope,
    accountId,
    transactions,
  });
  const {
    accountsState,
    policiesByAccount,
    ledgerRows,
    eligibleTransactions,
  } = buildProportionateLedgerState({
    accounts,
    transactions,
    seedTxIds: resolvedSeeds,
    atMs,
  });

  const acc = typeof accountId === 'string' ? accountsState[accountId] : null;
  const pol = typeof accountId === 'string' && policiesByAccount[accountId]
    ? policiesByAccount[accountId]
    : { fifo: 0, libr: 0 };

  if (!acc) {
    const emptyHold = {
      hold: 0,
      provable: 0,
      contested: 0,
      free: 0,
      balance: 0,
      creditedSuspicious: 0,
      lowestBalance: 0,
      lowestTxId: null,
    };
    return {
      accountId: accountId ?? '',
      accountMeta: {
        holderName: accountId ?? 'Unknown Account',
        bank: 'Branch',
        status: 'unknown',
        currentBalance: 0,
        derivedOpeningBalance: 0,
        hasOverdraftOpening: false,
      },
      seedTxIds: resolvedSeeds,
      holdSummary: emptyHold,
      policies: {
        fifo: 0,
        libr: 0,
        envelopeDirectTrail: { min: 0, max: 0, fifo: 0, lifo: 0, proRata: 0 },
      },
      leads: [],
      ledgerSteps: [],
      defaultNotice: buildProportionateNotice({ name: accountId ?? 'Unknown Account', bank: 'Branch' }, emptyHold, []),
      separabilityHint: null,
    };
  }

  const posBalance = posEq(acc.balance);
  const provable = Math.max(0, Math.min(acc.sMin, posBalance));
  const hold = Math.max(provable, Math.min(acc.sMax, posBalance));
  const contested = hold - provable;
  const free = posBalance - hold;

  const holdSummary = {
    hold,
    provable,
    contested,
    free,
    balance: acc.balance,
    creditedSuspicious: acc.creditedSuspicious,
    lowestBalance: acc.lowestBalance,
    lowestTxId: acc.lowestTxId,
  };

  // Distinct single-account direct-trail reference from FundTrace attribution.js.
  const touchingFtTxs = eligibleTransactions
    .filter((t) => t.from_id === acc.id || t.to_id === acc.id)
    .map((t) => ({
      id: t.id,
      from: t.from_id,
      to: t.to_id,
      amount: t.amount,
      timestamp: t.timestamp,
      channel: t.channel,
    }));
  const seedSet = new Set(resolvedSeeds);
  const ftLedger = fundTraceLedgerFor(acc.id, acc.currentBalance, touchingFtTxs, seedSet);
  const cutoffMs = typeof atMs === 'number' && Number.isFinite(atMs)
    ? atMs
    : eligibleTransactions.length > 0
      ? eligibleTransactions[eligibleTransactions.length - 1].ts
      : 0;
  const ftEnv = fundTraceEnvelope(ftLedger, seedSet, acc.id, cutoffMs);

  const ledgerSteps = ledgerRows
    .filter((row) => row.from_id === acc.id || row.to_id === acc.id)
    .map((row) => {
      const isIn = row.to_id === acc.id;
      return {
        txId: row.id,
        ts: row.ts,
        timestamp: row.timestamp,
        kind: isIn ? 'IN' : 'OUT',
        counterpartyId: isIn ? row.from_id : row.to_id,
        counterpartyName: isIn ? row.fromName : row.toName,
        amount: row.amount,
        channel: row.channel,
        isSeed: row.isSeed,
        lo: isIn ? row.lo : row.loOut,
        hi: isIn ? row.hi : row.hiOut,
        minBefore: isIn ? row.toSMinBefore : row.fromSMinBefore,
        minAfter: isIn ? row.toSMinAfter : row.fromSMinAfter,
        maxBefore: isIn ? row.toSMaxBefore : row.fromSMaxBefore,
        maxAfter: isIn ? row.toSMaxAfter : row.fromSMaxAfter,
        balanceAfter: isIn ? row.toBalanceAfter : row.fromBalanceAfter,
        fifoAfter: isIn ? row.toFifoAfter : row.fromFifoAfter,
        librAfter: isIn ? row.toLibrAfter : row.fromLibrAfter,
        note: row.note,
      };
    });

  const involvedTxIds = ledgerSteps
    .filter((s) => s.hi > 0 || s.isSeed)
    .map((s) => s.txId);

  const sepRow = finding?.holds?.find((h) => h.id === acc.id)
    ?? findings?.find((f) => Array.isArray(f?.holds))?.holds?.find((h) => h.id === acc.id)
    ?? null;

  return {
    accountId: acc.id,
    accountMeta: {
      holderName: acc.name,
      bank: acc.bank,
      status: acc.status,
      currentBalance: acc.currentBalance,
      derivedOpeningBalance: acc.rawOpeningBalance,
      hasOverdraftOpening: acc.hasOverdraftOpening,
    },
    seedTxIds: resolvedSeeds,
    holdSummary,
    policies: {
      fifo: pol.fifo,
      libr: pol.libr,
      envelopeDirectTrail: {
        min: ftEnv.min,
        max: ftEnv.max,
        fifo: ftEnv.policies.fifo,
        lifo: ftEnv.policies.lifo,
        proRata: ftEnv.policies.proRata,
      },
    },
    leads: acc.leads.map((l) => ({ ...l })),
    ledgerSteps,
    defaultNotice: buildProportionateNotice(
      { name: acc.name, bank: acc.bank },
      holdSummary,
      involvedTxIds
    ),
    separabilityHint: sepRow
      ? {
          mixed: Boolean(sepRow.mixed),
          reasons: Array.isArray(sepRow.sep?.reasons) ? [...sepRow.sep.reasons] : [],
        }
      : null,
  };
}

import { detect, ledgerFor } from './detect.js';

const D = 864e5;
const ts = x => new Date(x.timestamp).getTime();
const idCmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byTsId = (a, b) => ts(a) - ts(b) || idCmp(a.id || '', b.id || '');
const isSettledNonSelf = t => t && t.from !== t.to && (t.status === undefined || t.status === 'settled');

function cloneDataset(dataset) {
  return {
    accounts: dataset.accounts.map(a => ({ ...a })),
    transactions: dataset.transactions.map(t => ({ ...t })),
  };
}

function sameAlertFires(alert, flags) {
  const targetAccounts = [...(alert.accounts || [])].sort().join(',');
  return flags.some(
    f => f.rule === alert.rule && [...(f.accounts || [])].sort().join(',') === targetAccounts,
  );
}

function accountOpening(account, transactions) {
  let net = 0;
  for (const t of transactions) {
    if (t.from === account.id) net -= t.amount;
    if (t.to === account.id) net += t.amount;
  }
  return account.balance - net;
}

function validateBasicTransaction(t) {
  if (!t || typeof t !== 'object') {
    return 'Transaction must be an object.';
  }
  if (typeof t.id !== 'string' || !t.id) {
    return 'Transaction is missing a valid string id.';
  }
  if (typeof t.from !== 'string' || !t.from || typeof t.to !== 'string' || !t.to) {
    return `Transaction ${t.id} has invalid endpoints.`;
  }
  if (typeof t.amount !== 'number' || !Number.isFinite(t.amount) || t.amount <= 0) {
    return `Invalid or non-positive amount (${t.amount}) on transaction ${t.id}.`;
  }
  if (typeof t.timestamp !== 'string' || !Number.isFinite(ts(t))) {
    return `Invalid timestamp on transaction ${t.id}.`;
  }
  return null;
}

/**
 * Validate a modified dataset against realism & conservation invariants:
 *  - Validates basic transaction fields (id, endpoints, positive finite amount, valid timestamp) on ALL records (including pending, rejected, and self-transfers)
 *  - Applies chronological, conservation, opening-balance, and overdraft checks strictly to settled non-self transactions (matching TimeGraph, Freeze, and detect())
 *
 * @param {{ accounts: object[], transactions: object[] }} orig
 * @param {{ accounts: object[], transactions: object[] }} mod
 * @param {{ checkOrder?: boolean, touchedAccounts?: Set<string> }} [options]
 * @returns {{ valid: boolean, reason: string | null }}
 */
export function validateDatasetChange(orig, mod, options = {}) {
  if (!orig || !mod || !Array.isArray(orig.accounts) || !Array.isArray(mod.accounts)) {
    return { valid: false, reason: 'Original and modified datasets must provide accounts arrays.' };
  }
  const checkOrder = options.checkOrder ?? true;
  const origAll = Array.isArray(orig.transactions) ? orig.transactions : [];
  const modAll = Array.isArray(mod.transactions) ? mod.transactions : [];

  // Basic structural/value validation applies to ALL records (including pending, rejected, and self-transfers).
  for (const t of modAll) {
    const err = validateBasicTransaction(t);
    if (err) {
      return { valid: false, reason: err };
    }
  }

  for (const a of mod.accounts) {
    if (!a || typeof a !== 'object' || typeof a.id !== 'string' || !a.id) {
      return { valid: false, reason: 'Invalid account record.' };
    }
    if (!Number.isFinite(a.balance) || a.balance < 0) {
      return { valid: false, reason: `Overdraft / negative balance (${a.balance}) on account ${a.id}.` };
    }
  }

  const origValid = origAll.filter(isSettledNonSelf);
  const modValid = modAll.filter(isSettledNonSelf);

  if (checkOrder) {
    for (let i = 1; i < modValid.length; i++) {
      const prev = modValid[i - 1];
      const curr = modValid[i];
      if (byTsId(prev, curr) > 0) {
        return {
          valid: false,
          reason: `Timestamps out of order: ${prev.id} (${prev.timestamp}) precedes ${curr.id} (${curr.timestamp}).`,
        };
      }
    }
  }

  // Conservation check: sum of balances (and sum of derived opening balances over settled non-self txs) must match original.
  const origTotalBal = orig.accounts.reduce((s, a) => s + a.balance, 0);
  const modTotalBal = mod.accounts.reduce((s, a) => s + a.balance, 0);
  if (Math.abs(origTotalBal - modTotalBal) > 1e-6) {
    return {
      valid: false,
      reason: `Conservation violated: total system balance changed from ${origTotalBal} to ${modTotalBal}.`,
    };
  }

  const origById = Object.fromEntries(orig.accounts.map(a => [a.id, a]));
  const modById = Object.fromEntries(mod.accounts.map(a => [a.id, a]));
  for (const id of Object.keys(modById)) {
    const oAcc = origById[id];
    if (!oAcc) continue;
    const oOpen = accountOpening(oAcc, origValid);
    const mOpen = accountOpening(modById[id], modValid);
    if (Math.abs(oOpen - mOpen) > 1e-6) {
      return {
        valid: false,
        reason: `Conservation violated on ${id}: derived opening balance changed from ${oOpen} to ${mOpen}.`,
      };
    }
  }

  // Overdraft check: any account whose settled ledger changed must never dip below 0 if it did not start negative.
  const touched = options.touchedAccounts || new Set(mod.accounts.map(a => a.id));
  for (const id of touched) {
    const acc = modById[id];
    const oAcc = origById[id];
    if (!acc) continue;
    const oMine = origValid.filter(t => t.from === id || t.to === id);
    const mMine = modValid.filter(t => t.from === id || t.to === id);
    const oL = oAcc ? ledgerFor(id, oAcc.balance, oMine, new Set()) : null;
    const mL = ledgerFor(id, acc.balance, mMine, new Set());
    if (oL && oL.opening >= 0 && mL.opening < 0) {
      return { valid: false, reason: `Overdraft on ${id}: opening balance dropped to ${mL.opening}.` };
    }
    let bal = mL.opening;
    let minBal = bal;
    for (const ev of mL.events) {
      bal += ev.d * ev.amt;
      if (bal < minBal) minBal = bal;
    }
    // Only reject new overdrafts not already present in original ledger
    let oMin = oL ? oL.opening : 0;
    if (oL) {
      let ob = oL.opening;
      for (const ev of oL.events) {
        ob += ev.d * ev.amt;
        if (ob < oMin) oMin = ob;
      }
    }
    if (minBal < 0 && minBal < oMin) {
      return { valid: false, reason: `Overdraft on ${id}: running balance dips to ${minBal}.` };
    }
  }

  return { valid: true, reason: null };
}

function adjustBalancesForTxDelta(mod, fromId, toId, delta) {
  // Keeps each account's opening balance invariant when a transfer amount changes by `delta`.
  for (const a of mod.accounts) {
    if (a.id === fromId) a.balance -= delta;
    if (a.id === toId) a.balance += delta;
  }
}

/**
 * Apply and evaluate a single counterfactual change specification against an alert and dataset.
 * Rejects unrealistic changes (negative amounts, overdrafts, timestamps out of order, breaking conservation).
 *
 * @param {object} alert
 * @param {{ accounts: object[], transactions: object[] }} dataset
 * @param {object} spec
 * @returns {{ alertId: number | string, change: string, accepted: boolean, stillFires: boolean | null, explanation: string }}
 */
export function evaluateCounterfactual(alert, dataset, spec) {
  const alertId = alert?.id ?? 'unknown';
  if (!dataset || !Array.isArray(dataset.accounts) || !Array.isArray(dataset.transactions)) {
    return {
      alertId,
      change: spec?.label || spec?.kind || 'Invalid dataset',
      accepted: false,
      stillFires: null,
      explanation: 'Rejected: dataset must contain accounts and transactions arrays.',
      modifiedDataset: null,
    };
  }
  if (!spec || typeof spec !== 'object') {
    return {
      alertId,
      change: 'Invalid change',
      accepted: false,
      stillFires: null,
      explanation: 'Rejected: counterfactual change spec is required.',
      modifiedDataset: null,
    };
  }
  const mod = cloneDataset(dataset);
  const touched = new Set();
  let checkOrder = true;

  if (spec.kind === 'setAmount') {
    const t = mod.transactions.find(x => x.id === spec.txId);
    if (!t) {
      return { alertId, change: spec.label || `Set ${spec.txId}`, accepted: false, stillFires: null, explanation: `Rejected: transaction ${spec.txId} not found.`, modifiedDataset: null };
    }
    const delta = spec.amount - t.amount;
    t.amount = spec.amount;
    if (isSettledNonSelf(t)) {
      touched.add(t.from);
      touched.add(t.to);
      if (spec.conserve !== false) adjustBalancesForTxDelta(mod, t.from, t.to, delta);
    }
  } else if (spec.kind === 'scaleTransactions') {
    for (const txId of spec.txIds) {
      const t = mod.transactions.find(x => x.id === txId);
      if (!t) continue;
      const newAmt = Math.round(t.amount * spec.factor);
      const delta = newAmt - t.amount;
      t.amount = newAmt;
      if (isSettledNonSelf(t)) {
        touched.add(t.from);
        touched.add(t.to);
        if (spec.conserve !== false) adjustBalancesForTxDelta(mod, t.from, t.to, delta);
      }
    }
  } else if (spec.kind === 'consolidateSubLimit') {
    // Merge groups of `groupSize` sub-limit transfers to the same recipient (or across same sender) into larger transfers >= 50k.
    const targetSet = new Set(spec.txIds);
    const keep = mod.transactions.filter(t => !targetSet.has(t.id));
    const toMerge = mod.transactions.filter(t => targetSet.has(t.id)).sort(byTsId);
    const byRecipient = new Map();
    for (const t of toMerge) {
      if (!byRecipient.has(t.to)) byRecipient.set(t.to, []);
      byRecipient.get(t.to).push(t);
      touched.add(t.from);
      touched.add(t.to);
    }
    let idx = 0;
    for (const [, group] of byRecipient.entries()) {
      const step = spec.groupSize || 2;
      for (let i = 0; i < group.length; i += step) {
        const chunk = group.slice(i, i + step);
        const total = chunk.reduce((s, x) => s + x.amount, 0);
        keep.push({
          ...chunk[chunk.length - 1],
          id: `${chunk[0].id}_M${++idx}`,
          amount: total,
          channel: total >= 50000 ? 'NEFT' : chunk[0].channel,
        });
      }
    }
    mod.transactions = keep.sort(byTsId);
  } else if (spec.kind === 'staggerTimestamps') {
    const stepMs = (spec.stepHours ?? 26) * 36e5;
    const baseTx = mod.transactions.find(t => t.id === spec.txIds[0]);
    const baseMs = baseTx ? ts(baseTx) : 0;
    spec.txIds.forEach((txId, i) => {
      const t = mod.transactions.find(x => x.id === txId);
      if (!t) return;
      t.timestamp = new Date(baseMs + i * stepMs).toISOString();
      touched.add(t.from);
      touched.add(t.to);
    });
    mod.transactions.sort(byTsId);
  } else if (spec.kind === 'shiftTimestamp') {
    const t = mod.transactions.find(x => x.id === spec.txId);
    if (!t) {
      return { alertId, change: spec.label || `Shift ${spec.txId}`, accepted: false, stillFires: null, explanation: `Rejected: transaction ${spec.txId} not found.` };
    }
    const newTs = ts(t) + spec.minutes * 6e4;
    if (spec.minTimestampMs !== undefined && newTs < spec.minTimestampMs) {
      return {
        alertId,
        change: spec.label,
        accepted: false,
        stillFires: null,
        explanation: `Rejected: shifting ${t.id} by ${spec.minutes} min places outbound transfer before its funding inbound transfer.`,
      };
    }
    t.timestamp = new Date(newTs).toISOString();
    touched.add(t.from);
    touched.add(t.to);
    if (spec.preserveArrayOrder) {
      checkOrder = true; // intentionally keep array unsorted to test out-of-order rejection
    } else {
      mod.transactions.sort(byTsId);
    }
  } else if (spec.kind === 'setLastActiveDate') {
    const acc = mod.accounts.find(a => a.id === spec.accountId);
    if (acc) {
      acc.lastActiveDate = spec.lastActiveDate;
      acc.status = 'active';
      touched.add(acc.id);
    }
  } else {
    return { alertId, change: spec.label || 'Unknown change', accepted: false, stillFires: null, explanation: 'Rejected: unsupported counterfactual change kind.' };
  }

  const check = validateDatasetChange(dataset, mod, { checkOrder, touchedAccounts: touched });
  if (!check.valid) {
    return {
      alertId,
      change: spec.label || spec.kind,
      accepted: false,
      stillFires: null,
      explanation: `Rejected (${check.reason})`,
      modifiedDataset: null,
    };
  }

  const modValid = mod.transactions.filter(isSettledNonSelf).sort(byTsId);
  if (modValid.length === 0) {
    return {
      alertId,
      change: spec.label,
      accepted: true,
      stillFires: false,
      explanation: `${spec.label}: no settled non-self transactions remain, so ${alert?.rule || 'rule'} does not fire.`,
      modifiedDataset: cloneDataset(mod),
    };
  }

  const R = detect({ accounts: mod.accounts, transactions: modValid });
  const stillFires = sameAlertFires(alert, R.flags);
  return {
    alertId,
    change: spec.label,
    accepted: true,
    stillFires,
    explanation: stillFires
      ? `${spec.label}: ${alert.rule} still fires on ${alert.accounts.join(', ')}.`
      : `${spec.label}: ${alert.rule} no longer fires on ${alert.accounts.join(', ')}.`,
    modifiedDataset: cloneDataset(mod),
  };
}

/**
 * Generate single-input counterfactual explanations for a given alert from detect().
 * Never imports data.json directly. Filters out any unrealistic candidate that fails validation.
 *
 * @param {object} alert - Flag object from detect().
 * @param {{ accounts: object[], transactions: object[] }} dataset
 * @returns {Array<{ alertId: number | string, change: string, stillFires: boolean, explanation: string }>}
 */
export function counterfactuals(alert, dataset) {
  if (!alert || !dataset || !Array.isArray(dataset.accounts) || !Array.isArray(dataset.transactions)) {
    return [];
  }

  const txSorted = [...dataset.transactions].filter(isSettledNonSelf).sort(byTsId);
  const specs = [];
  const accId = alert.accounts?.[0];

  if (alert.rule === 'Structuring (smurfing)') {
    const outSub = txSorted.filter(
      t => t.from === accId && t.amount >= 40000 && t.amount < 50000 && (alert.txIds || []).includes(t.id),
    );
    if (outSub.length >= 5) {
      // 1. Consolidate enough sub-limit transfers to drop count below 5 while conserving total money
      const keepSubCount = 3;
      const toMerge = outSub.slice(0, outSub.length - keepSubCount).map(t => t.id);
      if (toMerge.length >= 2) {
        specs.push({
          kind: 'consolidateSubLimit',
          txIds: toMerge,
          groupSize: 2,
          label: `Consolidate ${toMerge.length} sub-limit transfers into pairs >= Rs 50,000 (leaving ${keepSubCount} sub-limit transfers)`,
        });
      }
      // 2. Partial consolidation leaving 5 sub-limit transfers (boundary check: still fires)
      if (outSub.length >= 7) {
        const partialMerge = outSub.slice(0, outSub.length - 5).map(t => t.id);
        specs.push({
          kind: 'consolidateSubLimit',
          txIds: partialMerge,
          groupSize: 2,
          label: `Consolidate ${partialMerge.length} sub-limit transfers (leaving 5 sub-limit transfers in 24h)`,
        });
      }
      // 3. Spread sub-limit transfers across 26h intervals so < 5 fall in any 24h window
      specs.push({
        kind: 'staggerTimestamps',
        txIds: outSub.map(t => t.id),
        stepHours: 26,
        label: `Spread ${outSub.length} sub-limit transfers 26h apart (outside 24h window)`,
      });
    }
  } else if (alert.rule === 'Hop speed') {
    const inLarge = txSorted.filter(t => t.to === accId && t.amount >= 100000);
    const outAll = txSorted.filter(t => t.from === accId);
    // Find the triggering pair (inbound >= 100k with next outbound < 30 min)
    for (const inn of inLarge) {
      const nextOut = outAll.find(o => ts(o) >= ts(inn) && o.id !== inn.id && ts(o) - ts(inn) <= D);
      if (!nextOut) continue;
      const gapMin = Math.round((ts(nextOut) - ts(inn)) / 6e4);
      if (gapMin < 30) {
        const needed = 35 - gapMin;
        specs.push({
          kind: 'shiftTimestamp',
          txId: nextOut.id,
          minutes: needed,
          minTimestampMs: ts(inn),
          label: `Lengthen hop time on ${nextOut.id} by +${needed} min (from ${gapMin} min to 35 min, >= 30 min threshold)`,
        });
        if (gapMin + 5 < 30) {
          specs.push({
            kind: 'shiftTimestamp',
            txId: nextOut.id,
            minutes: 5,
            minTimestampMs: ts(inn),
            label: `Lengthen hop time on ${nextOut.id} by +5 min (from ${gapMin} min to ${gapMin + 5} min, still < 30 min)`,
          });
        }
        break;
      }
    }
  } else if (alert.rule === 'KYC mismatch') {
    const acc = dataset.accounts.find(a => a.id === accId);
    const inTxs = txSorted.filter(t => t.to === accId && (alert.txIds || []).includes(t.id));
    if (acc && inTxs.length) {
      const totalIn = inTxs.reduce((s, t) => s + t.amount, 0);
      const targetIn = Math.floor(2.5 * acc.declaredMonthlyIncome);
      if (totalIn > targetIn && targetIn > 0) {
        const factor = targetIn / totalIn;
        specs.push({
          kind: 'scaleTransactions',
          txIds: inTxs.map(t => t.id),
          factor,
          label: `Lower 30-day inflow by ${Math.round((1 - factor) * 100)}% (below 3x declared income)`,
        });
      }
      specs.push({
        kind: 'scaleTransactions',
        txIds: inTxs.map(t => t.id),
        factor: 0.9,
        label: 'Lower 30-day inflow by 10%',
      });
    }
  } else if (alert.rule === 'Dormant spike') {
    const firstTx = txSorted.find(t => t.from === accId || t.to === accId);
    if (firstTx) {
      const recentDate = new Date(ts(firstTx) - 30 * D).toISOString().slice(0, 10);
      specs.push({
        kind: 'setLastActiveDate',
        accountId: accId,
        lastActiveDate: recentDate,
        label: `Update lastActiveDate to ${recentDate} (30 days before first spike, <= 180 day threshold)`,
      });
    }
  } else if (alert.rule === 'Cycle detection') {
    const closingId = alert.txIds?.[alert.txIds.length - 1];
    const closingTx = txSorted.find(t => t.id === closingId);
    if (closingTx) {
      specs.push({
        kind: 'shiftTimestamp',
        txId: closingTx.id,
        minutes: 25 * 60,
        minTimestampMs: ts(closingTx),
        label: `Delay closing return transfer ${closingTx.id} by +25h (outside 24h cycle window)`,
      });
    }
  } else if (alert.rule === 'Pass-through ratio') {
    const outTxs = txSorted.filter(t => t.from === accId);
    if (outTxs.length) {
      specs.push({
        kind: 'scaleTransactions',
        txIds: outTxs.map(t => t.id),
        factor: 0.75,
        label: 'Reduce outbound forwarding by 25% (pass-through ratio < 0.90)',
      });
    }
  }

  return specs
    .map(spec => evaluateCounterfactual(alert, dataset, spec))
    .filter(res => res.accepted)
    .map(({ alertId, change, stillFires, explanation, modifiedDataset }) => ({
      alertId,
      change,
      stillFires,
      explanation,
      modifiedDataset,
    }));
}

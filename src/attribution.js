// Attribution envelope module (pure JS ESM, dependency-free).
// Implements FUNCTION_CONTRACTS.md §2 using ledgerFor()-compatible events.
//
// Envelope distinctions:
// - Provable:  `min` (`policies.fraudFirst`, funds provably fraud-linked under every policy)
// - Contested: `max - min` (`policies.libr - policies.fraudFirst`, funds sensitive to policy)
// - Unlinked:  `Math.max(balance, 0) - max` (positive balance unlinked even under LIBR)

function normalizeTrailIds(trailIds) {
  if (trailIds == null) return null;
  if (trailIds instanceof Set) return trailIds;
  if (Array.isArray(trailIds)) return new Set(trailIds);
  throw new TypeError('envelope: trailIds must be a Set or Array.');
}

function resolveAccountLedger(ledger, accountId) {
  if (!ledger || typeof ledger !== 'object') return null;
  if (typeof accountId === 'string' && Object.prototype.hasOwnProperty.call(ledger, accountId)) {
    const entry = ledger[accountId];
    if (entry && typeof entry === 'object' && Array.isArray(entry.events)) {
      return entry;
    }
  }
  if (Array.isArray(ledger.events) && 'opening' in ledger) {
    return ledger;
  }
  return null;
}

function zeroEnvelope(opening = 0) {
  return {
    min: 0,
    max: 0,
    balance: opening,
    bands: [],
    witnessMin: { policy: 'fraudFirst', amount: 0, steps: [] },
    witnessMax: { policy: 'libr', amount: 0, steps: [] },
    policies: { fifo: 0, lifo: 0, proRata: 0, libr: 0, fraudFirst: 0 },
  };
}

function consumeLots(lots, amount, fromHead) {
  let rem = amount;
  let fraudOut = 0;
  while (rem > 0 && lots.length > 0) {
    const lot = fromHead ? lots[0] : lots[lots.length - 1];
    const take = Math.min(lot.amt, rem);
    if (lot.fraud) fraudOut += take;
    lot.amt -= take;
    rem -= take;
    if (lot.amt <= 0) {
      if (fromHead) lots.shift();
      else lots.pop();
    }
  }
  return fraudOut;
}

function sumFraudLots(lots) {
  let total = 0;
  for (const lot of lots) {
    if (lot.fraud) total += lot.amt;
  }
  return total;
}

/**
 * Compute the multi-policy attribution envelope for `accountId` up to `atMs`.
 *
 * @param {object} ledger
 * @param {Set<string>|Array<string>} trailIds
 * @param {string} accountId
 * @param {number} atMs
 * @returns {{ min: number, max: number, balance: number, bands: Array<object>, witnessMin: object, witnessMax: object, policies: object }}
 */
export function envelope(ledger, trailIds, accountId, atMs) {
  if (typeof atMs !== 'number' || Number.isNaN(atMs)) {
    throw new TypeError('envelope: atMs must be a numeric epoch timestamp.');
  }
  const trailSet = normalizeTrailIds(trailIds);
  const accLedger = resolveAccountLedger(ledger, accountId);
  if (!accLedger || !Array.isArray(accLedger.events)) {
    return zeroEnvelope(0);
  }

  const opening = typeof accLedger.opening === 'number' && Number.isFinite(accLedger.opening)
    ? accLedger.opening
    : 0;

  // Preserve ledgerFor ordering: timestamp ascending, credits (+1) before debits (-1), then input order.
  const events = accLedger.events
    .map((e, idx) => ({ e, idx }))
    .filter(({ e }) => e && typeof e.t === 'number' && e.t <= atMs)
    .sort((a, b) => a.e.t - b.e.t || b.e.d - a.e.d || a.idx - b.idx)
    .map(({ e }) => e);

  if (events.length === 0) {
    return zeroEnvelope(opening);
  }

  let runningBalance = opening;
  const initLegit = Math.max(0, opening);

  const fifoLots = initLegit > 0 ? [{ amt: initLegit, fraud: false }] : [];
  const lifoLots = initLegit > 0 ? [{ amt: initLegit, fraud: false }] : [];

  let ffFraud = 0;
  let ffLegit = initLegit;

  let librFraud = 0;
  let librLegit = initLegit;

  let prFraud = 0;
  let prLegit = initLegit;

  const bands = [];
  const stepTraces = {
    fraudFirst: [],
    libr: [],
    fifo: [],
    lifo: [],
    proRata: [],
  };

  for (const e of events) {
    const amt = typeof e.amt === 'number' && Number.isFinite(e.amt) ? e.amt : 0;
    const isCredit = e.d > 0;
    const isFraud = trailSet ? trailSet.has(e.id) : Boolean(e.fraud);
    const prevBal = runningBalance;

    if (isCredit) {
      runningBalance += amt;
      const added = Math.max(0, runningBalance) - Math.max(0, prevBal);
      if (added > 0) {
        fifoLots.push({ amt: added, fraud: isFraud });
        lifoLots.push({ amt: added, fraud: isFraud });

        if (isFraud) {
          ffFraud += added;
          librFraud += added;
          prFraud += added;
        } else {
          ffLegit += added;
          librLegit += added;
          prLegit += added;
        }
      }
    } else {
      runningBalance -= amt;
      const posBefore = Math.max(0, prevBal);
      const posAfter = Math.max(0, runningBalance);
      const spentPos = posBefore - posAfter;

      if (spentPos > 0) {
        consumeLots(fifoLots, spentPos, true);
        consumeLots(lifoLots, spentPos, false);

        // fraudFirst: debits consume fraud funds before legitimate funds.
        const ffTakeFraud = Math.min(ffFraud, spentPos);
        ffFraud -= ffTakeFraud;
        ffLegit = Math.max(0, posAfter - ffFraud);

        // LIBR: debits consume legitimate funds before fraud funds; never replenished by later legit inflows.
        const librTakeLegit = Math.min(librLegit, spentPos);
        librLegit -= librTakeLegit;
        const librTakeFraud = spentPos - librTakeLegit;
        librFraud = Math.max(0, librFraud - librTakeFraud);

        // Pro-Rata: proportional deduction across positive pool.
        const totalPool = prFraud + prLegit;
        if (totalPool > 0) {
          const prTakeFraud = Math.min(prFraud, spentPos * (prFraud / totalPool));
          prFraud = Math.max(0, Math.min(posAfter, prFraud - prTakeFraud));
          prLegit = Math.max(0, posAfter - prFraud);
        } else {
          prFraud = 0;
          prLegit = 0;
        }
      }
    }

    const stepValues = {
      fraudFirst: ffFraud,
      libr: librFraud,
      fifo: sumFraudLots(fifoLots),
      lifo: sumFraudLots(lifoLots),
      proRata: prFraud,
    };
    const stepMin = Math.min(...Object.values(stepValues));
    const stepMax = Math.max(...Object.values(stepValues));
    const txId = typeof e.id === 'string' ? e.id : '';
    const dir = isCredit ? 1 : -1;

    bands.push({ t: e.t, balance: runningBalance, min: stepMin, max: stepMax });
    for (const policyName of Object.keys(stepTraces)) {
      stepTraces[policyName].push({
        t: e.t,
        txId,
        amt,
        d: dir,
        fraud: isFraud,
        balance: runningBalance,
        value: stepValues[policyName],
      });
    }
  }

  const policies = {
    fifo: sumFraudLots(fifoLots),
    lifo: sumFraudLots(lifoLots),
    proRata: prFraud,
    libr: librFraud,
    fraudFirst: ffFraud,
  };

  // Compute actual min/max across all 5 policies (preferring fraudFirst for min and libr for max on ties).
  let minPolicy = 'fraudFirst';
  let minVal = policies.fraudFirst;
  for (const name of ['fifo', 'lifo', 'proRata', 'libr']) {
    if (policies[name] < minVal) {
      minVal = policies[name];
      minPolicy = name;
    }
  }

  let maxPolicy = 'libr';
  let maxVal = policies.libr;
  for (const name of ['fifo', 'lifo', 'proRata', 'fraudFirst']) {
    if (policies[name] > maxVal) {
      maxVal = policies[name];
      maxPolicy = name;
    }
  }

  return {
    min: minVal,
    max: maxVal,
    balance: runningBalance,
    bands,
    witnessMin: { policy: minPolicy, amount: minVal, steps: stepTraces[minPolicy] },
    witnessMax: { policy: maxPolicy, amount: maxVal, steps: stepTraces[maxPolicy] },
    policies,
  };
}

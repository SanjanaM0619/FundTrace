// Intervention Engine: Freeze Simulator and Minimum Freeze Set.
// Contracts defined in FUNCTION_CONTRACTS.md Sections 3 and 4.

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

function normalizeTransactions(transactions) {
  if (!Array.isArray(transactions)) {
    throw new TypeError('transactions must be an Array');
  }
  const normalized = [];
  for (const tx of transactions) {
    if (!tx || typeof tx !== 'object') {
      throw new TypeError('Each transaction must be an object');
    }
    if (tx.from === tx.to) {
      continue;
    }
    if (tx.status !== undefined && tx.status !== 'settled') {
      continue;
    }
    const t = Date.parse(tx.timestamp);
    if (!Number.isFinite(t)) {
      throw new Error(`Invalid transaction timestamp: ${String(tx.timestamp)}`);
    }
    if (typeof tx.amount !== 'number' || !Number.isFinite(tx.amount) || tx.amount <= 0) {
      throw new Error(`Invalid transaction amount for ${String(tx.id)}: ${String(tx.amount)}`);
    }
    normalized.push({ ...tx, t });
  }
  normalized.sort((a, b) => a.t - b.t || compareIds(a.id, b.id));
  return normalized;
}

function validateFrozenMap(frozen) {
  if (frozen === undefined || frozen === null) {
    return {};
  }
  if (typeof frozen !== 'object' || Array.isArray(frozen)) {
    throw new TypeError('frozen must be a plain object mapping accountId to epoch ms');
  }
  const clean = {};
  for (const [accId, freezeMs] of Object.entries(frozen)) {
    if (typeof freezeMs !== 'number' || !Number.isFinite(freezeMs)) {
      throw new TypeError(`Invalid freeze timestamp for account ${accId}`);
    }
    clean[accId] = freezeMs;
  }
  return clean;
}

function groupByTimestamp(txs) {
  const buckets = [];
  for (const tx of txs) {
    const last = buckets[buckets.length - 1];
    if (last && last.t === tx.t) {
      last.edges.push(tx);
    } else {
      buckets.push({ t: tx.t, edges: [tx] });
    }
  }
  return buckets;
}

// Tarjan's SCC returning components in topological order (sources before sinks).
function findTopologicalSCCs(edges) {
  const nodes = new Set();
  const adj = new Map();
  for (const e of edges) {
    nodes.add(e.from);
    nodes.add(e.to);
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e.to);
  }

  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const reverseTopo = [];

  function strongConnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) || []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const component = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        component.push(w);
      } while (w !== v);
      reverseTopo.push(component);
    }
  }

  for (const node of [...nodes].sort(compareIds)) {
    if (!indices.has(node)) {
      strongConnect(node);
    }
  }

  return reverseTopo.reverse();
}

function allocateSCC(component, edgesC, extSupply, externalOutTarget, reverseOrder = false) {
  const cSet = new Set(component);
  const sortedEdges = [...edgesC].sort((a, b) =>
    reverseOrder ? compareIds(b.id, a.id) : compareIds(a.id, b.id)
  );
  const outgoingByNode = new Map();
  for (const e of sortedEdges) {
    if (!outgoingByNode.has(e.from)) outgoingByNode.set(e.from, []);
    outgoingByNode.get(e.from).push(e);
  }

  const remCap = new Map(sortedEdges.map((e) => [e.id, e.amount]));
  const fundedEdge = new Map(sortedEdges.map((e) => [e.id, 0]));
  const pool = new Map(component.map((u) => [u, 0]));

  const sources = [...component]
    .filter((u) => (extSupply.get(u) || 0) > 0)
    .sort((a, b) => (reverseOrder ? compareIds(b, a) : compareIds(a, b)));

  for (const src of sources) {
    const usedEdges = new Set();
    const propagate = (u, amt) => {
      let remaining = amt;
      for (const e of outgoingByNode.get(u) || []) {
        if (remaining <= 0) break;
        const cap = remCap.get(e.id);
        if (usedEdges.has(e.id) || cap <= 0) continue;

        const push = Math.min(remaining, cap);
        usedEdges.add(e.id);
        remCap.set(e.id, cap - push);
        fundedEdge.set(e.id, fundedEdge.get(e.id) + push);
        remaining -= push;

        if (cSet.has(e.to)) {
          propagate(e.to, push);
        } else {
          externalOutTarget.set(e.to, (externalOutTarget.get(e.to) || 0) + push);
        }
      }
      if (remaining > 0) {
        pool.set(u, pool.get(u) + remaining);
      }
    };

    propagate(src, extSupply.get(src));
  }

  return { pool, fundedEdge };
}

function computeHistoricalStock(histBuckets, initialStock) {
  const stock = new Map();
  if (initialStock && typeof initialStock === 'object') {
    for (const [accId, val] of Object.entries(initialStock)) {
      if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
        throw new TypeError(`Invalid initial stock for ${accId}`);
      }
      if (val > 0) stock.set(accId, val);
    }
  }

  for (const bucket of histBuckets) {
    const sccs = findTopologicalSCCs(bucket.edges);
    const extIn = new Map();
    const stockAfter = new Map();

    for (const comp of sccs) {
      const cSet = new Set(comp);
      const edgesC = bucket.edges.filter((e) => cSet.has(e.from));

      if (comp.length === 1) {
        const u = comp[0];
        let avail = (stock.get(u) || 0) + (extIn.get(u) || 0);
        const outgoing = [...edgesC].sort((a, b) => compareIds(a.id, b.id));
        for (const e of outgoing) {
          const funded = Math.min(e.amount, avail);
          avail -= funded;
          extIn.set(e.to, (extIn.get(e.to) || 0) + funded);
        }
        stockAfter.set(u, avail);
      } else {
        const extSupply = new Map();
        let eIn = 0;
        for (const u of comp) {
          const val = (stock.get(u) || 0) + (extIn.get(u) || 0);
          extSupply.set(u, val);
          eIn += val;
        }
        if (eIn === 0) {
          for (const u of comp) stockAfter.set(u, 0);
        } else {
          const { pool } = allocateSCC(comp, edgesC, extSupply, extIn, false);
          for (const u of comp) stockAfter.set(u, pool.get(u) || 0);
        }
      }
    }

    for (const [u, val] of stockAfter.entries()) {
      stock.set(u, val);
    }
  }

  return stock;
}

function isComplexAmbiguousSCC(comp, edgesC, extSupply) {
  const cSet = new Set(comp);
  const fundedEntries = comp.filter((u) => (extSupply.get(u) || 0) > 0);
  if (fundedEntries.length === 0) return false;

  const outCounts = new Map();
  const amounts = new Set();
  for (const e of edgesC) {
    outCounts.set(e.from, (outCounts.get(e.from) || 0) + 1);
    amounts.add(e.amount);
  }
  const hasBranching = [...outCounts.values()].some((cnt) => cnt > 1);
  const hasMultipleEntries = fundedEntries.length > 1;
  const hasUnequalAmounts = amounts.size > 1;
  const hasExit = edgesC.some((e) => !cSet.has(e.to));

  if (!hasMultipleEntries && !hasBranching && !hasUnequalAmounts && !hasExit) {
    return false;
  }

  const fwdOut = new Map();
  const revOut = new Map();
  const fwd = allocateSCC(comp, edgesC, extSupply, fwdOut, false);
  const rev = allocateSCC(comp, edgesC, extSupply, revOut, true);

  for (const e of edgesC) {
    if (fwd.fundedEdge.get(e.id) !== rev.fundedEdge.get(e.id)) {
      return true;
    }
  }
  for (const u of comp) {
    if (fwd.pool.get(u) !== rev.pool.get(u)) {
      return true;
    }
  }
  return hasMultipleEntries && (hasBranching || hasUnequalAmounts);
}

function evaluateCandidate(frozenSet, futureBuckets, stock0, reverseOrder = false) {
  const actualStock = new Map(stock0);
  const blockedSupply = new Map();

  for (const bucket of futureBuckets) {
    const extActualIn = new Map();
    const extBlockedIn = new Map();
    const sccs = findTopologicalSCCs(bucket.edges);

    for (const comp of sccs) {
      const cSet = new Set(comp);
      const edgesC = bucket.edges.filter((e) => cSet.has(e.from));

      if (comp.length === 1) {
        const u = comp[0];
        let availActual = (actualStock.get(u) || 0) + (extActualIn.get(u) || 0);
        let availBlocked = (blockedSupply.get(u) || 0) + (extBlockedIn.get(u) || 0);
        const outgoing = [...edgesC].sort((a, b) =>
          reverseOrder ? compareIds(b.id, a.id) : compareIds(a.id, b.id)
        );

        for (const e of outgoing) {
          if (frozenSet.has(e.from)) {
            extBlockedIn.set(e.to, (extBlockedIn.get(e.to) || 0) + e.amount);
            continue;
          }

          const actualFlow = Math.min(e.amount, availActual);
          availActual -= actualFlow;
          if (actualFlow > 0) {
            return { valid: false, ambiguous: false };
          }

          const starved = Math.min(e.amount - actualFlow, availBlocked);
          availBlocked -= starved;
          const unbacked = e.amount - actualFlow - starved;
          if (unbacked > 0) {
            return { valid: false, ambiguous: false };
          }
          extBlockedIn.set(e.to, (extBlockedIn.get(e.to) || 0) + starved);
        }

        actualStock.set(u, availActual);
        blockedSupply.set(u, availBlocked);
      } else {
        const unblockedEdges = edgesC.filter((e) => !frozenSet.has(e.from));
        let actualSum = 0;
        let blockedSum = 0;
        const actualExt = new Map();
        const blockedExt = new Map();

        for (const u of comp) {
          const aVal = (actualStock.get(u) || 0) + (extActualIn.get(u) || 0);
          actualExt.set(u, aVal);
          actualSum += aVal;

          const bVal = (blockedSupply.get(u) || 0) + (extBlockedIn.get(u) || 0);
          blockedExt.set(u, bVal);
          blockedSum += bVal;
        }

        if (unblockedEdges.length === 0) {
          // All outbound edges in this SCC are directly frozen; push blocked exits outward.
          for (const e of edgesC) {
            if (!cSet.has(e.to)) {
              extBlockedIn.set(e.to, (extBlockedIn.get(e.to) || 0) + e.amount);
            }
          }
          continue;
        }

        if (actualSum > 0) {
          // Check whether any unblocked edge in C moves real fraud stock
          const unfrozenActual = new Map(comp.map((u) => [u, frozenSet.has(u) ? 0 : actualExt.get(u)]));
          const { fundedEdge } = allocateSCC(comp, unblockedEdges, unfrozenActual, new Map(), reverseOrder);
          for (const e of unblockedEdges) {
            if ((fundedEdge.get(e.id) || 0) > 0) {
              return { valid: false, ambiguous: false };
            }
          }
        }

        if (blockedSum === 0) {
          // Zero-funded simultaneous cycle: internal cycle edges cannot starve other edges in C.
          return { valid: false, ambiguous: false };
        }

        if (isComplexAmbiguousSCC(comp, edgesC, blockedExt)) {
          return {
            valid: false,
            ambiguous: true,
            reason: `Ambiguous simultaneous SCC at ${new Date(bucket.t).toISOString()} involving [${[...comp].sort(compareIds).join(', ')}]`,
          };
        }

        // Propagate blocked supply across C (blocked frozen edges also starve their targets)
        const supplyForC = new Map(blockedExt);
        const { pool, fundedEdge } = allocateSCC(comp, unblockedEdges, supplyForC, extBlockedIn, reverseOrder);
        for (const e of edgesC) {
          if (frozenSet.has(e.from)) {
            if (!cSet.has(e.to)) {
              extBlockedIn.set(e.to, (extBlockedIn.get(e.to) || 0) + e.amount);
            }
            continue;
          }
          if ((fundedEdge.get(e.id) || 0) < e.amount) {
            return { valid: false, ambiguous: false };
          }
        }
        for (const u of comp) {
          blockedSupply.set(u, pool.get(u) || 0);
        }
      }
    }
  }

  return { valid: true, ambiguous: false };
}

function checkSetValidity(frozenSet, futureBuckets, stock0) {
  const fwd = evaluateCandidate(frozenSet, futureBuckets, stock0, false);
  if (fwd.ambiguous) return fwd;
  const rev = evaluateCandidate(frozenSet, futureBuckets, stock0, true);
  if (rev.ambiguous) return rev;
  if (fwd.valid !== rev.valid) {
    return {
      valid: false,
      ambiguous: true,
      reason: 'Simultaneous SCC validity depends on edge tie-break ordering',
    };
  }
  return fwd;
}

/**
 * Simulate debit-only freezes at specified epoch-ms timestamps without cascading.
 *
 * @param {Array<object>} transactions
 * @param {Set<string>|Array<string>} trailIds
 * @param {Record<string, number>} frozen
 * @returns {{ saved: number, inFlight: number, wronglyBlocked: number }}
 */
export function freezeAt(transactions, trailIds, frozen) {
  const trailSet = normalizeTrailIds(trailIds);
  const txs = normalizeTransactions(transactions);
  const freezeMap = validateFrozenMap(frozen);

  let saved = 0;
  let wronglyBlocked = 0;

  for (const tx of txs) {
    if (Object.prototype.hasOwnProperty.call(freezeMap, tx.from) && tx.t >= freezeMap[tx.from]) {
      if (trailSet.has(tx.id)) {
        saved += tx.amount;
      } else {
        wronglyBlocked += tx.amount;
      }
    }
  }

  return { saved, inFlight: 0, wronglyBlocked };
}

/**
 * Find the minimum-cardinality set of accounts to freeze at nowMs to intercept
 * all eligible future trail transfers under chronological historical stock and SCC rules.
 *
 * @param {Array<object>} transactions
 * @param {Set<string>|Array<string>} trailIds
 * @param {number} nowMs
 * @returns {{ accounts: string[], cutValue: number, unsupported: boolean, reason: string|null }}
 */
export function minFreezeSet(transactions, trailIds, nowMs) {
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
    throw new TypeError('nowMs must be a finite epoch millisecond number');
  }
  const initialStock = arguments.length > 3 && arguments[3] !== undefined ? arguments[3] : undefined;

  const trailSet = normalizeTrailIds(trailIds);
  const allTxs = normalizeTransactions(transactions);
  const trailTxs = allTxs.filter((tx) => trailSet.has(tx.id));

  const histTxs = trailTxs.filter((tx) => tx.t < nowMs);
  const futureTxs = trailTxs.filter((tx) => tx.t >= nowMs);
  const histBuckets = groupByTimestamp(histTxs);
  const futureBuckets = groupByTimestamp(futureTxs);

  const stock0 = computeHistoricalStock(histBuckets, initialStock);

  if (futureTxs.length === 0) {
    return { accounts: [], cutValue: 0, unsupported: false, reason: null };
  }

  const totalFutureTrailVolume = futureTxs.reduce((sum, tx) => sum + tx.amount, 0);

  // Check if any non-trivial future bucket has an ambiguous unfrozen SCC upfront
  const unfrozenBaseline = checkSetValidity(new Set(), futureBuckets, stock0);
  if (unfrozenBaseline.ambiguous) {
    return { accounts: [], cutValue: 0, unsupported: true, reason: unfrozenBaseline.reason };
  }

  const nonTrailFutureOut = new Map();
  for (const tx of allTxs) {
    if (!trailSet.has(tx.id) && tx.t >= nowMs) {
      nonTrailFutureOut.set(tx.from, (nonTrailFutureOut.get(tx.from) || 0) + tx.amount);
    }
  }

  const futureSenders = [...new Set(futureTxs.map((tx) => tx.from))].sort(compareIds);

  // Mandatory senders: accounts with zero incoming trail capacity prior to or at an outgoing edge,
  // or accounts holding positive stock0 with future outgoing trail edges.
  const allTrailReceivers = new Set(trailTxs.map((tx) => tx.to));
  const mandatory = new Set();
  for (const u of futureSenders) {
    if ((stock0.get(u) || 0) > 0 || !allTrailReceivers.has(u)) {
      mandatory.add(u);
    }
  }

  const optional = futureSenders.filter((u) => !mandatory.has(u));
  const mandatoryList = [...mandatory].sort(compareIds);

  // Quick check: if mandatory alone is valid, it is strictly minimum cardinality
  const baseCheck = checkSetValidity(mandatory, futureBuckets, stock0);
  if (baseCheck.ambiguous) {
    return { accounts: [], cutValue: 0, unsupported: true, reason: baseCheck.reason };
  }
  if (baseCheck.valid) {
    return {
      accounts: mandatoryList,
      cutValue: totalFutureTrailVolume,
      unsupported: false,
      reason: null,
    };
  }

  // Exact cardinality-ordered search over remaining optional senders
  for (let extra = 1; extra <= optional.length; extra += 1) {
    const validSets = [];

    const search = (startIdx, chosen) => {
      if (chosen.length === extra) {
        const candidateSet = new Set([...mandatoryList, ...chosen]);
        const res = checkSetValidity(candidateSet, futureBuckets, stock0);
        if (res.ambiguous) {
          return res;
        }
        if (res.valid) {
          const accounts = [...candidateSet].sort(compareIds);
          const wrongly = accounts.reduce((s, id) => s + (nonTrailFutureOut.get(id) || 0), 0);
          validSets.push({ accounts, wrongly });
        }
        return null;
      }

      for (let i = startIdx; i <= optional.length - (extra - chosen.length); i += 1) {
        chosen.push(optional[i]);
        const err = search(i + 1, chosen);
        chosen.pop();
        if (err) return err;
      }
      return null;
    };

    const ambiguousErr = search(0, []);
    if (ambiguousErr) {
      return { accounts: [], cutValue: 0, unsupported: true, reason: ambiguousErr.reason };
    }

    if (validSets.length > 0) {
      validSets.sort((a, b) => {
        if (a.wrongly !== b.wrongly) return a.wrongly - b.wrongly;
        return compareIds(a.accounts.join(','), b.accounts.join(','));
      });
      return {
        accounts: validSets[0].accounts,
        cutValue: totalFutureTrailVolume,
        unsupported: false,
        reason: null,
      };
    }
  }

  return {
    accounts: futureSenders,
    cutValue: totalFutureTrailVolume,
    unsupported: false,
    reason: null,
  };
}

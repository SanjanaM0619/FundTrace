// Shared temporal graph module (pure JS ESM, dependency-free).
// Implements FUNCTION_CONTRACTS.md §1 without altering src/detect.js.

function normalizeTrailIds(trailIds) {
  if (trailIds == null) return new Set();
  if (trailIds instanceof Set) return trailIds;
  if (Array.isArray(trailIds)) return new Set(trailIds);
  throw new TypeError('buildTimeGraph: trailIds must be a Set or Array.');
}

function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Build the shared account-time flow graph from settled non-self transactions.
 *
 * @param {Array<object>} transactions
 * @param {Set<string>|Array<string>} trailIds
 * @returns {{ nodes: Array<object>, edges: Array<object> }}
 */
export function buildTimeGraph(transactions, trailIds) {
  const raw = transactions == null ? [] : transactions;
  if (!Array.isArray(raw)) {
    throw new TypeError('buildTimeGraph: transactions must be an array.');
  }
  const trailSet = normalizeTrailIds(trailIds);

  const valid = [];
  for (const tx of raw) {
    if (!tx || typeof tx !== 'object') {
      throw new TypeError('buildTimeGraph: each transaction must be an object.');
    }
    if (typeof tx.id !== 'string' || !tx.id) {
      throw new Error('buildTimeGraph: transaction is missing a valid string id.');
    }
    if (typeof tx.from !== 'string' || !tx.from || typeof tx.to !== 'string' || !tx.to) {
      throw new Error(`buildTimeGraph: transaction ${tx.id} has invalid endpoints.`);
    }
    const t = Date.parse(tx.timestamp);
    if (Number.isNaN(t)) {
      throw new Error(`buildTimeGraph: transaction ${tx.id} has invalid timestamp "${tx.timestamp}".`);
    }
    if (typeof tx.amount !== 'number' || !Number.isFinite(tx.amount) || tx.amount <= 0) {
      throw new Error(`buildTimeGraph: transaction ${tx.id} has invalid amount ${tx.amount}.`);
    }
    if (tx.status !== undefined && tx.status !== 'settled') continue;
    if (tx.from === tx.to) continue;

    valid.push({
      id: tx.id,
      from: tx.from,
      to: tx.to,
      t,
      amount: tx.amount,
      channel: typeof tx.channel === 'string' ? tx.channel : '',
      fraud: trailSet.has(tx.id),
    });
  }

  valid.sort((a, b) => a.t - b.t || cmpStr(a.id, b.id));

  const nodeMap = new Map();
  const timesByAccount = new Map();

  function ensureNode(accountId, t) {
    const id = `${accountId}@${t}`;
    let node = nodeMap.get(id);
    if (!node) {
      node = {
        id,
        accountId,
        t,
        inflow: 0,
        outflow: 0,
        fraudInflow: 0,
        fraudOutflow: 0,
      };
      nodeMap.set(id, node);
      let times = timesByAccount.get(accountId);
      if (!times) {
        times = new Set();
        timesByAccount.set(accountId, times);
      }
      times.add(t);
    }
    return node;
  }

  const edges = [];

  for (const tx of valid) {
    const srcNode = ensureNode(tx.from, tx.t);
    const dstNode = ensureNode(tx.to, tx.t);

    srcNode.outflow += tx.amount;
    dstNode.inflow += tx.amount;
    if (tx.fraud) {
      srcNode.fraudOutflow += tx.amount;
      dstNode.fraudInflow += tx.amount;
    }

    edges.push({
      id: tx.id,
      kind: 'transfer',
      txId: tx.id,
      source: srcNode.id,
      target: dstNode.id,
      from: tx.from,
      to: tx.to,
      t: tx.t,
      amount: tx.amount,
      capacity: tx.amount,
      channel: tx.channel,
      fraud: tx.fraud,
    });
  }

  for (const [accountId, timeSet] of timesByAccount.entries()) {
    const sortedTimes = [...timeSet].sort((a, b) => a - b);
    for (let i = 0; i < sortedTimes.length - 1; i++) {
      const t = sortedTimes[i];
      const tNext = sortedTimes[i + 1];
      edges.push({
        id: `carry:${accountId}:${t}->${tNext}`,
        kind: 'carry',
        txId: null,
        source: `${accountId}@${t}`,
        target: `${accountId}@${tNext}`,
        from: accountId,
        to: accountId,
        t,
        tNext,
        amount: null,
        capacity: Infinity,
        fraud: false,
      });
    }
  }

  const nodes = [...nodeMap.values()].sort(
    (a, b) => a.t - b.t || cmpStr(a.accountId, b.accountId),
  );
  edges.sort(
    (a, b) =>
      a.t - b.t ||
      (a.kind === b.kind ? 0 : a.kind === 'transfer' ? -1 : 1) ||
      cmpStr(a.id, b.id),
  );

  return { nodes, edges };
}

export const INVESTIGATION_CATEGORIES = [
  'Rapid fan-out',
  'Layering chain',
  'Circular transfers',
  'Structuring',
  'Sudden large transfer'
];

export const ALL_INVESTIGATION_CATEGORIES = 'ALL';

function normalizeReasons(reasons = []) {
  return (Array.isArray(reasons) ? reasons : [])
    .filter(Boolean)
    .map((r) => String(r).toLowerCase());
}

function getFindingEvidenceTransactions(itemOrFinding, transactions = []) {
  const finding = itemOrFinding?.finding || itemOrFinding || {};
  const txList = Array.isArray(transactions) ? transactions : [];
  const settled = txList.filter((tx) => (tx.status || 'settled') === 'settled' && tx.from !== tx.to);
  const evidenceIds = new Set([
    ...(Array.isArray(finding.evidenceTxIds) ? finding.evidenceTxIds : []),
    ...(Array.isArray(finding.txIds) ? finding.txIds : []),
    ...(Array.isArray(itemOrFinding?.evidenceTxIds) ? itemOrFinding.evidenceTxIds : [])
  ]);
  if (evidenceIds.size > 0) {
    const matched = settled.filter((tx) => evidenceIds.has(tx.txId || tx.id));
    if (matched.length > 0) return matched;
  }

  const accounts = new Set([
    ...(finding.accountId ? [finding.accountId] : []),
    ...(finding.account ? [finding.account] : []),
    ...(itemOrFinding?.accountId ? [itemOrFinding.accountId] : []),
    ...(Array.isArray(finding.relatedAccountIds) ? finding.relatedAccountIds : []),
    ...(Array.isArray(finding.accounts) ? finding.accounts : [])
  ]);
  if (accounts.size === 0) return [];
  return settled.filter((tx) => accounts.has(tx.from) || accounts.has(tx.to));
}

function hasDirectedCycle(edges = [], txs = []) {
  const adj = new Map();
  const pushEdge = (u, v) => {
    if (!u || !v || u === v) return;
    if (!adj.has(u)) adj.set(u, new Set());
    adj.get(u).add(v);
  };
  for (const edge of Array.isArray(edges) ? edges : []) {
    pushEdge(edge?.from, edge?.to);
  }
  for (const tx of txs) {
    pushEdge(tx.from, tx.to);
  }

  const state = new Map();
  const dfs = (node) => {
    state.set(node, 1);
    for (const next of adj.get(node) || []) {
      const s = state.get(next);
      if (s === 1) return true;
      if (!s && dfs(next)) return true;
    }
    state.set(node, 2);
    return false;
  };
  for (const node of adj.keys()) {
    if (!state.get(node) && dfs(node)) return true;
  }
  return false;
}

function hasMultiHopChain(edges = [], txs = []) {
  const out = new Map();
  const add = (u, v) => {
    if (!u || !v || u === v) return;
    if (!out.has(u)) out.set(u, new Set());
    out.get(u).add(v);
  };
  for (const edge of Array.isArray(edges) ? edges : []) {
    add(edge?.from, edge?.to);
  }
  for (const tx of txs) {
    add(tx.from, tx.to);
  }
  for (const [start, neighbors] of out.entries()) {
    for (const mid of neighbors) {
      const nexts = out.get(mid);
      if (nexts && [...nexts].some((end) => end !== start && end !== mid)) {
        return true;
      }
    }
  }
  return false;
}

function hasRapidFanOut(txs = []) {
  const bySender = new Map();
  for (const tx of txs) {
    if (!tx.from || !tx.to || tx.from === tx.to) continue;
    if (!bySender.has(tx.from)) bySender.set(tx.from, []);
    bySender.get(tx.from).push(tx);
  }
  const RAPID_WINDOW_MS = 60 * 60 * 1000;
  for (const list of bySender.values()) {
    const sorted = [...list].sort(
      (a, b) => new Date(a.timestamp || 0).getTime() - new Date(b.timestamp || 0).getTime()
    );
    for (let i = 0; i < sorted.length; i += 1) {
      const t0 = new Date(sorted[i].timestamp || 0).getTime();
      const recipients = new Set();
      let count = 0;
      for (let j = i; j < sorted.length; j += 1) {
        const tj = new Date(sorted[j].timestamp || 0).getTime();
        if (tj - t0 <= RAPID_WINDOW_MS) {
          recipients.add(sorted[j].to);
          count += 1;
        }
      }
      if (recipients.size >= 2 && count >= 2) {
        return true;
      }
    }
  }
  return false;
}

function hasStructuringEvidence(txs = []) {
  const nearThreshold = txs.filter((tx) => {
    const amt = Number(tx.amount || 0);
    return amt >= 40000 && amt < 50000;
  });
  return nearThreshold.length >= 2;
}

function hasSuddenLargeTransferEvidence(txs = []) {
  return txs.some((tx) => Number(tx.amount || 0) >= 50000);
}

/**
 * Derive applicable investigation categories strictly from existing case reasons
 * and actual settled transaction / graph evidence (no fabricated cases).
 */
export function classifyFindingCategories(itemOrFinding, transactions = []) {
  if (!itemOrFinding) return [];
  const finding = itemOrFinding?.finding || itemOrFinding;
  const combinedReasons = [
    ...(Array.isArray(itemOrFinding?.reasons) ? itemOrFinding.reasons : []),
    ...(Array.isArray(finding?.reasons) ? finding.reasons : []),
    ...(finding?.rule ? [finding.rule] : [])
  ];
  const reasons = normalizeReasons(combinedReasons);
  const evidenceTxs = getFindingEvidenceTransactions(itemOrFinding, transactions);
  const graphEdges = Array.isArray(finding?.graphEdges) ? finding.graphEdges : [];
  const categories = new Set();

  if (
    reasons.some((r) => r.includes('fan-out') || r.includes('fan out')) ||
    hasRapidFanOut(evidenceTxs)
  ) {
    categories.add('Rapid fan-out');
  }

  if (
    reasons.some(
      (r) => r.includes('hop speed') || r.includes('pass-through') || r.includes('layering')
    ) ||
    hasMultiHopChain(graphEdges, evidenceTxs)
  ) {
    categories.add('Layering chain');
  }

  if (
    reasons.some((r) => r.includes('cycle')) ||
    hasDirectedCycle(graphEdges, evidenceTxs)
  ) {
    categories.add('Circular transfers');
  }

  if (
    reasons.some((r) => r.includes('structuring') || r.includes('smurfing')) ||
    hasStructuringEvidence(evidenceTxs)
  ) {
    categories.add('Structuring');
  }

  if (
    reasons.some((r) => r.includes('dormant spike') || r.includes('sudden large')) ||
    hasSuddenLargeTransferEvidence(evidenceTxs)
  ) {
    categories.add('Sudden large transfer');
  }

  return INVESTIGATION_CATEGORIES.filter((cat) => categories.has(cat));
}

export function matchesInvestigationCategory(itemOrFinding, selectedCategory, transactions = []) {
  if (!selectedCategory || selectedCategory === ALL_INVESTIGATION_CATEGORIES) {
    return true;
  }
  return classifyFindingCategories(itemOrFinding, transactions).includes(selectedCategory);
}

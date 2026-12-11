/**
 * Builds chronologically ordered money-trail steps for Pause & Replay playback.
 */
export function buildTrailSteps({ edges = [], transactions = [], mode = 'case' }) {
  const txMap = new Map(transactions.map((t) => [t.txId, t]));

  const rawSteps =
    mode === 'ledger'
      ? transactions.map((tx, idx) => ({
          id: `L-${tx.txId || idx}`,
          txId: tx.txId,
          source: tx.from,
          target: tx.to,
          amount: Number(tx.amount || 0),
          channel: tx.channel || 'TRANSFER',
          timestamp: tx.timestamp,
          note: tx.note || ''
        }))
      : edges.map((e, idx) => {
          const tx = txMap.get(e.txId);
          return {
            id: e.id || `E-${e.txId || idx}`,
            txId: e.txId,
            source: e.source || tx?.from,
            target: e.target || tx?.to,
            amount: Number(e.amount ?? tx?.amount ?? 0),
            channel: e.channel || tx?.channel || 'TRANSFER',
            timestamp: e.timestamp || tx?.timestamp || '',
            note: tx?.note || ''
          };
        });

  return [...rawSteps].sort((a, b) => {
    const tA = Date.parse(a.timestamp || '') || 0;
    const tB = Date.parse(b.timestamp || '') || 0;
    if (tA !== tB) return tA - tB;
    return String(a.txId || '').localeCompare(String(b.txId || ''));
  });
}

/**
 * Computes next replay state step cleanly without exceeding bounds.
 */
export function getNextReplayStep(currentStep, totalSteps) {
  if (totalSteps <= 0) return -1;
  if (currentStep < 0) return 0;
  if (currentStep >= totalSteps - 1) return totalSteps - 1;
  return currentStep + 1;
}

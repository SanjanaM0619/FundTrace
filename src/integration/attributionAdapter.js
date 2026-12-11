import attributionData from '../../sample_data/attribution_results.json';

let injectedAttributionEngine = null;

/**
 * Allows final integration to inject Person 1's attribution & min-freeze engine.
 * fn(caseId, accounts, transactions) => { envelope, minFreezeSet }
 */
export function registerAttributionEngine(fn) {
  injectedAttributionEngine = typeof fn === 'function' ? fn : null;
}

/**
 * Returns the Attribution Envelope matching contract:
 * { min, max, balance, bands: { provable, contested, unlinked }, witnessMin, witnessMax, policies }
 */
export function getAttributionEnvelope(caseId, accounts = [], transactions = [], finding = null) {
  if (injectedAttributionEngine) {
    return injectedAttributionEngine(caseId, accounts, transactions)?.envelope;
  }

  const preset = attributionData.envelopes[caseId];
  if (preset) {
    return preset;
  }

  // Fallback mock envelope for live/newly created demo cases so Evidence View stays consistent
  const targetAccount = accounts.find((a) => a.accountId === finding?.accountId);
  const balance = targetAccount ? targetAccount.balance : 100000;
  const evTxs = (finding?.evidenceTxIds || [])
    .map((id) => transactions.find((t) => t.txId === id))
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
    witnessMin: evTxs.slice(0, 1).map((t) => t.txId),
    witnessMax: evTxs.map((t) => t.txId),
    policies: ['Mock envelope placeholder for live transfer case']
  };
}

/**
 * Returns the Minimum Freeze Set matching contract:
 * { accounts, cutValue }
 */
export function getMinimumFreezeSet(caseId, accounts = [], transactions = [], finding = null) {
  if (injectedAttributionEngine) {
    return injectedAttributionEngine(caseId, accounts, transactions)?.minFreezeSet;
  }

  const preset = attributionData.minFreezeSets[caseId];
  if (preset) {
    return preset;
  }

  const envelope = getAttributionEnvelope(caseId, accounts, transactions, finding);
  return {
    accounts: finding?.accountId ? [finding.accountId] : [],
    cutValue: envelope.max
  };
}

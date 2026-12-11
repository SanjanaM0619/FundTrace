/**
 * S1 – Hash-Chained Audit Log (SHA-256)
 * Records investigator and system actions with tamper-evident SHA-256 chaining.
 */

export async function sha256Hex(message) {
  const encoder = new TextEncoder();
  const data = encoder.encode(message);
  if (!globalThis.crypto?.subtle) {
    throw new Error('Web Crypto subtle.digest is required for SHA-256 audit log hashing.');
  }
  const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function buildCanonicalAuditPayload({
  seq,
  eventId,
  timestamp,
  actor,
  action,
  targetId,
  details,
  prevHash
}) {
  return JSON.stringify({
    seq,
    eventId,
    timestamp,
    actor,
    action,
    targetId: targetId ?? null,
    details: details ?? null,
    prevHash
  });
}

export async function createAuditEntry({
  previousEntries = [],
  timestamp,
  actor = 'INV-DEMO-01',
  action,
  targetId = null,
  details = null
}) {
  const seq = previousEntries.length + 1;
  const eventId = `AUD-${String(seq).padStart(4, '0')}`;
  const prevEntry = previousEntries[previousEntries.length - 1];
  const prevHash = prevEntry ? prevEntry.currentHash : 'GENESIS';

  const payload = buildCanonicalAuditPayload({
    seq,
    eventId,
    timestamp,
    actor,
    action,
    targetId,
    details,
    prevHash
  });

  const currentHash = await sha256Hex(payload);

  return {
    seq,
    eventId,
    timestamp,
    actor,
    action,
    targetId,
    details,
    prevHash,
    currentHash
  };
}

/**
 * Verifies integrity of the entire hash-chained audit log.
 * Detects modified fields, missing entries (head/middle/tail), and reordered entries.
 */
export async function verifyAuditLog(entries = [], options = {}) {
  const issues = [];

  if (!Array.isArray(entries)) {
    return {
      valid: false,
      totalEntries: 0,
      issues: [{ index: -1, eventId: null, type: 'INVALID_LOG', message: 'Audit log is not an array.' }]
    };
  }

  if (typeof options.expectedCount === 'number' && entries.length !== options.expectedCount) {
    issues.push({
      index: entries.length,
      eventId: null,
      type: 'MISSING_ENTRIES',
      message: `Expected ${options.expectedCount} entries but found ${entries.length}.`
    });
  }

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const expectedPrevHash = i === 0 ? 'GENESIS' : entries[i - 1].currentHash;
    const expectedSeq = i + 1;

    if (entry.seq !== expectedSeq) {
      issues.push({
        index: i,
        eventId: entry.eventId,
        type: 'SEQUENCE_MISMATCH',
        message: `Entry ${entry.eventId || i} has sequence ${entry.seq}; expected ${expectedSeq} (possible missing or reordered entry).`
      });
    }

    if (entry.prevHash !== expectedPrevHash) {
      issues.push({
        index: i,
        eventId: entry.eventId,
        type: 'CHAIN_BREAK',
        message: `Previous hash mismatch at ${entry.eventId || i} (possible missing, inserted, or reordered entry).`
      });
    }

    const canonical = buildCanonicalAuditPayload({
      seq: entry.seq,
      eventId: entry.eventId,
      timestamp: entry.timestamp,
      actor: entry.actor,
      action: entry.action,
      targetId: entry.targetId,
      details: entry.details,
      prevHash: entry.prevHash
    });
    const recomputedHash = await sha256Hex(canonical);

    if (entry.currentHash !== recomputedHash) {
      issues.push({
        index: i,
        eventId: entry.eventId,
        type: 'HASH_TAMPERED',
        message: `SHA-256 digest mismatch at ${entry.eventId || i} (entry content modified).`
      });
    }
  }

  return {
    valid: issues.length === 0,
    totalEntries: entries.length,
    verifiedAt: new Date().toISOString(),
    issues
  };
}

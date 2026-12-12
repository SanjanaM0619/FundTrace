/**
 * Phase 2 — Proportional Decision Storage (Pure ESM, UI-Independent)
 *
 * Dedicated, versioned storage layer for advisory proportional investigation
 * decisions produced from Friend 1's proportional-hold engine integration.
 *
 * Isolation guarantee:
 * - Stored in its own dedicated localStorage namespace key
 *   ('fundtrace_proportionate_decisions_v1'), separate from FundTrace's active
 *   bank/freeze store ('f4_fund_trail_bank_store_v2').
 * - Strictly advisory metadata only: never imports, mutates, or invokes
 *   applyEngineFreeze, frozenAccounts, simulatedHolds, submitTransfer, or detect().
 */

export const PROPORTIONATE_DECISION_STORAGE_KEY = 'fundtrace_proportionate_decisions_v1';
export const PROPORTIONATE_DECISION_SCHEMA_VERSION = 1;
export const ADVISORY_DECISION_CATEGORY = 'PROPORTIONATE_INVESTIGATION_ADVISORY';

export const VALID_DECISION_ACTIONS = Object.freeze([
  'PROPORTIONATE_HOLD_CONFIRMED',
  'LOWER_HOLD_TO_PROVABLE',
  'ADVISORY_FULL_HOLD_OVERRIDE'
]);

const REASON_REQUIRED_ACTIONS = new Set([
  'LOWER_HOLD_TO_PROVABLE',
  'ADVISORY_FULL_HOLD_OVERRIDE'
]);

function roundMoney(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deepClone(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepClone(item));
  }
  const copy = {};
  for (const [k, v] of Object.entries(value)) {
    copy[k] = deepClone(v);
  }
  return copy;
}

const STRICT_ISO_8601_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(Z|([+-])(\d{2}):(\d{2}))$/;

function isValidIdentifier(value) {
  return typeof value === 'string' && value.trim().length > 0 && !/\s/.test(value.trim());
}

function isStrictAccountId(value) {
  return typeof value === 'string' && value.length > 0 && value.trim() === value && !/\s/.test(value);
}

function parseStrictIsoTimestamp(value) {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    return null;
  }
  const match = STRICT_ISO_8601_RE.exec(value);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const tzSign = match[8];
  const tzHour = match[9] !== undefined ? Number(match[9]) : 0;
  const tzMinute = match[10] !== undefined ? Number(match[10]) : 0;

  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  if (tzSign && (tzHour > 23 || tzMinute > 59)) {
    return null;
  }

  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() + 1 !== month ||
    calendarCheck.getUTCDate() !== day
  ) {
    return null;
  }

  const parsedMs = Date.parse(value);
  if (!Number.isFinite(parsedMs)) {
    return null;
  }
  return new Date(parsedMs).toISOString();
}

function normalizeEvidenceTxIds(rawIds) {
  if (!Array.isArray(rawIds)) {
    return { ok: false, ids: [], error: 'evidenceTxIds must be an array of transaction IDs.' };
  }
  const seen = new Set();
  const normalized = [];
  for (let i = 0; i < rawIds.length; i += 1) {
    const raw = rawIds[i];
    if (!isValidIdentifier(raw)) {
      return {
        ok: false,
        ids: [],
        error: `evidenceTxIds[${i}] must be a non-empty transaction ID without whitespace.`
      };
    }
    const clean = raw.trim();
    if (!seen.has(clean)) {
      seen.add(clean);
      normalized.push(clean);
    }
  }
  return { ok: true, ids: normalized, error: null };
}

function buildInvestigationSnapshot(investigation) {
  if (!isPlainObject(investigation)) {
    return null;
  }
  const snapshot = {};
  if (isPlainObject(investigation.holdSummary)) {
    snapshot.holdSummary = deepClone(investigation.holdSummary);
  }
  if (isPlainObject(investigation.policies)) {
    snapshot.policies = deepClone(investigation.policies);
  }
  if (Array.isArray(investigation.seedTxIds)) {
    snapshot.seedTxIds = investigation.seedTxIds.map((id) => String(id).trim());
  }
  if (Array.isArray(investigation.leads)) {
    snapshot.leadsCount = investigation.leads.length;
  } else if (typeof investigation.leadsCount === 'number' && Number.isFinite(investigation.leadsCount)) {
    snapshot.leadsCount = investigation.leadsCount;
  }
  if (Array.isArray(investigation.ledgerSteps)) {
    snapshot.ledgerStepsCount = investigation.ledgerSteps.length;
  } else if (typeof investigation.ledgerStepsCount === 'number' && Number.isFinite(investigation.ledgerStepsCount)) {
    snapshot.ledgerStepsCount = investigation.ledgerStepsCount;
  }
  if (typeof investigation.derivedOpeningBalance === 'number' && Number.isFinite(investigation.derivedOpeningBalance)) {
    snapshot.derivedOpeningBalance = investigation.derivedOpeningBalance;
  }
  if (typeof investigation.separabilityHint === 'string') {
    snapshot.separabilityHint = investigation.separabilityHint;
  }
  return Object.keys(snapshot).length > 0 ? snapshot : null;
}

/**
 * Validates and normalizes an incoming proportional investigation decision payload.
 *
 * Required logical fields:
 * - accountId: non-empty string without whitespace (matching FundTrace account IDs)
 * - decisionKind (or action alias): one of VALID_DECISION_ACTIONS
 * - provable & hold (supplied directly or via investigation.holdSummary): finite numbers >= 0, hold >= provable
 * - evidenceTxIds (or investigation.seedTxIds): array of valid transaction ID strings
 * - reason: string; required non-empty for LOWER_HOLD_TO_PROVABLE and ADVISORY_FULL_HOLD_OVERRIDE
 * - createdAt (optional on input; auto-assigned monotonically when storing): valid ISO date string if supplied
 *
 * @param {object} input
 * @returns {{ valid: boolean, errors: string[], sanitized: object | null }}
 */
export function validateDecisionRecord(input) {
  const errors = [];

  if (!isPlainObject(input)) {
    return {
      valid: false,
      errors: ['Decision record must be a plain object.'],
      sanitized: null
    };
  }

  if (input.advisoryOnly === false || input.enforcesFreeze === true) {
    errors.push('Proportional decisions are advisory-only and cannot enforce freezes.');
  }

  if (!isStrictAccountId(input.accountId)) {
    errors.push('accountId must be a non-empty string without leading, trailing, or internal whitespace.');
  }
  const accountId = isStrictAccountId(input.accountId) ? input.accountId : '';

  const rawAction = input.decisionKind !== undefined ? input.decisionKind : input.action;
  if (typeof rawAction !== 'string' || !VALID_DECISION_ACTIONS.includes(rawAction)) {
    errors.push(
      `decisionKind must be one of: ${VALID_DECISION_ACTIONS.join(', ')}.`
    );
  }
  const decisionKind = typeof rawAction === 'string' ? rawAction : '';

  if (input.reason !== undefined && input.reason !== null && typeof input.reason !== 'string') {
    errors.push('reason must be a string when provided.');
  }
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (REASON_REQUIRED_ACTIONS.has(decisionKind) && reason.length === 0) {
    errors.push(`reason is required when decisionKind is ${decisionKind}.`);
  }

  let actor = 'INVESTIGATOR';
  if (input.actor !== undefined) {
    if (typeof input.actor !== 'string' || input.actor.trim().length === 0) {
      errors.push('actor must be a non-empty string when provided.');
    } else {
      actor = input.actor.trim();
    }
  }

  let createdAt = null;
  if (input.createdAt !== undefined) {
    const strictIso = parseStrictIsoTimestamp(input.createdAt);
    if (!strictIso) {
      errors.push('createdAt must be a valid strict ISO-8601 timestamp string (YYYY-MM-DDTHH:mm:ss[.sss]Z or ±HH:MM).');
    } else {
      createdAt = strictIso;
    }
  }

  const investigation = input.investigation ?? input.investigationResult ?? input.investigationSnapshot ?? null;
  if (investigation !== null && !isPlainObject(investigation)) {
    errors.push('investigation must be a plain object when provided.');
  }
  if (isPlainObject(investigation)) {
    if (investigation.accountId !== undefined) {
      if (!isStrictAccountId(investigation.accountId)) {
        errors.push('investigation.accountId must be a valid non-empty string without whitespace when provided.');
      } else if (accountId && investigation.accountId !== accountId) {
        errors.push(
          `investigation.accountId (${investigation.accountId}) does not match accountId (${accountId}).`
        );
      }
    }
    if (investigation.accountMeta !== undefined) {
      if (!isPlainObject(investigation.accountMeta)) {
        errors.push('investigation.accountMeta must be a plain object when provided.');
      } else {
        const metaAccountId = investigation.accountMeta.accountId;
        const metaId = investigation.accountMeta.id;
        if (metaAccountId !== undefined) {
          if (!isStrictAccountId(metaAccountId) || (accountId && metaAccountId !== accountId)) {
            errors.push('investigation.accountMeta.accountId must be a valid identifier matching accountId.');
          }
        }
        if (metaId !== undefined) {
          if (!isStrictAccountId(metaId) || (accountId && metaId !== accountId)) {
            errors.push('investigation.accountMeta.id must be a valid identifier matching accountId.');
          }
        }
      }
    }
  }

  const rawEvidenceSource =
    input.evidenceTxIds !== undefined
      ? input.evidenceTxIds
      : isPlainObject(investigation) && Array.isArray(investigation.seedTxIds)
        ? investigation.seedTxIds
        : null;

  let evidenceTxIds = [];
  if (rawEvidenceSource === null) {
    errors.push('evidenceTxIds is required (directly or via investigation.seedTxIds).');
  } else {
    const evResult = normalizeEvidenceTxIds(rawEvidenceSource);
    if (!evResult.ok) {
      errors.push(evResult.error);
    } else {
      evidenceTxIds = evResult.ids;
    }
  }

  const summary = isPlainObject(investigation) && isPlainObject(investigation.holdSummary)
    ? investigation.holdSummary
    : null;

  const provableRaw = input.provable !== undefined ? input.provable : summary?.provable;
  const holdRaw = input.hold !== undefined ? input.hold : summary?.hold;
  const recommendedHoldRaw =
    input.recommendedHold !== undefined
      ? input.recommendedHold
      : summary?.hold !== undefined
        ? summary.hold
        : holdRaw;
  const balanceRaw = input.balance !== undefined ? input.balance : summary?.balance;

  const provableValid = typeof provableRaw === 'number' && Number.isFinite(provableRaw) && provableRaw >= 0;
  const holdValid = typeof holdRaw === 'number' && Number.isFinite(holdRaw) && holdRaw >= 0;
  const balanceValid =
    balanceRaw === undefined || balanceRaw === null || (typeof balanceRaw === 'number' && Number.isFinite(balanceRaw));
  const recValid =
    recommendedHoldRaw === undefined ||
    recommendedHoldRaw === null ||
    (typeof recommendedHoldRaw === 'number' && Number.isFinite(recommendedHoldRaw) && recommendedHoldRaw >= 0);

  if (!provableValid) {
    errors.push('provable must be a finite non-negative number.');
  }
  if (!holdValid) {
    errors.push('hold must be a finite non-negative number.');
  }
  if (!balanceValid) {
    errors.push('balance must be a finite number when provided.');
  }
  if (!recValid) {
    errors.push('recommendedHold must be a finite non-negative number when provided.');
  }

  const provable = provableValid ? roundMoney(provableRaw) : 0;
  const hold = holdValid ? roundMoney(holdRaw) : 0;
  const balance = typeof balanceRaw === 'number' && Number.isFinite(balanceRaw) ? roundMoney(balanceRaw) : null;
  const recommendedHold =
    typeof recommendedHoldRaw === 'number' && Number.isFinite(recommendedHoldRaw)
      ? roundMoney(recommendedHoldRaw)
      : hold;
  const positiveEquity = balance !== null ? roundMoney(Math.max(0, balance)) : null;

  if (provableValid && holdValid && hold < provable) {
    errors.push('hold cannot be less than provable.');
  }

  if (positiveEquity !== null && holdValid && hold > positiveEquity) {
    errors.push('hold cannot exceed positive account equity max(0, balance).');
  }

  if (provableValid && recValid && recommendedHold < provable) {
    errors.push('recommendedHold cannot be less than provable.');
  }

  if (positiveEquity !== null && recValid && recommendedHold > positiveEquity) {
    errors.push('recommendedHold cannot exceed positive account equity max(0, balance).');
  }

  if (holdValid && provableValid && recValid) {
    if (decisionKind === 'LOWER_HOLD_TO_PROVABLE') {
      if (hold !== provable) {
        errors.push(`hold (${hold}) for LOWER_HOLD_TO_PROVABLE must equal provable (${provable}).`);
      }
      if (hold > recommendedHold) {
        errors.push(`hold (${hold}) for LOWER_HOLD_TO_PROVABLE cannot exceed recommendedHold (${recommendedHold}).`);
      }
    } else if (decisionKind === 'PROPORTIONATE_HOLD_CONFIRMED') {
      if (hold !== recommendedHold) {
        errors.push(`hold (${hold}) for PROPORTIONATE_HOLD_CONFIRMED must equal recommendedHold (${recommendedHold}).`);
      }
    } else if (decisionKind === 'ADVISORY_FULL_HOLD_OVERRIDE') {
      if (hold < recommendedHold) {
        errors.push(`hold (${hold}) for ADVISORY_FULL_HOLD_OVERRIDE cannot be less than recommendedHold (${recommendedHold}).`);
      }
      if (positiveEquity !== null && hold !== positiveEquity) {
        errors.push(`hold (${hold}) for ADVISORY_FULL_HOLD_OVERRIDE must equal positive equity max(0, balance) (${positiveEquity}).`);
      }
    }
  }

  const contested = roundMoney(Math.max(0, hold - provable));
  if (input.contested !== undefined) {
    if (typeof input.contested !== 'number' || !Number.isFinite(input.contested) || input.contested < 0) {
      errors.push('contested must be a finite non-negative number when provided.');
    } else if (holdValid && provableValid && roundMoney(input.contested) !== contested) {
      errors.push(`contested (${roundMoney(input.contested)}) must equal Math.max(0, hold - provable) (${contested}).`);
    }
  }

  const free = positiveEquity !== null ? roundMoney(Math.max(0, positiveEquity - hold)) : 0;
  if (input.free !== undefined) {
    if (typeof input.free !== 'number' || !Number.isFinite(input.free) || input.free < 0) {
      errors.push('free must be a finite non-negative number when provided.');
    } else if (positiveEquity !== null && holdValid && roundMoney(input.free) !== free) {
      errors.push(`free (${roundMoney(input.free)}) must equal Math.max(0, Math.max(0, balance) - hold) (${free}).`);
    } else if (positiveEquity === null && roundMoney(input.free) !== 0) {
      errors.push('free cannot be non-zero when balance is unavailable.');
    }
  }

  let generatedNotice = null;
  const rawNotice = input.generatedNotice !== undefined ? input.generatedNotice : input.notice;
  if (rawNotice !== undefined && rawNotice !== null) {
    if (typeof rawNotice !== 'string' && !isPlainObject(rawNotice)) {
      errors.push('generatedNotice must be a string or plain object when provided.');
    } else {
      generatedNotice = deepClone(rawNotice);
    }
  }

  let decisionId = null;
  if (input.decisionId !== undefined && input.decisionId !== null) {
    if (!isValidIdentifier(input.decisionId)) {
      errors.push('decisionId must be a non-empty string without whitespace when provided.');
    } else {
      decisionId = input.decisionId.trim();
    }
  }

  let seq = null;
  if (input.seq !== undefined && input.seq !== null) {
    if (!Number.isInteger(input.seq) || input.seq <= 0) {
      errors.push('seq must be a positive integer when provided.');
    } else {
      seq = input.seq;
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, sanitized: null };
  }

  const sanitized = {
    schemaVersion: PROPORTIONATE_DECISION_SCHEMA_VERSION,
    category: ADVISORY_DECISION_CATEGORY,
    advisoryOnly: true,
    enforcesFreeze: false,
    ...(decisionId ? { decisionId } : {}),
    ...(seq !== null ? { seq } : {}),
    accountId,
    decisionKind,
    action: decisionKind,
    reason,
    actor,
    ...(createdAt ? { createdAt } : {}),
    evidenceTxIds,
    hold,
    recommendedHold,
    provable,
    contested,
    free,
    balance,
    generatedNotice,
    investigationSnapshot: buildInvestigationSnapshot(investigation)
  };

  return {
    valid: true,
    errors: [],
    sanitized
  };
}

function resolveStorage(explicitStorage) {
  if (explicitStorage !== undefined) {
    return explicitStorage;
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function sortChronologically(records) {
  return [...records].sort((a, b) => {
    const ta = Date.parse(a.createdAt);
    const tb = Date.parse(b.createdAt);
    if (ta !== tb) return ta - tb;
    const sa = typeof a.seq === 'number' ? a.seq : 0;
    const sb = typeof b.seq === 'number' ? b.seq : 0;
    if (sa !== sb) return sa - sb;
    return String(a.decisionId).localeCompare(String(b.decisionId));
  });
}

/**
 * Creates an isolated proportional-decision history store backed by versioned storage.
 *
 * @param {object} [options]
 * @param {Storage | null} [options.storage] Custom Web-Storage-compatible adapter (`getItem`/`setItem`)
 * @param {string} [options.storageKey] Dedicated storage key namespace
 * @param {() => number} [options.clock] Optional deterministic epoch-ms clock function
 */
export function createProportionateDecisionStore({
  storage,
  storageKey = PROPORTIONATE_DECISION_STORAGE_KEY,
  clock = null
} = {}) {
  const clockFn = typeof clock === 'function' ? clock : () => Date.now();
  let decisions = [];
  let nextSeq = 1;
  let lastCreatedMs = 0;
  let lastError = null;
  let recoveryRequired = false;
  let existingIds = new Set();

  function inspectStoredPayload(rawText) {
    if (rawText === null || rawText === undefined || rawText === '') {
      return { status: 'EMPTY', validRecords: [], error: null };
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (err) {
      return {
        status: 'CORRUPT_JSON',
        validRecords: [],
        error: {
          code: 'CORRUPT_STORAGE_JSON',
          message: err?.message || 'Stored proportional decisions payload is not valid JSON.'
        }
      };
    }

    if (
      !isPlainObject(parsed) ||
      parsed.schemaVersion !== PROPORTIONATE_DECISION_SCHEMA_VERSION ||
      !Array.isArray(parsed.decisions)
    ) {
      return {
        status: 'INVALID_SCHEMA',
        validRecords: [],
        error: {
          code: 'INVALID_STORAGE_SCHEMA',
          message: 'Stored proportional decisions payload has unsupported or malformed schema.'
        }
      };
    }

    const validRecords = [];
    const seenLoadedIds = new Set();
    let droppedCount = 0;

    for (const item of parsed.decisions) {
      const check = validateDecisionRecord(item);
      if (
        check.valid &&
        check.sanitized.createdAt &&
        check.sanitized.decisionId &&
        !seenLoadedIds.has(check.sanitized.decisionId)
      ) {
        seenLoadedIds.add(check.sanitized.decisionId);
        validRecords.push({
          ...check.sanitized,
          seq: check.sanitized.seq ?? validRecords.length + 1
        });
      } else {
        droppedCount += 1;
      }
    }

    if (droppedCount > 0) {
      return {
        status: 'PARTIAL_CORRUPT',
        validRecords,
        error: {
          code: 'PARTIAL_CORRUPT_RECORDS_SKIPPED',
          message: `Skipped ${droppedCount} invalid stored decision record(s); original payload preserved until explicit recovery.`
        }
      };
    }

    return {
      status: 'VALID',
      validRecords,
      error: null
    };
  }

  function syncCounters(records) {
    existingIds = new Set();
    let maxSeq = 0;
    let maxMs = 0;
    for (const r of records) {
      if (r.decisionId) {
        existingIds.add(r.decisionId);
        const m = /^PDEC-(\d+)$/.exec(r.decisionId);
        if (m) {
          maxSeq = Math.max(maxSeq, Number(m[1]));
        }
      }
      if (typeof r.seq === 'number') {
        maxSeq = Math.max(maxSeq, r.seq);
      }
      const parsedMs = Date.parse(r.createdAt);
      if (Number.isFinite(parsedMs)) {
        maxMs = Math.max(maxMs, parsedMs);
      }
    }
    nextSeq = maxSeq + 1;
    lastCreatedMs = maxMs;
  }

  function allocateDecisionIdentity() {
    let seq = nextSeq;
    let candidate = `PDEC-${String(seq).padStart(4, '0')}`;
    while (existingIds.has(candidate)) {
      seq += 1;
      candidate = `PDEC-${String(seq).padStart(4, '0')}`;
    }
    existingIds.add(candidate);
    nextSeq = seq + 1;
    return { seq, decisionId: candidate };
  }

  function nextCreatedAtIso() {
    const rawNow = clockFn();
    const baseMs = Number.isFinite(rawNow) ? rawNow : Date.now();
    const monotonicMs = Math.max(baseMs, lastCreatedMs + 1);
    lastCreatedMs = monotonicMs;
    return new Date(monotonicMs).toISOString();
  }

  function loadFromStorage() {
    const targetStorage = resolveStorage(storage);
    if (!targetStorage || typeof targetStorage.getItem !== 'function') {
      if (targetStorage && typeof targetStorage.setItem === 'function') {
        recoveryRequired = true;
        lastError = {
          code: 'STORAGE_READ_UNAVAILABLE',
          message: 'Storage adapter exposes setItem without getItem; persistent writes are blocked.'
        };
      } else {
        recoveryRequired = false;
        lastError = null;
      }
      decisions = [];
      syncCounters(decisions);
      return;
    }

    let rawText = null;
    try {
      rawText = targetStorage.getItem(storageKey);
    } catch (err) {
      recoveryRequired = true;
      lastError = {
        code: 'STORAGE_READ_ERROR',
        message: err?.message || 'Unable to read proportional decisions from storage.'
      };
      decisions = [];
      syncCounters(decisions);
      return;
    }

    const inspected = inspectStoredPayload(rawText);
    if (inspected.status === 'EMPTY' || inspected.status === 'VALID') {
      recoveryRequired = false;
      lastError = null;
      decisions = sortChronologically(inspected.validRecords);
      syncCounters(decisions);
      return;
    }

    recoveryRequired = true;
    lastError = inspected.error;
    decisions = sortChronologically(inspected.validRecords);
    syncCounters(decisions);
  }

  function verifyStorageWritableIntegrity() {
    if (recoveryRequired) {
      return {
        ok: false,
        error: lastError
      };
    }
    const targetStorage = resolveStorage(storage);
    if (!targetStorage) {
      return { ok: true, error: null };
    }
    if (typeof targetStorage.getItem !== 'function') {
      if (typeof targetStorage.setItem === 'function') {
        recoveryRequired = true;
        lastError = {
          code: 'STORAGE_READ_UNAVAILABLE',
          message: 'Cannot safely persist without getItem() to inspect existing storage.'
        };
        return { ok: false, error: lastError };
      }
      return { ok: true, error: null };
    }
    let currentRaw = null;
    try {
      currentRaw = targetStorage.getItem(storageKey);
    } catch (err) {
      recoveryRequired = true;
      lastError = {
        code: 'STORAGE_READ_ERROR',
        message: err?.message || 'Unable to verify proportional decision storage before writing.'
      };
      return { ok: false, error: lastError };
    }
    const inspected = inspectStoredPayload(currentRaw);
    if (inspected.status !== 'EMPTY' && inspected.status !== 'VALID') {
      recoveryRequired = true;
      lastError = inspected.error;
      return { ok: false, error: inspected.error };
    }
    return { ok: true, error: null };
  }

  function persistToStorage(nextDecisions, timestampIso) {
    const targetStorage = resolveStorage(storage);
    if (!targetStorage || typeof targetStorage.setItem !== 'function') {
      return {
        persisted: false,
        code: 'STORAGE_UNAVAILABLE',
        error: null
      };
    }

    const payload = {
      schemaVersion: PROPORTIONATE_DECISION_SCHEMA_VERSION,
      namespace: 'fundtrace_proportionate_decisions',
      updatedAt: timestampIso,
      decisions: nextDecisions
    };

    try {
      targetStorage.setItem(storageKey, JSON.stringify(payload));
      return {
        persisted: true,
        code: 'OK',
        error: null
      };
    } catch (err) {
      const msg = err?.message || 'Failed to persist proportional decisions.';
      lastError = {
        code: 'STORAGE_WRITE_ERROR',
        message: msg
      };
      return {
        persisted: false,
        code: 'STORAGE_WRITE_ERROR',
        error: msg
      };
    }
  }

  loadFromStorage();

  /**
   * Validates and appends a new proportional investigation decision to history.
   * Never overwrites earlier decisions for the same or any other account.
   *
   * @param {object} input
   * @returns {{ ok: boolean, persisted: boolean, code: string, error: string | null, errors: string[], decision: object | null }}
   */
  function saveDecision(input) {
    const integrity = verifyStorageWritableIntegrity();
    if (!integrity.ok) {
      const msg = `Storage recovery required (${integrity.error?.code || 'CORRUPT_STORAGE'}): ${integrity.error?.message || 'Refusing to overwrite protected storage payload.'}`;
      return {
        ok: false,
        persisted: false,
        code: 'STORAGE_RECOVERY_REQUIRED',
        error: msg,
        errors: [msg],
        decision: null
      };
    }

    const validation = validateDecisionRecord(input);
    if (!validation.valid) {
      return {
        ok: false,
        persisted: false,
        code: 'VALIDATION_ERROR',
        error: validation.errors.join(' '),
        errors: [...validation.errors],
        decision: null
      };
    }

    const { sanitized } = validation;
    const useCustomId = Boolean(sanitized.decisionId && !existingIds.has(sanitized.decisionId));
    const allocated = allocateDecisionIdentity();
    const recordId = useCustomId ? sanitized.decisionId : allocated.decisionId;
    if (useCustomId) {
      existingIds.delete(allocated.decisionId);
    }

    existingIds.add(recordId);

    let createdAt = sanitized.createdAt;
    if (!createdAt) {
      createdAt = nextCreatedAtIso();
    } else {
      const explicitMs = Date.parse(createdAt);
      if (Number.isFinite(explicitMs) && explicitMs > lastCreatedMs) {
        lastCreatedMs = explicitMs;
      }
    }

    const record = deepClone({
      ...sanitized,
      decisionId: recordId,
      seq: allocated.seq,
      createdAt
    });

    const nextDecisions = sortChronologically([...decisions, record]);
    const persistResult = persistToStorage(nextDecisions, createdAt);

    // When a storage adapter is active and throws on write, roll back memory
    // allocation so in-memory state stays consistent with persisted storage.
    if (persistResult.code === 'STORAGE_WRITE_ERROR') {
      existingIds.delete(recordId);
      syncCounters(decisions);
      return {
        ok: false,
        persisted: false,
        code: persistResult.code,
        error: persistResult.error,
        errors: [persistResult.error],
        decision: null
      };
    }

    decisions = nextDecisions;
    lastError = null;

    return {
      ok: true,
      persisted: persistResult.persisted,
      code: persistResult.code,
      error: null,
      errors: [],
      decision: deepClone(record)
    };
  }

  /**
   * Returns defensive copies of all saved advisory decisions in chronological order.
   * @returns {object[]}
   */
  function getAllDecisions() {
    return decisions.map((record) => deepClone(record));
  }

  /**
   * Returns defensive copies of all saved advisory decisions for a given account ID
   * in chronological order. Returns [] if the account has no saved decisions or invalid input.
   * @param {string} accountId
   * @returns {object[]}
   */
  function getDecisionsForAccount(accountId) {
    if (!isStrictAccountId(accountId)) {
      return [];
    }
    return decisions
      .filter((record) => record.accountId === accountId)
      .map((record) => deepClone(record));
  }

  /**
   * Reports non-sensitive diagnostic status for storage availability and schema state.
   */
  function getStorageStatus() {
    const targetStorage = resolveStorage(storage);
    const available = Boolean(
      targetStorage &&
      typeof targetStorage.getItem === 'function' &&
      typeof targetStorage.setItem === 'function'
    );
    return {
      storageKey,
      schemaVersion: PROPORTIONATE_DECISION_SCHEMA_VERSION,
      storageAvailable: available,
      recoveryRequired,
      recordCount: decisions.length,
      lastError: lastError ? deepClone(lastError) : null
    };
  }

  return {
    saveDecision,
    getAllDecisions,
    getDecisionsForAccount,
    validateDecisionRecord,
    getStorageStatus
  };
}

export const proportionateDecisionStore = createProportionateDecisionStore();
export const saveDecision = (input) => proportionateDecisionStore.saveDecision(input);
export const getAllDecisions = () => proportionateDecisionStore.getAllDecisions();
export const getDecisionsForAccount = (accountId) =>
  proportionateDecisionStore.getDecisionsForAccount(accountId);
export const getStorageStatus = () => proportionateDecisionStore.getStorageStatus();

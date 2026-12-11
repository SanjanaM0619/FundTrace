import defaultNotices from '../../sample_data/bank_notices.json';

let injectedNoticeEngine = null;

/**
 * Allows final integration to plug in Person 2's buildBankNotices generator.
 */
export function registerNoticeEngine(fn) {
  injectedNoticeEngine = typeof fn === 'function' ? fn : null;
}

export function getInitialBankNotices() {
  return defaultNotices.map((n) => ({
    ...n,
    responses: Array.isArray(n.responses) ? [...n.responses] : []
  }));
}

/**
 * Normalizes any notice produced by Person 2's buildBankNotices contract:
 * { noticeId, caseId, fromBank, toBank, toAccount, txIds, amountSent, provable, contested, reasons, status, parentNoticeId }
 */
export function normalizeNotice(raw) {
  return {
    noticeId: raw.noticeId,
    caseId: raw.caseId,
    fromBank: raw.fromBank,
    toBank: raw.toBank,
    toAccount: raw.toAccount,
    txIds: raw.txIds || [],
    timestamps: raw.timestamps || [],
    amountSent: Number(raw.amountSent || 0),
    provable: Number(raw.provable || 0),
    contested: Number(raw.contested || 0),
    reasons: raw.reasons || [],
    status: raw.status || 'SENT',
    parentNoticeId: raw.parentNoticeId ?? null,
    createdAt: raw.createdAt || new Date().toISOString(),
    responses: Array.isArray(raw.responses) ? raw.responses : []
  };
}

/**
 * Requests follow-up notices from external notice engine if registered,
 * or creates a compatible simulated follow-up notice when a real engine isn't mounted yet.
 */
export function fetchFollowUpNotices(context) {
  if (injectedNoticeEngine) {
    const generated = injectedNoticeEngine(context);
    return Array.isArray(generated) ? generated.map(normalizeNotice) : [];
  }
  return [];
}

import { getTypologyLabel, maskAccountId } from './utils/typology.js';

export const SIMULATED_PACKET_DISCLAIMER =
  'SIMULATED DEMONSTRATION DOCUMENT — NOT AN OFFICIAL BANKING OR LEGAL FORMAT';

/**
 * S2 – Lien Request Packet generator from an inter-bank notice.
 * Supports Person 2's buildInterbankNotices() shape as well as mock notices
 * without assuming optional fields (fromBank, toBank, provable, contested) exist.
 */
export function generateLienPacket(notice, options = {}) {
  if (!notice) {
    throw new Error('A valid bank notice is required to generate a lien request packet.');
  }

  const generatedAt = options.simulatedTime || notice.issuedAt || new Date().toISOString();
  const targetAccount = notice.toAccount ?? notice.accountId;
  const maskedAccount = maskAccountId(targetAccount);
  const reasons = (notice.reasons || []).map((r) => ({
    code: r,
    label: getTypologyLabel(r)
  }));

  return {
    packetId: `PKT-${notice.noticeId}`,
    disclaimer: SIMULATED_PACKET_DISCLAIMER,
    generatedAt,
    noticeId: notice.noticeId,
    parentNoticeId: notice.parentNoticeId || null,
    caseId: notice.caseId ?? 'ALL',
    sendingBank: notice.fromBank ?? null,
    receivingBank: notice.toBank ?? notice.bankName ?? notice.bankId ?? null,
    branch: notice.branch ?? null,
    maskedAccountId: maskedAccount,
    transactionIds: [...(notice.txIds || [])],
    timestamps: [...(notice.timestamps || [])],
    amountSent: Number(notice.amountSent ?? notice.amount ?? 0),
    holdAmount: notice.holdAmount !== undefined && notice.holdAmount !== null ? Number(notice.holdAmount) : null,
    provableAmount: notice.provable !== undefined && notice.provable !== null ? Number(notice.provable) : null,
    contestedAmount: notice.contested !== undefined && notice.contested !== null ? Number(notice.contested) : null,
    action: notice.action ?? null,
    priority: notice.priority ?? null,
    summary: notice.summary ?? null,
    noticeStatus: notice.status || 'SENT',
    detectionReasons: reasons,
    simulatedNoticeNote:
      'Inter-bank hold request and lien packet communication are simulated for demonstration only.'
  };
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Exports a generated Lien Request Packet to CSV format.
 */
export function exportLienPacketCsv(packet) {
  const headers = [
    'Disclaimer',
    'Packet ID',
    'Notice ID',
    'Parent Notice ID',
    'Case ID',
    'Sending Bank',
    'Receiving Bank',
    'Masked Account ID',
    'Transaction IDs',
    'Timestamps',
    'Amount Sent',
    'Recommended Hold Amount',
    'Provable Amount',
    'Contested Amount',
    'Action',
    'Priority',
    'Detection Reasons',
    'Status',
    'Generated At'
  ];

  const row = [
    packet.disclaimer,
    packet.packetId,
    packet.noticeId,
    packet.parentNoticeId || '',
    packet.caseId,
    packet.sendingBank ?? '',
    packet.receivingBank ?? '',
    packet.maskedAccountId,
    packet.transactionIds.join('; '),
    packet.timestamps.join('; '),
    packet.amountSent,
    packet.holdAmount ?? '',
    packet.provableAmount ?? '',
    packet.contestedAmount ?? '',
    packet.action ?? '',
    packet.priority ?? '',
    packet.detectionReasons.map((r) => r.label).join('; '),
    packet.noticeStatus,
    packet.generatedAt
  ];

  return `${headers.map(escapeCsvCell).join(',')}\n${row.map(escapeCsvCell).join(',')}\n`;
}

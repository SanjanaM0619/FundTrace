import { getTypologyLabel, maskAccountId } from './utils/typology.js';

export const SIMULATED_PACKET_DISCLAIMER =
  'SIMULATED DEMONSTRATION DOCUMENT — NOT AN OFFICIAL BANKING OR LEGAL FORMAT';

/**
 * S2 – Lien Request Packet generator from an inter-bank notice.
 */
export function generateLienPacket(notice, options = {}) {
  if (!notice) {
    throw new Error('A valid bank notice is required to generate a lien request packet.');
  }

  const generatedAt = options.simulatedTime || new Date().toISOString();
  const maskedAccount = maskAccountId(notice.toAccount);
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
    caseId: notice.caseId,
    sendingBank: notice.fromBank,
    receivingBank: notice.toBank,
    maskedAccountId: maskedAccount,
    transactionIds: [...(notice.txIds || [])],
    timestamps: [...(notice.timestamps || [])],
    amountSent: Number(notice.amountSent || 0),
    provableAmount: Number(notice.provable || 0),
    contestedAmount: Number(notice.contested || 0),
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
    'Provable Amount',
    'Contested Amount',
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
    packet.sendingBank,
    packet.receivingBank,
    packet.maskedAccountId,
    packet.transactionIds.join('; '),
    packet.timestamps.join('; '),
    packet.amountSent,
    packet.provableAmount,
    packet.contestedAmount,
    packet.detectionReasons.map((r) => r.label).join('; '),
    packet.noticeStatus,
    packet.generatedAt
  ];

  return `${headers.map(escapeCsvCell).join(',')}\n${row.map(escapeCsvCell).join(',')}\n`;
}

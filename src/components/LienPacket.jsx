import React, { useMemo } from 'react';
import { Download, Printer } from 'lucide-react';
import { exportLienPacketCsv, generateLienPacket } from '../packet.js';
import { formatCurrency } from '../utils/typology.js';
import { TypologyBadge } from './TypologyBadge.jsx';

export default function LienPacket({ notices, selectedNoticeId, onSelectNoticeId, simulatedTime }) {
  const activeNotice = useMemo(
    () => notices.find((n) => n.noticeId === selectedNoticeId) || notices[0] || null,
    [notices, selectedNoticeId]
  );

  const packet = useMemo(
    () => (activeNotice ? generateLienPacket(activeNotice, { simulatedTime }) : null),
    [activeNotice, simulatedTime]
  );

  function handleExportCsv() {
    if (!packet) return;
    const csv = exportLienPacketCsv(packet);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${packet.packetId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-4">
      <div className="no-print flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800/90 bg-slate-900/60 px-4 py-3">
        <select
          aria-label="Select Notice for Lien Packet"
          value={activeNotice?.noticeId || ''}
          onChange={(e) => onSelectNoticeId(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100"
        >
          {notices.map((n) => (
            <option key={n.noticeId} value={n.noticeId}>
              {n.noticeId} • {n.caseId || 'ALL'} (
              {n.fromBank ? `${n.fromBank} → ${n.toBank ?? n.bankName ?? 'Target'}` : n.bankName || n.accountId})
            </option>
          ))}
        </select>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
          >
            <Download className="h-3.5 w-3.5" /> CSV
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
          >
            <Printer className="h-3.5 w-3.5" /> Print
          </button>
        </div>
      </div>

      {packet && (
        <div className="print-surface rounded-2xl border border-slate-800/90 bg-slate-900/70 p-5 space-y-4 text-xs">
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 font-bold text-amber-300">
            {packet.disclaimer}
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div className="rounded-xl bg-slate-950/70 p-3 border border-slate-800">
              <div className="text-slate-400">Packet / Notice</div>
              <div className="font-mono font-bold text-cyan-300">{packet.packetId}</div>
            </div>
            <div className="rounded-xl bg-slate-950/70 p-3 border border-slate-800">
              <div className="text-slate-400">Case / Account</div>
              <div className="font-mono font-bold text-white">
                {packet.caseId} • {packet.maskedAccountId}
              </div>
            </div>
            <div className="rounded-xl bg-slate-950/70 p-3 border border-slate-800">
              <div className="text-slate-400">Status</div>
              <div className="font-semibold text-white">{packet.noticeStatus}</div>
            </div>
            <div className="rounded-xl bg-slate-950/70 p-3 border border-slate-800">
              <div className="text-slate-400">Institution</div>
              <div className="font-semibold text-white">
                {packet.sendingBank
                  ? `${packet.sendingBank} → ${packet.receivingBank ?? 'Target'}`
                  : packet.receivingBank || packet.branch || 'N/A'}
              </div>
            </div>
            <div className="rounded-xl bg-slate-950/70 p-3 border border-slate-800">
              <div className="text-slate-400">
                {packet.provableAmount !== null ? 'Sent / Provable / Contested' : 'Exposure / Hold'}
              </div>
              <div className="font-mono text-white">
                {packet.provableAmount !== null
                  ? `${formatCurrency(packet.amountSent)} / ${formatCurrency(packet.provableAmount)} / ${formatCurrency(packet.contestedAmount ?? 0)}`
                  : `${formatCurrency(packet.amountSent)} / ${packet.holdAmount !== null ? formatCurrency(packet.holdAmount) : 'Review Required'}`}
              </div>
            </div>
            <div className="rounded-xl bg-slate-950/70 p-3 border border-slate-800">
              <div className="text-slate-400">Transactions</div>
              <div className="font-mono text-slate-200">{packet.transactionIds.join(', ')}</div>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {packet.detectionReasons.map((r) => (
              <TypologyBadge key={r.code} ruleName={r.code} compact />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

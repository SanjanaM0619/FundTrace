import React, { useMemo, useState } from 'react';
import { Bell, Building2, Check, FileSpreadsheet, HelpCircle, Lock, PlusCircle } from 'lucide-react';
import { formatCurrency } from '../utils/typology.js';
import { MaskedAccountTag, TypologyBadge } from './TypologyBadge.jsx';

const STATUS_STYLE = {
  SENT: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  ACKNOWLEDGED: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40',
  INFO_REQUESTED: 'bg-purple-500/15 text-purple-300 border-purple-500/40',
  SIMULATED_HOLD: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
  ENGINE_FROZEN: 'bg-rose-500/20 text-rose-200 border-rose-500/50'
};

export default function BankInbox({
  notices,
  newNoticeAlert,
  onDismissNoticeAlert,
  onRespondToNotice,
  onSimulateFollowUpNotice,
  onOpenLienPacket
}) {
  const [actingBank, setActingBank] = useState('ALL');
  const [viewSide, setViewSide] = useState('all');
  const [notesByNotice, setNotesByNotice] = useState({});

  const bankOptions = useMemo(() => {
    const counts = new Map();
    for (const n of notices) {
      const target = n.toBank ?? n.bankName ?? n.branch;
      if (target) counts.set(target, (counts.get(target) || 0) + 1);
      if (n.fromBank && n.fromBank !== target) {
        counts.set(n.fromBank, (counts.get(n.fromBank) || 0) + 1);
      }
    }
    return [
      { name: 'ALL', count: notices.length },
      ...Array.from(counts.keys())
        .sort()
        .map((name) => ({ name, count: counts.get(name) }))
    ];
  }, [notices]);

  const filteredNotices = useMemo(() => {
    if (actingBank === 'ALL') return notices;
    if (viewSide === 'receiving') {
      return notices.filter((n) => (n.toBank ?? n.bankName ?? n.branch) === actingBank);
    }
    if (viewSide === 'sending') {
      return notices.filter((n) => n.fromBank === actingBank);
    }
    return notices.filter(
      (n) => (n.toBank ?? n.bankName ?? n.branch) === actingBank || n.fromBank === actingBank
    );
  }, [notices, actingBank, viewSide]);

  function handleAction(notice, action) {
    const note = notesByNotice[notice.noticeId] || '';
    onRespondToNotice({
      noticeId: notice.noticeId,
      action,
      actingBank: actingBank === 'ALL' ? (notice.toBank ?? notice.bankName ?? notice.branch ?? 'Target Bank') : actingBank,
      note
    });
    setNotesByNotice((prev) => ({ ...prev, [notice.noticeId]: '' }));
  }

  return (
    <div className="space-y-4">
      {/* Compact Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800/90 bg-slate-900/60 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-bold text-amber-300">
            SIMULATED HOLDS
          </span>
          <div className="flex items-center gap-1.5 text-xs text-slate-300">
            <Building2 className="h-3.5 w-3.5 text-cyan-400" />
            <select
              aria-label="Acting Bank Selector"
              value={actingBank}
              onChange={(e) => setActingBank(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100"
            >
              {bankOptions.map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name === 'ALL' ? `All Banks / Branches (${b.count})` : `${b.name} (${b.count})`}
                </option>
              ))}
            </select>
          </div>
          <div className="inline-flex rounded-lg bg-slate-950 p-0.5 border border-slate-800 text-xs">
            {[
              { id: 'receiving', label: 'Inbox' },
              { id: 'sending', label: 'Sent' },
              { id: 'all', label: 'All' }
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setViewSide(tab.id)}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  viewSide === tab.id ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={() => onSimulateFollowUpNotice(actingBank)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
        >
          <PlusCircle className="h-3.5 w-3.5" />
          Follow-Up Notice
        </button>
      </div>

      {/* Clickable Branch / Bank Quick Filter Pills */}
      <div className="flex flex-wrap items-center gap-1.5">
        {bankOptions.map((b) => {
          const isSelected = actingBank === b.name;
          return (
            <button
              key={b.name}
              type="button"
              onClick={() => setActingBank(b.name)}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                isSelected
                  ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                  : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700 hover:text-slate-200'
              }`}
            >
              {b.name === 'ALL' ? 'All' : b.name} ({b.count})
            </button>
          );
        })}
      </div>

      {newNoticeAlert && (
        <div className="flex items-center justify-between rounded-xl border border-cyan-400/50 bg-cyan-500/15 px-4 py-2.5 text-xs text-cyan-100">
          <span className="flex items-center gap-2">
            <Bell className="h-3.5 w-3.5 text-cyan-300" />
            New Notice: <strong className="font-mono">{newNoticeAlert.noticeId}</strong>
            {newNoticeAlert.caseId ? ` (${newNoticeAlert.caseId})` : ''}
          </span>
          <button type="button" onClick={onDismissNoticeAlert} className="text-cyan-300 hover:underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Notices */}
      <div className="space-y-3">
        {filteredNotices.length === 0 ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 text-center text-xs text-slate-400">
            No notices for this filter.
          </div>
        ) : (
          filteredNotices.map((notice) => (
            <div
              key={notice.noticeId}
              className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-mono text-sm font-bold text-cyan-300">{notice.noticeId}</span>
                  <span className="font-mono text-slate-400">{notice.caseId}</span>
                  {notice.parentNoticeId && (
                    <span className="rounded bg-indigo-500/20 border border-indigo-500/40 px-1.5 py-0.5 font-mono text-[10px] text-indigo-200">
                      ↳ {notice.parentNoticeId}
                    </span>
                  )}
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                      STATUS_STYLE[notice.status] || 'bg-slate-800 text-slate-200 border-slate-700'
                    }`}
                  >
                    {notice.status === 'SIMULATED_HOLD'
                      ? 'SIMULATED HOLD (Demo — Not Real Freeze)'
                      : notice.status}
                  </span>
                  {notice.frozenAtMs !== null && notice.frozenAtMs !== undefined && (
                    <span className="rounded-full border border-rose-500/50 bg-rose-500/20 px-2 py-0.5 text-[10px] font-semibold text-rose-200">
                      P2 ENGINE FREEZE
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => onOpenLienPacket(notice)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5 text-amber-300" />
                  Lien Packet
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="text-slate-300">
                  {notice.fromBank ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setActingBank(notice.fromBank)}
                        className="font-semibold text-white hover:text-cyan-300 underline decoration-slate-600"
                      >
                        {notice.fromBank}
                      </button>{' '}
                      →{' '}
                      <button
                        type="button"
                        onClick={() => setActingBank(notice.toBank ?? notice.bankName ?? notice.branch ?? 'ALL')}
                        className="font-semibold text-white hover:text-cyan-300 underline decoration-slate-600"
                      >
                        {notice.toBank ?? notice.bankName ?? notice.branch ?? 'Target'}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setActingBank(notice.bankName || notice.bankId || notice.branch || 'ALL')}
                      className="font-semibold text-cyan-200 hover:text-cyan-100 underline decoration-cyan-500/40"
                    >
                      {notice.bankName || notice.bankId || notice.branch || 'Inter-Bank Target'}
                    </button>
                  )}
                  {' • '}
                  <MaskedAccountTag accountId={notice.toAccount ?? notice.accountId} />
                  {notice.action && (
                    <span className="ml-2 rounded bg-slate-800 border border-slate-700 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200">
                      {notice.action}
                    </span>
                  )}
                  {notice.priority && (
                    <span className="ml-1 rounded bg-slate-800 border border-slate-700 px-1.5 py-0.5 font-mono text-[10px] uppercase text-amber-300">
                      {notice.priority}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3 font-mono">
                  <span>
                    Exposure: <strong className="text-white">{formatCurrency(notice.amountSent ?? notice.amount)}</strong>
                  </span>
                  {notice.holdAmount !== undefined && notice.holdAmount !== null && (
                    <span className="text-emerald-300">Hold: {formatCurrency(notice.holdAmount)}</span>
                  )}
                  {notice.provable !== undefined && notice.provable !== null && (
                    <span className="text-emerald-300">Prov: {formatCurrency(notice.provable)}</span>
                  )}
                  {notice.contested !== undefined && notice.contested !== null && (
                    <span className="text-amber-300">Cont: {formatCurrency(notice.contested)}</span>
                  )}
                  <span className="text-slate-400">{(notice.txIds || []).join(', ')}</span>
                </div>
              </div>

              {notice.summary && <div className="text-xs text-slate-400">{notice.summary}</div>}

              <div className="flex flex-wrap gap-1">
                {(notice.reasons || []).map((r) => (
                  <TypologyBadge key={r} ruleName={r} compact />
                ))}
              </div>

              {notice.responses && notice.responses.length > 0 && (
                <div className="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 space-y-1 text-xs">
                  {notice.responses.map((resp, idx) => (
                    <div key={idx} className="flex flex-wrap justify-between gap-2 text-slate-300">
                      <span>
                        <strong className="text-cyan-300">{resp.action}</strong> ({resp.actingBank}): {resp.note}
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">{resp.timestamp}</span>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  placeholder="Response note..."
                  value={notesByNotice[notice.noticeId] || ''}
                  onChange={(e) =>
                    setNotesByNotice((prev) => ({ ...prev, [notice.noticeId]: e.target.value }))
                  }
                  className="flex-1 min-w-[160px] rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-600"
                />
                <button
                  type="button"
                  onClick={() => handleAction(notice, 'ACKNOWLEDGE')}
                  className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
                >
                  <Check className="h-3.5 w-3.5" /> Acknowledge
                </button>
                <button
                  type="button"
                  onClick={() => handleAction(notice, 'REQUEST_INFO')}
                  className="inline-flex items-center gap-1 rounded-lg border border-purple-500/40 bg-purple-500/15 px-2.5 py-1.5 text-xs font-semibold text-purple-200 hover:bg-purple-500/25"
                >
                  <HelpCircle className="h-3.5 w-3.5" /> Request Info
                </button>
                <button
                  type="button"
                  onClick={() => handleAction(notice, 'SIMULATED_HOLD')}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/25"
                >
                  <Lock className="h-3.5 w-3.5" /> Simulated Hold
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

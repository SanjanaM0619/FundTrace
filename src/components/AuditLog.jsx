import React, { useState } from 'react';
import { CheckCircle2, ShieldAlert, ShieldCheck } from 'lucide-react';
import { verifyAuditLog } from '../audit.js';

export default function AuditLog({ auditLog = [] }) {
  const [verification, setVerification] = useState(null);
  const [tamperCheck, setTamperCheck] = useState(null);

  async function handleVerify() {
    const result = await verifyAuditLog(auditLog);
    setVerification(result);
    setTamperCheck(null);
  }

  async function handleSimulateTamperCheck() {
    if (auditLog.length === 0) return;
    const cloned = auditLog.map((e) => ({ ...e }));
    cloned[0] = { ...cloned[0], action: 'TAMPERED_ACTION' };
    const result = await verifyAuditLog(cloned);
    setTamperCheck(result);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800/90 bg-slate-900/60 px-4 py-3">
        <span className="text-xs font-semibold text-white">SHA-256 Audit Chain ({auditLog.length})</span>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={handleVerify}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25"
          >
            <ShieldCheck className="h-3.5 w-3.5" /> Verify Audit Log
          </button>
          {auditLog.length > 0 && (
            <button
              type="button"
              onClick={handleSimulateTamperCheck}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
            >
              <ShieldAlert className="h-3.5 w-3.5" /> Test Tamper
            </button>
          )}
        </div>
      </div>

      {verification && (
        <div
          className={`rounded-xl border px-4 py-2.5 text-xs flex items-center gap-2 ${
            verification.valid
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
          }`}
        >
          {verification.valid ? <CheckCircle2 className="h-4 w-4" /> : <ShieldAlert className="h-4 w-4" />}
          {verification.valid
            ? `Verified: ${verification.totalEntries} entries intact`
            : `Failed: ${verification.issues.map((i) => i.message).join(' | ')}`}
        </div>
      )}

      {tamperCheck && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          Tamper Test: Valid = {String(tamperCheck.valid)} ({tamperCheck.issues.map((i) => i.type).join(', ')})
        </div>
      )}

      <div className="overflow-x-auto rounded-2xl border border-slate-800/90 bg-slate-900/60">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-950/90 text-slate-400">
            <tr>
              <th className="px-3 py-2.5">Event</th>
              <th className="px-3 py-2.5">Time</th>
              <th className="px-3 py-2.5">Actor</th>
              <th className="px-3 py-2.5">Action</th>
              <th className="px-3 py-2.5">Target</th>
              <th className="px-3 py-2.5">Prev</th>
              <th className="px-3 py-2.5">Hash</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {auditLog.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                  No audit events yet.
                </td>
              </tr>
            ) : (
              [...auditLog].reverse().map((entry, idx) => {
                const tsStr = String(entry?.timestamp ?? '');
                const timeCell = tsStr.length >= 19 ? `${tsStr.slice(11, 19)}Z` : tsStr || 'N/A';
                const prevStr = String(entry?.prevHash ?? '');
                const currStr = String(entry?.currentHash ?? '');
                return (
                  <tr key={entry?.eventId || `aud-${idx}`} className="hover:bg-slate-800/30">
                    <td className="px-3 py-2 font-mono text-cyan-300">{entry?.eventId || '-'}</td>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-400">{timeCell}</td>
                    <td className="px-3 py-2 font-mono text-slate-200">{entry?.actor || '-'}</td>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-200">{entry?.action || '-'}</td>
                    <td className="px-3 py-2 font-mono text-slate-300">{entry?.targetId || '-'}</td>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-500">
                      {prevStr === 'GENESIS' ? 'GENESIS' : prevStr ? `${prevStr.slice(0, 10)}…` : '-'}
                    </td>
                    <td className="px-3 py-2 font-mono text-[11px] text-emerald-300">
                      {currStr ? `${currStr.slice(0, 14)}…` : '-'}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

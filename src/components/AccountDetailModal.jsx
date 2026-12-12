import React, { useEffect, useMemo, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, FileWarning, Inbox, Scale, ShieldCheck, X } from 'lucide-react';
import { getAccountOnlyData } from '../utils/accountFilter.js';
import { formatAccountDisplayLabel, formatCurrency, maskAccountId } from '../utils/typology.js';
import { TypologyBadge } from './TypologyBadge.jsx';
import AccountInvestigatePanel from './AccountInvestigatePanel.jsx';

export default function AccountDetailModal({
  accountId,
  accounts,
  transactions,
  findings,
  notices,
  auditLog,
  onClose,
  onSelectAccount,
  decisionStore = undefined,
  onRecordAudit = undefined,
  onOpenInvestigationWorkspace = undefined,
  onLaunchWorkspace = undefined
}) {
  const [section, setSection] = useState('transactions'); // 'transactions' | 'cases' | 'notices' | 'audit' | 'investigate'
  const [txDirection, setTxDirection] = useState('all'); // 'all' | 'sent' | 'received'

  useEffect(() => {
    setSection('transactions');
    setTxDirection('all');
  }, [accountId]);

  useEffect(() => {
    if (!accountId) return undefined;
    function onKeyDown(e) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [accountId, onClose]);

  const data = useMemo(
    () =>
      getAccountOnlyData({
        accountId,
        accounts,
        transactions,
        findings,
        notices,
        auditLog
      }),
    [accountId, accounts, transactions, findings, notices, auditLog]
  );

  if (!accountId || !data) return null;

  const { account, summary } = data;
  const filteredTxs =
    txDirection === 'sent'
      ? data.transactions.filter((t) => t.from === accountId)
      : txDirection === 'received'
        ? data.transactions.filter((t) => t.to === accountId)
        : data.transactions;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Account Details for ${accountId}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[88vh] overflow-hidden flex flex-col rounded-2xl border border-cyan-500/40 bg-slate-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-4 bg-slate-950/80">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="rounded-lg bg-cyan-500/15 border border-cyan-500/40 px-2.5 py-1 font-mono text-sm font-bold text-cyan-300">
              {account?.externalSource === 'PAYDEMO' ? formatAccountDisplayLabel(accountId, account) : accountId}
            </span>
            <span className="font-mono text-xs text-slate-400">
              ({account?.externalSource === 'PAYDEMO' ? accountId : maskAccountId(accountId)})
            </span>
            {account?.externalSource === 'PAYDEMO' && (
              <span className="rounded-full border border-violet-400/50 bg-violet-500/15 px-2 py-0.5 text-[10px] font-bold text-violet-200">
                PAYDEMO SIMULATED
              </span>
            )}
            {account && (
              <>
                <span className="text-sm font-semibold text-white">{account.holderName}</span>
                <span className="rounded-full border border-slate-700 bg-slate-800 px-2.5 py-0.5 text-[11px] text-slate-200">
                  {account.status}
                </span>
                <button
                  type="button"
                  data-testid="account-investigate-btn"
                  onClick={() => {
                    if (typeof onOpenInvestigationWorkspace === 'function') {
                      onOpenInvestigationWorkspace(accountId, data?.findings || []);
                      onClose?.();
                    } else {
                      setSection((prev) => (prev === 'investigate' ? 'transactions' : 'investigate'));
                    }
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-0.5 text-[11px] font-bold tracking-wide transition ${
                    section === 'investigate'
                      ? 'border-indigo-400 bg-indigo-500/25 text-indigo-100'
                      : 'border-indigo-500/50 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25'
                  }`}
                >
                  <Scale className="h-3 w-3" /> INVESTIGATE
                </button>
                {typeof onLaunchWorkspace === 'function' && typeof onOpenInvestigationWorkspace !== 'function' && (
                  <button
                    type="button"
                    data-testid="account-open-workspace-btn"
                    onClick={() => {
                      onLaunchWorkspace(accountId, data?.findings || []);
                      onClose?.();
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/25"
                  >
                    Officer Console
                  </button>
                )}
              </>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Account Details"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            <X className="h-3.5 w-3.5" /> Close
          </button>
        </div>

        {/* Account Profile Strip */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5 p-4 border-b border-slate-800 bg-slate-900/60 text-xs">
          <div className="rounded-xl bg-slate-950/80 p-3 border border-slate-800">
            <div className="text-[10px] uppercase text-slate-400">Balance</div>
            <div className="mt-0.5 font-mono text-base font-bold text-emerald-400">
              {account ? formatCurrency(account.balance) : 'N/A'}
            </div>
          </div>
          <div className="rounded-xl bg-slate-950/80 p-3 border border-slate-800">
            <div className="text-[10px] uppercase text-slate-400">Bank / Branch</div>
            <div className="mt-0.5 font-medium text-white truncate">{account?.bankName || 'Unknown'}</div>
            <div className="text-[11px] text-slate-400 truncate">{account?.branch || '-'}</div>
          </div>
          <div className="rounded-xl bg-slate-950/80 p-3 border border-slate-800">
            <div className="text-[10px] uppercase text-slate-400">KYC / Type</div>
            <div className="mt-0.5 font-mono text-white">{account?.kycTier || '-'}</div>
            <div className="text-[11px] text-slate-400">{account?.accountType || '-'}</div>
          </div>
          <div className="rounded-xl bg-slate-950/80 p-3 border border-slate-800">
            <div className="text-[10px] uppercase text-slate-400">Sent / Received</div>
            <div className="mt-0.5 font-mono text-rose-300">-{formatCurrency(summary.totalSent)}</div>
            <div className="font-mono text-emerald-300">+{formatCurrency(summary.totalReceived)}</div>
          </div>
          <div className="rounded-xl bg-slate-950/80 p-3 border border-slate-800">
            <div className="text-[10px] uppercase text-slate-400">Linked Items</div>
            <div className="mt-0.5 font-mono text-white">
              {summary.txCount} Tx • {summary.caseCount} Cases • {summary.noticeCount} Notices
            </div>
          </div>
        </div>

        {/* Section Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3 border-b border-slate-800 pb-2.5 bg-slate-950/40">
          <div className="inline-flex rounded-xl bg-slate-950 p-1 border border-slate-800 text-xs">
            <button
              type="button"
              onClick={() => setSection('transactions')}
              className={`rounded-lg px-3 py-1 font-medium ${
                section === 'transactions' ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              Transactions ({data.transactions.length})
            </button>
            <button
              type="button"
              onClick={() => setSection('cases')}
              className={`rounded-lg px-3 py-1 font-medium ${
                section === 'cases' ? 'bg-amber-500/20 text-amber-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              Cases ({data.findings.length})
            </button>
            <button
              type="button"
              onClick={() => setSection('notices')}
              className={`rounded-lg px-3 py-1 font-medium ${
                section === 'notices' ? 'bg-purple-500/20 text-purple-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              Bank Notices ({data.notices.length})
            </button>
            <button
              type="button"
              onClick={() => setSection('audit')}
              className={`rounded-lg px-3 py-1 font-medium ${
                section === 'audit' ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              Audit ({data.auditLog.length})
            </button>
          </div>

          {section === 'transactions' && (
            <div className="inline-flex rounded-lg bg-slate-950 p-0.5 border border-slate-800 text-[11px]">
              {['all', 'sent', 'received'].map((dir) => (
                <button
                  key={dir}
                  type="button"
                  onClick={() => setTxDirection(dir)}
                  className={`rounded-md px-2.5 py-1 capitalize ${
                    txDirection === dir ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {dir}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-auto p-4 text-xs">
          {section === 'transactions' && (
            <div className="rounded-xl border border-slate-800 overflow-hidden">
              <table className="w-full text-left">
                <thead className="bg-slate-950 text-slate-400">
                  <tr>
                    <th className="px-3 py-2">Tx ID</th>
                    <th className="px-3 py-2">Direction</th>
                    <th className="px-3 py-2">Counterparty</th>
                    <th className="px-3 py-2">Channel</th>
                    <th className="px-3 py-2 text-right">Amount</th>
                    <th className="px-3 py-2">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {filteredTxs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                        No transactions for {accountId}.
                      </td>
                    </tr>
                  ) : (
                    filteredTxs.map((tx) => {
                      const isSent = tx.from === accountId;
                      const peerId = isSent ? tx.to : tx.from;
                      return (
                        <tr key={tx.txId} className="hover:bg-slate-800/30">
                          <td className="px-3 py-2 font-mono text-cyan-300">{tx.txId}</td>
                          <td className="px-3 py-2">
                            {isSent ? (
                              <span className="inline-flex items-center gap-1 text-rose-300">
                                <ArrowUpRight className="h-3 w-3" /> Sent
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-emerald-300">
                                <ArrowDownLeft className="h-3 w-3" /> In
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            <button
                              type="button"
                              onClick={() => onSelectAccount?.(peerId)}
                              className="font-mono text-cyan-300 underline decoration-cyan-500/40 hover:text-cyan-200"
                            >
                              {formatAccountDisplayLabel(peerId)}
                            </button>
                          </td>
                          <td className="px-3 py-2">{tx.channel}</td>
                          <td
                            className={`px-3 py-2 text-right font-mono font-semibold ${
                              isSent ? 'text-rose-300' : 'text-emerald-300'
                            }`}
                          >
                            {isSent ? '-' : '+'}
                            {formatCurrency(tx.amount)}
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] text-slate-400">
                            {new Date(tx.timestamp).toISOString().slice(11, 19)}Z
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}

          {section === 'cases' && (
            <div className="space-y-3">
              {data.findings.length === 0 ? (
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-6 text-center text-slate-500">
                  No cases associated with {accountId}.
                </div>
              ) : (
                data.findings.map((f) => (
                  <div key={f.caseId} className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 font-mono font-bold text-cyan-300">
                        <FileWarning className="h-3.5 w-3.5 text-amber-400" />
                        {f.caseId}
                      </span>
                      <span className="font-mono text-slate-300">
                        Role: {f.accountId === accountId ? 'Primary Subject' : 'Related Counterparty'} • Rule Risk:{' '}
                        {f.ruleRisk}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {f.reasons.map((r) => (
                        <TypologyBadge key={r} ruleName={r} compact />
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {section === 'notices' && (
            <div className="space-y-3">
              {data.notices.length === 0 ? (
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-6 text-center text-slate-500">
                  No inter-bank notices referencing {accountId}.
                </div>
              ) : (
                data.notices.map((n) => (
                  <div key={n.noticeId} className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 font-mono font-bold text-cyan-300">
                        <Inbox className="h-3.5 w-3.5" /> {n.noticeId} ({n.caseId})
                      </span>
                      <span className="rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] font-semibold">
                        {n.status}
                      </span>
                    </div>
                    <div className="text-slate-300">
                      {n.fromBank} → {n.toBank} • Sent {formatCurrency(n.amountSent)} (Provable{' '}
                      {formatCurrency(n.provable)})
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {section === 'audit' && (
            <div className="space-y-2">
              {data.auditLog.length === 0 ? (
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-6 text-center text-slate-500">
                  No audit entries linked to {accountId} yet.
                </div>
              ) : (
                data.auditLog.map((e) => (
                  <div
                    key={e.eventId}
                    className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2"
                  >
                    <span className="inline-flex items-center gap-2 font-mono text-slate-200">
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                      {e.eventId} • {e.action} ({e.targetId})
                    </span>
                    <span className="font-mono text-[11px] text-slate-400">{e.timestamp}</span>
                  </div>
                ))
              )}
            </div>
          )}

          {section === 'investigate' && (
            <AccountInvestigatePanel
              accountId={accountId}
              account={account}
              accounts={accounts}
              transactions={transactions}
              accountFindings={data.findings}
              findings={findings}
              decisionStore={decisionStore}
              onRecordAudit={onRecordAudit}
            />
          )}
        </div>
      </div>
    </div>
  );
}

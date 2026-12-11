import React, { useMemo, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Clock, RotateCcw, Send, Zap } from 'lucide-react';
import { SUPPORTED_CHANNELS } from '../bankStore.js';
import { formatCurrency } from '../utils/typology.js';
import { useAccountInspect } from './TypologyBadge.jsx';

const SCRIPTED_TRANSFERS = [
  {
    id: 'script-kyc',
    label: 'KYC Trail ₹1.2L (A19 → A14)',
    from: 'A19',
    to: 'A14',
    amount: 120000,
    channel: 'NEFT',
    note: 'Demo KYC inflow'
  },
  {
    id: 'script-structuring',
    label: 'Tranche ₹45k (A05 → A07)',
    from: 'A05',
    to: 'A07',
    amount: 45000,
    channel: 'IMPS',
    note: 'Demo sub-50k tranche'
  },
  {
    id: 'script-cycle',
    label: 'Cycle Leg ₹1.0L (A01 → A02)',
    from: 'A01',
    to: 'A02',
    amount: 100000,
    channel: 'RTGS',
    note: 'Demo high-value transfer'
  }
];

export default function CustomerDashboard({
  accounts,
  transactions,
  simulatedTime,
  totalSystemMoney,
  onSubmitTransfer,
  onResetDemo,
  onAdvanceTime
}) {
  const [selectedAccountId, setSelectedAccountId] = useState(accounts[0]?.accountId || 'ACC-1001');
  const [receiverId, setReceiverId] = useState(accounts[1]?.accountId || 'ACC-1002');
  const [amount, setAmount] = useState('25000');
  const [channel, setChannel] = useState('IMPS');
  const [note, setNote] = useState('');
  const [txTab, setTxTab] = useState('recent');
  const [feedback, setFeedback] = useState(null);
  const onInspectAccount = useAccountInspect();

  const selectedAccount = useMemo(
    () => accounts.find((a) => a.accountId === selectedAccountId) || accounts[0],
    [accounts, selectedAccountId]
  );

  const accountTransactions = useMemo(() => {
    const id = selectedAccount?.accountId;
    return [...transactions]
      .filter((tx) => tx.from === id || tx.to === id)
      .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  }, [transactions, selectedAccount]);

  const sentTransactions = useMemo(
    () => accountTransactions.filter((tx) => tx.from === selectedAccount?.accountId),
    [accountTransactions, selectedAccount]
  );

  const receivedTransactions = useMemo(
    () => accountTransactions.filter((tx) => tx.to === selectedAccount?.accountId),
    [accountTransactions, selectedAccount]
  );

  const displayedTransactions =
    txTab === 'sent'
      ? sentTransactions
      : txTab === 'received'
        ? receivedTransactions
        : accountTransactions;

  function handleTransferSubmit(e) {
    e.preventDefault();
    const res = onSubmitTransfer({
      from: selectedAccount.accountId,
      to: receiverId,
      amount: Number(amount),
      channel,
      note
    });
    if (res.ok) {
      setFeedback({
        type: 'success',
        message: `${res.tx.txId}: ${formatCurrency(res.tx.amount)} → ${res.tx.to} (${res.tx.channel})`
      });
      setNote('');
    } else {
      setFeedback({ type: 'error', message: res.reason });
    }
  }

  function runScriptedTransfer(script) {
    setSelectedAccountId(script.from);
    setReceiverId(script.to);
    setAmount(String(script.amount));
    setChannel(script.channel);
    setNote(script.note);
    const res = onSubmitTransfer({
      from: script.from,
      to: script.to,
      amount: script.amount,
      channel: script.channel,
      note: script.note
    });
    setFeedback(
      res.ok
        ? { type: 'success', message: `${res.tx.txId} executed (${script.label})` }
        : { type: 'error', message: res.reason }
    );
  }

  return (
    <div className="space-y-4">
      {/* Compact Status Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <span className="rounded-md bg-amber-500/20 px-2 py-0.5 text-[11px] font-bold tracking-wider text-amber-300 border border-amber-500/40">
            SIMULATED – NO REAL MONEY
          </span>
          <span className="text-xs text-slate-300 hidden sm:inline">
            Pool: <strong className="font-mono text-white">{formatCurrency(totalSystemMoney)}</strong>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950/80 px-2.5 py-1 font-mono text-[11px] text-slate-300">
            <Clock className="h-3 w-3 text-cyan-400" />
            {new Date(simulatedTime).toISOString().slice(11, 19)}Z
          </span>
          <button
            type="button"
            onClick={() => onAdvanceTime(15)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
          >
            +15m
          </button>
          <button
            type="button"
            onClick={() => onAdvanceTime(60)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
          >
            +1h
          </button>
          <button
            type="button"
            onClick={() => {
              onResetDemo();
              setFeedback({ type: 'success', message: 'Demo reset complete.' });
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25"
          >
            <RotateCcw className="h-3 w-3" />
            Reset Demo
          </button>
        </div>
      </div>

      {/* Main Grid */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Account & Ledger */}
        <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4 lg:col-span-8 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <select
                aria-label="Demo Customer Account Selector"
                value={selectedAccount?.accountId || ''}
                onChange={(e) => setSelectedAccountId(e.target.value)}
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-medium text-slate-100 focus:border-cyan-500 focus:outline-none"
              >
                {accounts.map((acc) => (
                  <option key={acc.accountId} value={acc.accountId}>
                    {acc.accountId} • {acc.holderName} ({acc.bankName})
                  </option>
                ))}
              </select>
              {selectedAccount && (
                <span className="rounded-full border border-slate-700 bg-slate-800/80 px-2.5 py-0.5 text-[11px] font-medium text-slate-300">
                  {selectedAccount.status}
                </span>
              )}
            </div>

            {selectedAccount && (
              <div className="text-right">
                <div className="text-[11px] uppercase tracking-wider text-slate-400">Balance</div>
                <div className="text-xl font-bold tabular-nums text-emerald-400">
                  {formatCurrency(selectedAccount.balance)}
                </div>
              </div>
            )}
          </div>

          {selectedAccount && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-xs">
              <div className="rounded-xl bg-slate-950/70 px-3 py-2 border border-slate-800/80">
                <span className="text-[10px] uppercase text-slate-500">Account ID</span>
                <div>
                  <button
                    type="button"
                    onClick={() => onInspectAccount?.(selectedAccount.accountId)}
                    title={`Click to view only ${selectedAccount.accountId} details`}
                    className="font-mono font-semibold text-cyan-300 underline decoration-cyan-500/40 hover:text-cyan-200 cursor-pointer"
                  >
                    {selectedAccount.accountId}
                  </button>
                </div>
              </div>
              <div className="rounded-xl bg-slate-950/70 px-3 py-2 border border-slate-800/80">
                <span className="text-[10px] uppercase text-slate-500">Holder</span>
                <div className="truncate font-medium text-white">{selectedAccount.holderName}</div>
              </div>
              <div className="rounded-xl bg-slate-950/70 px-3 py-2 border border-slate-800/80">
                <span className="text-[10px] uppercase text-slate-500">Bank</span>
                <div className="truncate text-slate-200">{selectedAccount.bankName}</div>
              </div>
              <div className="rounded-xl bg-slate-950/70 px-3 py-2 border border-slate-800/80">
                <span className="text-[10px] uppercase text-slate-500">Type / KYC</span>
                <div className="font-mono text-slate-200">
                  {selectedAccount.accountType} • {selectedAccount.kycTier}
                </div>
              </div>
            </div>
          )}

          {/* Ledger Filter & Table */}
          <div>
            <div className="flex items-center justify-between border-b border-slate-800 pb-2 mb-2">
              <div className="inline-flex rounded-lg bg-slate-950 p-0.5 border border-slate-800 text-xs">
                {[
                  { id: 'recent', label: `Recent (${accountTransactions.length})` },
                  { id: 'sent', label: `Sent (${sentTransactions.length})` },
                  { id: 'received', label: `Received (${receivedTransactions.length})` }
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setTxTab(tab.id)}
                    className={`rounded-md px-2.5 py-1 font-medium transition ${
                      txTab === tab.id ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="max-h-60 overflow-auto rounded-xl border border-slate-800/80">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950/90 text-slate-400 sticky top-0">
                  <tr>
                    <th className="px-3 py-2">Tx ID</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Peer</th>
                    <th className="px-3 py-2">Channel</th>
                    <th className="px-3 py-2 text-right">Amount</th>
                    <th className="px-3 py-2">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {displayedTransactions.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                        No transactions
                      </td>
                    </tr>
                  ) : (
                    displayedTransactions.map((tx) => {
                      const isSent = tx.from === selectedAccount?.accountId;
                      return (
                        <tr key={tx.txId} className="hover:bg-slate-800/30">
                          <td className="px-3 py-2 font-mono text-slate-200">{tx.txId}</td>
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
                          <td className="px-3 py-2 font-mono text-slate-300">
                            <button
                              type="button"
                              onClick={() => onInspectAccount?.(isSent ? tx.to : tx.from)}
                              className="font-mono text-cyan-300 underline decoration-cyan-500/40 hover:text-cyan-200 cursor-pointer"
                            >
                              {isSent ? tx.to : tx.from}
                            </button>
                          </td>
                          <td className="px-3 py-2">
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
                              {tx.channel}
                            </span>
                          </td>
                          <td
                            className={`px-3 py-2 text-right font-mono tabular-nums font-semibold ${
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
          </div>
        </div>

        {/* Transfer Panel */}
        <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4 lg:col-span-4 flex flex-col justify-between space-y-4">
          <form onSubmit={handleTransferSubmit} className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Send Money</h2>
              <span className="font-mono text-[11px] text-cyan-300">From: {selectedAccount?.accountId}</span>
            </div>

            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Receiver</label>
              <select
                aria-label="Receiver Account"
                value={receiverId}
                onChange={(e) => setReceiverId(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
              >
                {accounts.map((acc) => (
                  <option key={acc.accountId} value={acc.accountId}>
                    {acc.accountId} — {acc.holderName}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Amount (INR)</label>
                <input
                  aria-label="Transfer Amount"
                  type="number"
                  min="1"
                  step="any"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                  required
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Channel</label>
                <select
                  aria-label="Payment Channel"
                  value={channel}
                  onChange={(e) => setChannel(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                >
                  {SUPPORTED_CHANNELS.map((ch) => (
                    <option key={ch} value={ch}>
                      {ch}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Memo (optional)"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
            />

            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-600 to-sky-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:from-cyan-500 hover:to-sky-500 transition"
            >
              <Send className="h-3.5 w-3.5" />
              Submit Transfer
            </button>
          </form>

          {feedback && (
            <div
              className={`rounded-xl border px-3 py-2 text-xs ${
                feedback.type === 'success'
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                  : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
              }`}
            >
              {feedback.message}
            </div>
          )}

          {/* Compact Scripted Chips */}
          <div className="border-t border-slate-800/80 pt-3">
            <div className="flex items-center gap-1 text-[11px] font-medium text-slate-400 mb-2">
              <Zap className="h-3 w-3 text-amber-400" />
              Quick Demo Transfers
            </div>
            <div className="flex flex-wrap gap-1.5">
              {SCRIPTED_TRANSFERS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => runScriptedTransfer(s)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:border-cyan-500/50 hover:text-cyan-200 transition"
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

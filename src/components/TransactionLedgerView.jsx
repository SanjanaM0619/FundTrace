import React, { useMemo, useState } from 'react';
import { ArrowRight, Eye, Search, Sparkles } from 'lucide-react';
import { formatCurrency } from '../utils/typology.js';
import { filterTransactionsBySource } from '../integration/paydemoAdapter.js';
import { MaskedAccountTag } from './TypologyBadge.jsx';

export function sortTransactionsNewestFirst(transactions = []) {
  return [...transactions].sort((a, b) => {
    const tA = Date.parse(a.timestamp || '') || 0;
    const tB = Date.parse(b.timestamp || '') || 0;
    if (tB !== tA) return tB - tA;
    return String(b.txId ?? b.id ?? '').localeCompare(String(a.txId ?? a.id ?? ''));
  });
}

export default function TransactionLedgerView({
  transactions = [],
  findings = [],
  baselineTxIds = new Set(),
  sourceFilter: controlledSourceFilter,
  onChangeSourceFilter,
  onOpenCaseEvidence,
  telemetryEvents = []
}) {
  const [filterMode, setFilterMode] = useState('all'); // 'all' | 'live' | 'flagged' | 'unflagged'
  const [internalSourceFilter, setInternalSourceFilter] = useState('all');
  const sourceFilter = controlledSourceFilter ?? internalSourceFilter;
  const setSourceFilter = onChangeSourceFilter ?? setInternalSourceFilter;
  const [searchQuery, setSearchQuery] = useState('');

  const txCaseMap = useMemo(() => {
    const map = new Map();
    for (const f of findings) {
      const ids = new Set([...(f.evidenceTxIds || []), ...(f.trailIds || [])]);
      for (const txId of ids) {
        if (!map.has(txId)) map.set(txId, []);
        map.get(txId).push(f.caseId);
      }
    }
    return map;
  }, [findings]);

  const sortedTxs = useMemo(
    () => sortTransactionsNewestFirst(filterTransactionsBySource(transactions, sourceFilter, baselineTxIds)),
    [transactions, sourceFilter, baselineTxIds]
  );

  const counts = useMemo(() => {
    let live = 0;
    let flagged = 0;
    for (const tx of sortedTxs) {
      const id = tx.txId ?? tx.id;
      if (!baselineTxIds.has(id)) live += 1;
      if (txCaseMap.has(id)) flagged += 1;
    }
    return {
      all: sortedTxs.length,
      live,
      flagged,
      unflagged: sortedTxs.length - flagged
    };
  }, [sortedTxs, baselineTxIds, txCaseMap]);

  const filteredTxs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sortedTxs.filter((tx) => {
      const id = tx.txId ?? tx.id;
      const isLive = !baselineTxIds.has(id);
      const isFlagged = txCaseMap.has(id);

      if (filterMode === 'live' && !isLive) return false;
      if (filterMode === 'flagged' && !isFlagged) return false;
      if (filterMode === 'unflagged' && isFlagged) return false;

      if (!q) return true;
      const hay = `${id} ${tx.from} ${tx.to} ${tx.fromUpi || ''} ${tx.toUpi || ''} ${tx.channel} ${tx.status} ${tx.originalStatus || ''} ${tx.note || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [sortedTxs, filterMode, searchQuery, baselineTxIds, txCaseMap]);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white">Shared Ledger Transactions ({sortedTxs.length})</h2>
            <p className="text-[11px] text-slate-400">
              Live feed from bankStore. Customer transfers and imported CSV rows appear here immediately alongside flagged fraud-trail transactions.
            </p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              id="investigator-tx-search"
              type="text"
              placeholder="Search Tx ID, account, note..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-2 text-xs">
          {[
            { id: 'all', label: `All (${counts.all})` },
            { id: 'live', label: `Live Transfers (${counts.live})` },
            { id: 'flagged', label: `Flagged in Cases (${counts.flagged})` },
            { id: 'unflagged', label: `Non-Flagged (${counts.unflagged})` }
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterMode(tab.id)}
              className={`rounded-lg px-3 py-1.5 font-medium transition ${
                filterMode === tab.id
                  ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                  : 'bg-slate-950 text-slate-400 border border-slate-800 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}

          <div className="ml-auto flex items-center gap-1.5">
            <span className="text-slate-400">Source:</span>
            {[
              { id: 'all', label: 'All' },
              { id: 'baseline', label: 'Baseline' },
              { id: 'paydemo', label: 'PayDemo' }
            ].map((src) => (
              <button
                key={src.id}
                type="button"
                onClick={() => setSourceFilter(src.id)}
                className={`rounded-lg px-2.5 py-1.5 font-medium transition ${
                  sourceFilter === src.id
                    ? 'bg-violet-500/20 text-violet-200 border border-violet-500/40'
                    : 'bg-slate-950 text-slate-400 border border-slate-800 hover:text-slate-200'
                }`}
              >
                {src.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-950/90 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-3 py-2.5">Tx ID</th>
                <th className="px-3 py-2.5">Timestamp</th>
                <th className="px-3 py-2.5">Sender → Receiver</th>
                <th className="px-3 py-2.5 text-right">Amount</th>
                <th className="px-3 py-2.5">Channel</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5">Classification</th>
                <th className="px-3 py-2.5">Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {filteredTxs.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                    No matching transactions found.
                  </td>
                </tr>
              ) : (
                filteredTxs.map((tx) => {
                  const txId = tx.txId ?? tx.id;
                  const isPayDemo = tx.externalSource === 'PAYDEMO' || tx.source === 'paydemo';
                  const isLive = !baselineTxIds.has(txId);
                  const linkedCases = txCaseMap.get(txId) || [];
                  return (
                    <tr
                      key={txId}
                      className={isLive ? 'bg-cyan-500/5 hover:bg-cyan-500/10' : 'hover:bg-slate-800/30'}
                    >
                      <td className="px-3 py-2.5 font-mono font-semibold text-cyan-300 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          {txId}
                          {isPayDemo ? (
                            <span className="inline-flex items-center gap-0.5 rounded-full border border-violet-400/50 bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-bold text-violet-200">
                              PAYDEMO SIMULATED
                            </span>
                          ) : (
                            isLive && (
                              <span className="inline-flex items-center gap-0.5 rounded-full border border-emerald-400/50 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                                <Sparkles className="h-2.5 w-2.5" /> LIVE
                              </span>
                            )
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                        {String(tx.timestamp || '').replace('T', ' ').slice(0, 19)}Z
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <MaskedAccountTag accountId={tx.from} displayLabel={tx.fromUpi || null} />
                          <ArrowRight className="h-3 w-3 text-slate-500" />
                          <MaskedAccountTag accountId={tx.to} displayLabel={tx.toUpi || null} />
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-white whitespace-nowrap">
                        {formatCurrency(tx.amount)}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                        {tx.channel}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase text-emerald-300">
                            {tx.status ?? 'settled'}
                          </span>
                          {isPayDemo && tx.originalStatus && (
                            <span className="rounded border border-violet-500/40 bg-violet-500/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-violet-200">
                              {tx.originalStatus}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        {linkedCases.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1">
                            {linkedCases.map((caseId) => (
                              <button
                                key={caseId}
                                type="button"
                                onClick={() => onOpenCaseEvidence?.(caseId)}
                                className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-200 hover:bg-amber-500/25"
                              >
                                <Eye className="h-2.5 w-2.5" /> {caseId}
                              </button>
                            ))}
                          </div>
                        ) : (
                          <span className="rounded-md border border-slate-700 bg-slate-800/70 px-2 py-0.5 text-[10px] text-slate-400">
                            UNFLAGGED
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-[11px] text-slate-400 max-w-[220px] truncate" title={tx.note || ''}>
                        {tx.note || '—'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {sourceFilter !== 'baseline' && telemetryEvents.length > 0 && (
        <div
          data-testid="paydemo-telemetry-list"
          className="rounded-2xl border border-amber-500/30 bg-slate-900/60 p-4 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-amber-200">
                PayDemo Non-Settled Telemetry ({telemetryEvents.length})
              </h3>
              <p className="text-[11px] text-slate-400">
                Pending and failed external PayDemo attempts (visible for investigator review, excluded from settled ledger balances and holds).
              </p>
            </div>
            <span className="rounded-full border border-violet-400/50 bg-violet-500/15 px-2 py-0.5 text-[10px] font-bold text-violet-200">
              PAYDEMO SIMULATED
            </span>
          </div>
          <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/60">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-slate-400 uppercase text-[10px]">
                <tr>
                  <th className="px-3 py-2">Tx ID</th>
                  <th className="px-3 py-2">Timestamp</th>
                  <th className="px-3 py-2">Sender → Receiver (UPI)</th>
                  <th className="px-3 py-2 text-right">Amount</th>
                  <th className="px-3 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {[...telemetryEvents].reverse().slice(0, 25).map((tel) => {
                  const telId = tel.txId ?? tel.id;
                  const origStatus = tel.originalStatus || String(tel.status || '').toUpperCase();
                  return (
                    <tr key={telId} className="hover:bg-slate-800/30">
                      <td className="px-3 py-2 font-mono text-amber-200 whitespace-nowrap">{telId}</td>
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                        {String(tel.timestamp || '').replace('T', ' ').slice(0, 19)}Z
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <MaskedAccountTag accountId={tel.from} displayLabel={tel.fromUpi || null} />
                          <ArrowRight className="h-3 w-3 text-slate-500" />
                          <MaskedAccountTag accountId={tel.to} displayLabel={tel.toUpi || null} />
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-slate-200 whitespace-nowrap">
                        {formatCurrency(tel.amount)}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                            origStatus === 'FAILED'
                              ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                              : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                          }`}
                        >
                          {origStatus}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import { AlertTriangle, Link2, PlugZap, Radio, Unplug } from 'lucide-react';
import { DEFAULT_PAYDEMO_BACKEND_URL } from '../integration/paydemoAdapter.js';

const STATUS_BADGE = {
  CONNECTED: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  CONNECTING: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300',
  RECONNECTING: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  ERROR: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
  DISCONNECTED: 'border-slate-700 bg-slate-800/80 text-slate-300'
};

export default function PayDemoFeedPanel({
  paydemoState,
  sourceFilter = 'all',
  onChangeSourceFilter,
  onConnect,
  onDisconnect
}) {
  const [urlInput, setUrlInput] = useState(
    paydemoState?.backendUrl || DEFAULT_PAYDEMO_BACKEND_URL
  );

  useEffect(() => {
    if (paydemoState?.backendUrl) {
      setUrlInput(paydemoState.backendUrl);
    }
  }, [paydemoState?.backendUrl]);

  const status = paydemoState?.connectionStatus || 'DISCONNECTED';
  const isActive = status === 'CONNECTED' || status === 'CONNECTING' || status === 'RECONNECTING';
  const settledCount = paydemoState?.settledCount ?? 0;
  const telemetryCount = paydemoState?.telemetryCount ?? 0;
  const lastSyncText = paydemoState?.lastSyncAt
    ? `${String(paydemoState.lastSyncAt).replace('T', ' ').slice(0, 19)}Z`
    : 'Never';

  return (
    <div
      data-testid="paydemo-feed-panel"
      className="no-print rounded-2xl border border-slate-800/90 bg-slate-900/60 p-3.5 space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Radio
            className={`h-4 w-4 ${
              status === 'CONNECTED' ? 'text-emerald-400 animate-pulse' : 'text-cyan-400'
            }`}
          />
          <span className="text-xs font-semibold text-white">PayDemo Simulated UPI Feed</span>
          <span
            data-testid="paydemo-connection-status"
            className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
              STATUS_BADGE[status] || STATUS_BADGE.DISCONNECTED
            }`}
          >
            {status}
          </span>
          <span className="rounded-md border border-slate-800 bg-slate-950 px-2 py-0.5 font-mono text-[10px] text-slate-300">
            Settled: {settledCount}
          </span>
          <span className="rounded-md border border-slate-800 bg-slate-950 px-2 py-0.5 font-mono text-[10px] text-slate-400">
            Telemetry (Pending/Failed): {telemetryCount}
          </span>
          <span className="text-[10px] text-slate-400 font-mono">Sync: {lastSyncText}</span>
        </div>

        {/* Source Filter */}
        <div className="flex items-center gap-1.5 text-[11px]" role="group" aria-label="Transaction Source Filter">
          <span className="text-slate-400 mr-1">Source:</span>
          {[
            { id: 'all', label: 'All' },
            { id: 'baseline', label: 'Baseline' },
            { id: 'paydemo', label: 'PayDemo' }
          ].map((opt) => (
            <button
              key={opt.id}
              id={`source-filter-${opt.id}`}
              type="button"
              onClick={() => onChangeSourceFilter?.(opt.id)}
              className={`rounded-lg border px-2.5 py-1 font-medium transition ${
                sourceFilter === opt.id
                  ? 'border-cyan-500/50 bg-cyan-500/20 text-cyan-200'
                  : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <Link2 className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
          <input
            id="paydemo-backend-url"
            aria-label="PayDemo Backend URL"
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="http://localhost:4000"
            className="w-full rounded-xl border border-slate-700 bg-slate-950 pl-8 pr-3 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
          />
        </div>
        <button
          id="paydemo-connect-btn"
          type="button"
          disabled={status === 'CONNECTING'}
          onClick={() => onConnect?.(urlInput)}
          className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
        >
          <PlugZap className="h-3.5 w-3.5" />
          {isActive ? 'Reconnect' : 'Enable & Connect'}
        </button>
        <button
          id="paydemo-disconnect-btn"
          type="button"
          disabled={status === 'DISCONNECTED'}
          onClick={() => onDisconnect?.()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white disabled:opacity-40"
        >
          <Unplug className="h-3.5 w-3.5" />
          Disconnect
        </button>
        <span className="text-[10px] text-slate-500">
          Inbound-only feed • Disconnecting preserves imported history • No auto-freeze
        </span>
      </div>

      {(paydemoState?.errorMessage || paydemoState?.warningMessage) && (
        <div
          data-testid="paydemo-status-message"
          className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-[11px] ${
            paydemoState.errorMessage
              ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
              : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
          }`}
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>{paydemoState.errorMessage || paydemoState.warningMessage}</span>
        </div>
      )}
    </div>
  );
}

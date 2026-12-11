import React, { useMemo } from 'react';
import { CheckCircle2, GitCompare, XCircle } from 'lucide-react';
import { runCaseCounterfactuals } from '../integration/gymAdapter.js';
import { TypologyBadge } from './TypologyBadge.jsx';

export default function CounterfactualPanel({ finding, accounts, transactions }) {
  const analysis = useMemo(
    () => runCaseCounterfactuals({ finding, accounts, transactions }),
    [finding, accounts, transactions]
  );

  if (!analysis.ok) {
    return (
      <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
        {analysis.error}
      </div>
    );
  }

  if (analysis.alertResults.length === 0) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 text-xs text-slate-400">
        No matching detection alerts found for counterfactual analysis.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {analysis.alertResults.map((group) => (
        <div
          key={group.flagId}
          className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-2 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <GitCompare className="h-3.5 w-3.5 text-cyan-400" />
              <TypologyBadge ruleName={group.rule} compact />
              <span className="font-mono text-slate-400">{group.accounts.join(', ')}</span>
            </div>
            <span className="font-mono text-[11px] text-slate-400">
              {group.items.length} validated change{group.items.length === 1 ? '' : 's'}
            </span>
          </div>

          {group.items.length === 0 ? (
            <div className="text-slate-500">
              No invariant-preserving counterfactual explanations available for this rule.
            </div>
          ) : (
            <div className="space-y-1.5">
              {group.items.map((item, idx) => (
                <div
                  key={idx}
                  className="flex items-start justify-between gap-3 rounded-lg border border-slate-800/80 bg-slate-900/70 px-3 py-2"
                >
                  <div className="space-y-0.5">
                    <div className="font-medium text-slate-200">{item.change}</div>
                    <div className="text-slate-400">{item.explanation}</div>
                  </div>
                  <span
                    className={`shrink-0 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                      item.stillFires
                        ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                        : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    }`}
                  >
                    {item.stillFires ? (
                      <>
                        <XCircle className="h-3 w-3" /> Still Fires
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="h-3 w-3" /> Cleared
                      </>
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

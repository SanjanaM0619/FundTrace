import React, { createContext, useContext } from 'react';
import {
  formatAccountDisplayLabel,
  isPayDemoAccountId,
  maskAccountId,
  resolveTypology
} from '../utils/typology.js';

export const AccountInspectContext = createContext(null);

export function useAccountInspect() {
  return useContext(AccountInspectContext);
}

export function TypologyBadge({ ruleName, compact = false }) {
  const meta = resolveTypology(ruleName);
  return (
    <span
      title={meta.shortDesc}
      className={`inline-flex items-center gap-1 rounded-full border font-medium ${
        compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-0.5 text-xs'
      } ${meta.badgeClass}`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-80" />
      {meta.label}
    </span>
  );
}

export function MaskedAccountTag({ accountId, showRawTooltip = true, displayLabel = null }) {
  const onInspectAccount = useAccountInspect();
  const isPayDemo = isPayDemoAccountId(accountId);
  const label = isPayDemo
    ? displayLabel || formatAccountDisplayLabel(accountId)
    : maskAccountId(accountId);

  if (onInspectAccount && accountId) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onInspectAccount(accountId);
        }}
        title={
          showRawTooltip
            ? isPayDemo
              ? `PayDemo UPI ${label} (${accountId})`
              : `Click to view only ${accountId} details`
            : label
        }
        className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-xs border transition cursor-pointer ${
          isPayDemo
            ? 'bg-violet-500/15 text-violet-200 border-violet-500/40 hover:border-violet-300 hover:bg-violet-500/25'
            : 'bg-slate-800 text-cyan-300 border-slate-700 hover:border-cyan-400 hover:bg-slate-700/80'
        }`}
      >
        {label}
      </button>
    );
  }

  return (
    <span
      title={showRawTooltip ? `ID: ${accountId}` : label}
      className={`inline-flex items-center rounded px-2 py-0.5 font-mono text-xs border ${
        isPayDemo
          ? 'bg-violet-500/15 text-violet-200 border-violet-500/40'
          : 'bg-slate-800 text-slate-200 border-slate-700'
      }`}
    >
      {label}
    </span>
  );
}

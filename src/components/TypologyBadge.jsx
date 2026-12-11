import React, { createContext, useContext } from 'react';
import { resolveTypology, maskAccountId } from '../utils/typology.js';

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

export function MaskedAccountTag({ accountId, showRawTooltip = true }) {
  const onInspectAccount = useAccountInspect();
  const masked = maskAccountId(accountId);

  if (onInspectAccount && accountId) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onInspectAccount(accountId);
        }}
        title={showRawTooltip ? `Click to view only ${accountId} details` : masked}
        className="inline-flex items-center rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-cyan-300 border border-slate-700 hover:border-cyan-400 hover:bg-slate-700/80 transition cursor-pointer"
      >
        {masked}
      </button>
    );
  }

  return (
    <span
      title={showRawTooltip ? `Masked ID for ${accountId}` : masked}
      className="inline-flex items-center rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-slate-200 border border-slate-700"
    >
      {masked}
    </span>
  );
}

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  History,
  Info,
  Scale,
  ShieldAlert
} from 'lucide-react';
import {
  buildProportionateNotice,
  computeProportionateInvestigation
} from '../integration/proportionateAdapter.js';
import { proportionateDecisionStore } from '../integration/proportionateDecisionStore.js';

function formatInr(amount) {
  const num = Number(amount || 0);
  const rounded = Math.round((num + Number.EPSILON) * 100) / 100;
  const sign = rounded < 0 ? '-' : '';
  return `${sign}₹${Math.abs(rounded).toLocaleString('en-IN', {
    maximumFractionDigits: 2
  })}`;
}

function formatUtcTimestamp(tsValue) {
  if (typeof tsValue === 'string' && tsValue.trim()) {
    const ms = Date.parse(tsValue);
    if (Number.isFinite(ms)) {
      return `${new Date(ms).toISOString().replace('T', ' ').slice(0, 19)} UTC`;
    }
  }
  if (typeof tsValue === 'number' && Number.isFinite(tsValue)) {
    return `${new Date(tsValue).toISOString().replace('T', ' ').slice(0, 19)} UTC`;
  }
  return 'N/A';
}

const DECISION_OPTIONS = [
  {
    id: 'PROPORTIONATE_HOLD_CONFIRMED',
    label: 'Confirm Proportional Hold',
    description: 'Adopt the calculated multi-hop recommended proportional hold (written reason optional).'
  },
  {
    id: 'LOWER_HOLD_TO_PROVABLE',
    label: 'Lower Hold to Provable Floor',
    description: 'Set hold strictly to the indisputable worst-case provable amount (written reason required).'
  },
  {
    id: 'ADVISORY_FULL_HOLD_OVERRIDE',
    label: 'Advisory Full Hold Override',
    description: 'Recommend holding full positive equity max(0, balance) for review (written reason required).'
  }
];

export default function AccountInvestigatePanel({
  accountId,
  account = null,
  accounts = [],
  transactions = [],
  accountFindings = [],
  findings = [],
  decisionStore = proportionateDecisionStore,
  onRecordAudit = null,
  computeInvestigation = computeProportionateInvestigation
}) {
  const hasDirectFinding = Array.isArray(accountFindings) && accountFindings.length > 0;
  const primaryAccountFinding = hasDirectFinding ? accountFindings[0] : null;

  const [scope, setScope] = useState('global'); // 'global' | 'case'
  const [selectedAction, setSelectedAction] = useState('PROPORTIONATE_HOLD_CONFIRMED');
  const [reasonInput, setReasonInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveSuccess, setSaveSuccess] = useState('');
  const [auditWarning, setAuditWarning] = useState('');
  const [historyVersion, setHistoryVersion] = useState(0);

  useEffect(() => {
    setScope('global');
    setSelectedAction('PROPORTIONATE_HOLD_CONFIRMED');
    setReasonInput('');
    setSaveError('');
    setSaveSuccess('');
    setAuditWarning('');
  }, [accountId]);

  const effectiveScope = scope === 'case' && hasDirectFinding ? 'case' : 'global';
  const investigateRunner =
    typeof computeInvestigation === 'function' ? computeInvestigation : computeProportionateInvestigation;

  const investigation = useMemo(
    () =>
      investigateRunner({
        accountId,
        accounts,
        transactions,
        finding: primaryAccountFinding,
        findings,
        scope: effectiveScope
      }),
    [investigateRunner, accountId, accounts, transactions, primaryAccountFinding, findings, effectiveScope]
  );

  const storageStatus = useMemo(
    () => decisionStore?.getStorageStatus?.() ?? null,
    [decisionStore, historyVersion, accountId]
  );

  const decisionHistory = useMemo(
    () => (accountId ? decisionStore?.getDecisionsForAccount?.(accountId) || [] : []),
    [decisionStore, accountId, historyVersion]
  );

  const { holdSummary, policies, accountMeta, seedTxIds, leads, ledgerSteps, separabilityHint } =
    investigation;

  const positiveBalance = Math.max(0, Number(holdSummary.balance || 0));
  const canLowerToProvable =
    holdSummary.hold > holdSummary.provable && holdSummary.contested > 0;

  useEffect(() => {
    if (selectedAction === 'LOWER_HOLD_TO_PROVABLE' && !canLowerToProvable) {
      setSelectedAction('PROPORTIONATE_HOLD_CONFIRMED');
    }
  }, [selectedAction, canLowerToProvable]);

  const activeHold =
    selectedAction === 'LOWER_HOLD_TO_PROVABLE'
      ? holdSummary.provable
      : selectedAction === 'ADVISORY_FULL_HOLD_OVERRIDE'
        ? positiveBalance
        : holdSummary.hold;

  const activeContested = Math.max(0, Math.round((activeHold - holdSummary.provable) * 100) / 100);
  const activeFree = Math.max(0, Math.round((positiveBalance - activeHold) * 100) / 100);

  const involvedTxIds = useMemo(() => {
    const stepIds = (ledgerSteps || [])
      .filter((s) => s.hi > 0 || s.isSeed)
      .map((s) => s.txId)
      .filter(Boolean);
    if (stepIds.length > 0) return [...new Set(stepIds)];
    return Array.isArray(seedTxIds) ? seedTxIds : [];
  }, [ledgerSteps, seedTxIds]);

  const caseEvidenceIds = useMemo(() => {
    const out = [];
    const seen = new Set();
    for (const f of accountFindings || []) {
      for (const id of f?.evidenceTxIds || []) {
        if (id && !seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      }
    }
    return out;
  }, [accountFindings]);

  const generatedNotice = useMemo(
    () =>
      buildProportionateNotice(
        {
          holderName: accountMeta?.holderName || account?.holderName || accountId,
          name: accountMeta?.holderName || account?.holderName || accountId,
          bank: accountMeta?.bank || account?.bankName || 'Simulated Bank',
          bankName: accountMeta?.bank || account?.bankName || 'Simulated Bank'
        },
        {
          hold: activeHold,
          free: activeFree,
          balance: holdSummary.balance
        },
        involvedTxIds
      ),
    [accountMeta, account, accountId, activeHold, activeFree, holdSummary.balance, involvedTxIds]
  );

  // Fund Tank percentages against positive equity when positiveBalance > 0
  const provablePct = positiveBalance > 0 ? Math.min(100, (holdSummary.provable / positiveBalance) * 100) : 0;
  const contestedPct = positiveBalance > 0 ? Math.min(100 - provablePct, (holdSummary.contested / positiveBalance) * 100) : 0;
  const freePct = Math.max(0, 100 - provablePct - contestedPct);

  const isNegativeOpening =
    typeof accountMeta?.derivedOpeningBalance === 'number' && accountMeta.derivedOpeningBalance < 0;

  async function handleSaveDecision(e) {
    e?.preventDefault?.();
    setSaveError('');
    setSaveSuccess('');
    setAuditWarning('');

    if (selectedAction === 'LOWER_HOLD_TO_PROVABLE' && !canLowerToProvable) {
      setSaveError('Cannot lower hold to provable when recommended hold already equals provable.');
      return;
    }

    const trimmedReason = reasonInput.trim();
    if (
      (selectedAction === 'LOWER_HOLD_TO_PROVABLE' || selectedAction === 'ADVISORY_FULL_HOLD_OVERRIDE') &&
      trimmedReason.length === 0
    ) {
      setSaveError(`A non-empty written reason is required for ${selectedAction}.`);
      return;
    }

    setSaving(true);
    try {
      const saveResult = decisionStore.saveDecision({
        accountId,
        decisionKind: selectedAction,
        hold: activeHold,
        recommendedHold: holdSummary.hold,
        provable: holdSummary.provable,
        contested: activeContested,
        free: activeFree,
        balance: holdSummary.balance,
        evidenceTxIds: involvedTxIds,
        investigation,
        reason: trimmedReason,
        actor: 'INVESTIGATOR',
        notice: generatedNotice
      });

      if (!saveResult?.ok) {
        setSaveError(
          saveResult?.error ||
            (Array.isArray(saveResult?.errors) && saveResult.errors.join(' ')) ||
            'Failed to save advisory decision.'
        );
        return;
      }

      setHistoryVersion((v) => v + 1);
      setReasonInput('');
      setSaveSuccess(
        `Saved ${saveResult.decision.decisionId} (${saveResult.decision.decisionKind}) for ${accountId}: Hold ${formatInr(saveResult.decision.hold)}, Free ${formatInr(saveResult.decision.free)} — advisory record only.`
      );

      if (typeof onRecordAudit === 'function') {
        try {
          const auditOutcome = await onRecordAudit({
            actor: saveResult.decision.actor,
            action: 'PROPORTIONATE_DECISION_SAVED',
            targetId: accountId,
            details: {
              decisionId: saveResult.decision.decisionId,
              decisionKind: saveResult.decision.decisionKind,
              hold: saveResult.decision.hold,
              provable: saveResult.decision.provable,
              contested: saveResult.decision.contested,
              free: saveResult.decision.free,
              timestamp: saveResult.decision.createdAt,
              advisoryOnly: true
            }
          });
          if (auditOutcome && auditOutcome.ok === false) {
            setAuditWarning(
              `Advisory decision ${saveResult.decision.decisionId} was saved, but audit log recording returned a failure.`
            );
          }
        } catch (auditErr) {
          setAuditWarning(
            `Advisory decision ${saveResult.decision.decisionId} was saved, though audit logging failed: ${auditErr?.message || 'Audit error'}.`
          );
        }
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div data-testid="account-investigate-panel" className="space-y-4 text-xs text-slate-200">
      {/* Advisory & Scope Header */}
      <div className="rounded-xl border border-indigo-500/40 bg-indigo-500/10 p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Scale className="h-4 w-4 text-indigo-300" />
            <span className="font-semibold text-white">
              Proportional Fund-Hold Investigation — {accountId} ({accountMeta?.holderName || accountId})
            </span>
          </div>
          <span className="rounded-full border border-indigo-400/50 bg-indigo-500/20 px-2.5 py-0.5 text-[10px] font-semibold text-indigo-200">
            ADVISORY ONLY • NO AUTO-FREEZE
          </span>
        </div>

        {/* Scope Selector */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-indigo-500/20">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Investigation Seed Scope">
            <span className="text-[11px] text-slate-300 mr-1">Trail Scope:</span>
            <button
              type="button"
              data-testid="scope-global-btn"
              onClick={() => setScope('global')}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                effectiveScope === 'global'
                  ? 'border-cyan-400/60 bg-cyan-500/20 text-cyan-200'
                  : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-white'
              }`}
            >
              Global Detection Trail
            </button>
            <button
              type="button"
              data-testid="scope-case-btn"
              disabled={!hasDirectFinding}
              onClick={() => setScope('case')}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-40 disabled:cursor-not-allowed ${
                effectiveScope === 'case'
                  ? 'border-amber-400/60 bg-amber-500/20 text-amber-200'
                  : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-white'
              }`}
            >
              Active Case Trail {hasDirectFinding ? `(${primaryAccountFinding.caseId})` : '(Unavailable)'}
            </button>
          </div>
          <span className="text-[11px] text-slate-400">
            Global uses system-wide trail seeds; Active Case restricts seeds to this case finding (results may differ).
          </span>
        </div>
      </div>

      {/* Storage Recovery Warning (if corrupted storage detected by Phase 2 store) */}
      {storageStatus?.recoveryRequired && (
        <div
          data-testid="storage-recovery-banner"
          className="flex items-start gap-2 rounded-xl border border-rose-500/50 bg-rose-500/15 px-3 py-2.5 text-rose-200"
        >
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Storage Recovery Required ({storageStatus.lastError?.code || 'CORRUPT_STORAGE'})</div>
            <div className="text-[11px] text-rose-300">
              {storageStatus.lastError?.message || 'Existing decision storage payload is protected; saving new decisions is blocked until recovery.'}
            </div>
          </div>
        </div>
      )}

      {/* Negative Opening Balance Warning (e.g. A26) */}
      {isNegativeOpening && (
        <div
          data-testid="negative-opening-warning"
          className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-200"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>
            Historical overdraft / negative opening balance detected ({formatInr(accountMeta.derivedOpeningBalance)}).
            Step-level deficit absorption prevents clean/repaid debt from inflating suspicious holds above positive equity.
          </span>
        </div>
      )}

      {/* Fund Tank Breakdown */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-white">Proportional Fund Tank Breakdown</h3>
          <span className="rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-300">
            Separability: {separabilityHint ? (separabilityHint.mixed ? 'MIXED' : 'SEPARABLE') : 'N/A'}
          </span>
        </div>

        {/* Stacked Tank Bar */}
        <div className="h-3.5 w-full overflow-hidden rounded-full bg-slate-900 border border-slate-800 flex">
          <div
            style={{ width: `${provablePct}%` }}
            className="bg-rose-500/80 transition-all"
            title={`Provable: ${formatInr(holdSummary.provable)}`}
          />
          <div
            style={{ width: `${contestedPct}%` }}
            className="bg-amber-400/80 transition-all"
            title={`Contested: ${formatInr(holdSummary.contested)}`}
          />
          <div
            style={{ width: `${freePct}%` }}
            className="bg-emerald-500/75 transition-all"
            title={`Free: ${formatInr(holdSummary.free)}`}
          />
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
            <div className="text-[10px] uppercase text-slate-400">Opening Balance</div>
            <div
              data-testid="fundtank-opening"
              className={`mt-0.5 font-mono font-bold ${isNegativeOpening ? 'text-amber-300' : 'text-slate-100'}`}
            >
              {formatInr(accountMeta?.derivedOpeningBalance ?? 0)}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
            <div className="text-[10px] uppercase text-slate-400">Current Balance</div>
            <div data-testid="fundtank-balance" className="mt-0.5 font-mono font-bold text-white">
              {formatInr(holdSummary.balance)}
            </div>
          </div>
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5">
            <div className="text-[10px] uppercase text-rose-300">Provable (sMin)</div>
            <div data-testid="fundtank-provable" className="mt-0.5 font-mono font-bold text-rose-200">
              {formatInr(holdSummary.provable)}
            </div>
          </div>
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5">
            <div className="text-[10px] uppercase text-amber-300">Contested</div>
            <div data-testid="fundtank-contested" className="mt-0.5 font-mono font-bold text-amber-200">
              {formatInr(holdSummary.contested)}
            </div>
          </div>
          <div className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 p-2.5">
            <div className="text-[10px] uppercase text-cyan-300">Recommended Hold</div>
            <div data-testid="fundtank-hold" className="mt-0.5 font-mono font-bold text-cyan-200">
              {formatInr(holdSummary.hold)}
            </div>
          </div>
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5">
            <div className="text-[10px] uppercase text-emerald-300">Free Balance</div>
            <div data-testid="fundtank-free" className="mt-0.5 font-mono font-bold text-emerald-200">
              {formatInr(holdSummary.free)}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
            <div className="text-[10px] uppercase text-slate-400">Multi-Hop FIFO / LIBR</div>
            <div data-testid="fundtank-fifo-libr" className="mt-0.5 font-mono text-slate-200">
              {formatInr(policies.fifo)} / {formatInr(policies.libr)}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
            <div className="text-[10px] uppercase text-slate-400">Single-Account Envelope</div>
            <div data-testid="fundtank-envelope" className="mt-0.5 font-mono text-slate-300">
              [{formatInr(policies.envelopeDirectTrail?.min ?? 0)}, {formatInr(policies.envelopeDirectTrail?.max ?? 0)}]
            </div>
          </div>
        </div>

        {/* Scope Explanation & Separability Details */}
        <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5 text-[11px] text-slate-300 space-y-1">
          <div className="flex items-start gap-1.5">
            <Info className="h-3.5 w-3.5 text-cyan-400 shrink-0 mt-0.5" />
            <span>
              <strong>Analytical Scope Distinction:</strong> Friend 1 propagates taint bounds <strong>multi-hop</strong> across
              accounts ({formatInr(holdSummary.hold)} LIBR hold cap), whereas FundTrace&apos;s built-in <code>envelope()</code>{' '}
              evaluates only direct <code>seedTxIds</code> credits on this single account ([{formatInr(policies.envelopeDirectTrail?.min ?? 0)},{' '}
              {formatInr(policies.envelopeDirectTrail?.max ?? 0)}]). Downstream intermediary accounts such as A19, A27, and A28
              can legitimately show higher multi-hop holds than single-account direct-trail bounds.
            </span>
          </div>
          {separabilityHint?.reasons?.length > 0 && (
            <div className="text-slate-400 pl-5">
              Separability notes: {separabilityHint.reasons.join(' • ')}
            </div>
          )}
        </div>
      </div>

      {/* Seeds, Leads & Chronological Ledger Steps */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-white">Evidence Seeds &amp; Chronological Investigation Ledger ({ledgerSteps.length})</h3>
          <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
            <span className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-300">
              Seeds ({seedTxIds.length}): {seedTxIds.length > 0 ? seedTxIds.join(', ') : 'None'}
            </span>
            {caseEvidenceIds.length > 0 && (
              <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-amber-200">
                Case Evidence ({caseEvidenceIds.length}): {caseEvidenceIds.join(', ')}
              </span>
            )}
          </div>
        </div>

        {leads.length > 0 && (
          <div data-testid="investigate-leads-list" className="flex flex-wrap gap-1.5 text-[11px]">
            <span className="text-slate-400 font-medium">Leads:</span>
            {leads.map((l, idx) => {
              const toName = typeof l?.toName === 'string' ? l.toName.trim() : '';
              const toId = typeof l?.toId === 'string' ? l.toId.trim() : '';
              const fromName = typeof l?.fromName === 'string' ? l.fromName.trim() : '';
              const fromId = typeof l?.fromId === 'string' ? l.fromId.trim() : '';
              const isOutgoing = Boolean(toName || toId);
              const isIncoming = !isOutgoing && Boolean(fromName || fromId);
              const prefix = l?.txId ? `${l.txId}: ` : '';
              const recipientLabel = toName || toId;
              const senderLabel = fromName || fromId;

              return (
                <span
                  key={`${l?.txId || toId || fromId || idx}-${idx}`}
                  data-testid="investigate-lead-item"
                  className="rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-cyan-200"
                >
                  {prefix}
                  {isOutgoing
                    ? `→ ${recipientLabel} (${formatInr(l?.amount)})`
                    : isIncoming
                      ? `${senderLabel} → ${formatInr(l?.amount)}`
                      : `Counterparty unavailable → ${formatInr(l?.amount)}`}
                </span>
              );
            })}
          </div>
        )}

        <div className="max-h-56 overflow-auto rounded-lg border border-slate-800">
          <table className="w-full text-left text-[11px]">
            <thead className="sticky top-0 bg-slate-950 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-2.5 py-2">Tx ID</th>
                <th className="px-2.5 py-2">Timestamp (UTC)</th>
                <th className="px-2.5 py-2">Dir</th>
                <th className="px-2.5 py-2">Counterparty</th>
                <th className="px-2.5 py-2 text-right">Amount</th>
                <th className="px-2.5 py-2 text-right">Range [lo, hi]</th>
                <th className="px-2.5 py-2 text-right">Provable</th>
                <th className="px-2.5 py-2 text-right">FIFO / LIBR</th>
                <th className="px-2.5 py-2 text-right">Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {ledgerSteps.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-3 py-4 text-center text-slate-500">
                    No settled ledger steps available for {accountId}.
                  </td>
                </tr>
              ) : (
                ledgerSteps.map((step) => (
                  <tr key={`${step.txId}-${step.kind}`} className="hover:bg-slate-900/60">
                    <td className="px-2.5 py-1.5 font-mono text-cyan-300 whitespace-nowrap">
                      {step.txId}
                      {step.isSeed && (
                        <span className="ml-1 rounded bg-rose-500/20 px-1 text-[9px] text-rose-300">SEED</span>
                      )}
                    </td>
                    <td className="px-2.5 py-1.5 font-mono text-slate-400 whitespace-nowrap">
                      {formatUtcTimestamp(step.timestamp ?? step.ts)}
                    </td>
                    <td className="px-2.5 py-1.5 font-mono">
                      <span className={step.kind === 'IN' ? 'text-emerald-300' : 'text-rose-300'}>
                        {step.kind}
                      </span>
                    </td>
                    <td className="px-2.5 py-1.5 font-mono text-slate-300 whitespace-nowrap">
                      {step.counterpartyId}
                    </td>
                    <td className="px-2.5 py-1.5 text-right font-mono text-white whitespace-nowrap">
                      {formatInr(step.amount)}
                    </td>
                    <td className="px-2.5 py-1.5 text-right font-mono text-amber-200 whitespace-nowrap">
                      [{formatInr(step.lo)}, {formatInr(step.hi)}]
                    </td>
                    <td className="px-2.5 py-1.5 text-right font-mono text-rose-200 whitespace-nowrap">
                      {formatInr(step.minAfter)}
                    </td>
                    <td className="px-2.5 py-1.5 text-right font-mono text-slate-300 whitespace-nowrap">
                      {formatInr(step.fifoAfter)} / {formatInr(step.librAfter)}
                    </td>
                    <td className="px-2.5 py-1.5 text-right font-mono text-emerald-200 whitespace-nowrap">
                      {formatInr(step.balanceAfter)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Customer Advisory Notice Preview */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-white">Customer Advisory Notice Preview</h3>
          <span className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold text-amber-300">
            SIMULATED — NO REAL MONEY IS MOVED.
          </span>
        </div>
        <pre
          data-testid="advisory-customer-notice"
          className="whitespace-pre-wrap rounded-lg border border-slate-800 bg-slate-900/90 p-2.5 font-sans text-[11px] leading-relaxed text-slate-200"
        >
          {generatedNotice}
        </pre>
      </div>

      {/* Officer Advisory Decision Form */}
      <form
        onSubmit={handleSaveDecision}
        className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-white">Record Advisory Proportional Decision</h3>
          <span className="font-mono text-[11px] text-slate-300">
            Selected Hold: <strong>{formatInr(activeHold)}</strong> • Free: <strong>{formatInr(activeFree)}</strong>
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {DECISION_OPTIONS.map((opt) => {
            const disabled = opt.id === 'LOWER_HOLD_TO_PROVABLE' && !canLowerToProvable;
            const active = selectedAction === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                data-testid={`action-option-${opt.id}`}
                disabled={disabled}
                onClick={() => {
                  setSelectedAction(opt.id);
                  setSaveError('');
                }}
                className={`text-left rounded-xl border p-2.5 transition disabled:opacity-40 disabled:cursor-not-allowed ${
                  active
                    ? 'border-cyan-400/70 bg-cyan-500/15 text-white'
                    : 'border-slate-800 bg-slate-900/70 text-slate-300 hover:border-slate-700'
                }`}
              >
                <div className="font-semibold text-[11px]">{opt.label}</div>
                <div className="mt-0.5 text-[10px] text-slate-400">{opt.description}</div>
              </button>
            );
          })}
        </div>

        {selectedAction === 'ADVISORY_FULL_HOLD_OVERRIDE' && (
          <div
            data-testid="advisory-full-hold-warning"
            className="flex items-center gap-2 rounded-xl border border-amber-500/50 bg-amber-500/15 px-3 py-2 font-semibold text-amber-200"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>ADVISORY ONLY — THIS DOES NOT FREEZE THE ACCOUNT OR BLOCK TRANSFERS.</span>
          </div>
        )}

        <div className="space-y-1">
          <label htmlFor="investigate-decision-reason" className="block text-[11px] font-medium text-slate-300">
            Investigator Reason{' '}
            {selectedAction === 'PROPORTIONATE_HOLD_CONFIRMED' ? '(Optional)' : '(Required)'}
          </label>
          <textarea
            id="investigate-decision-reason"
            rows={2}
            value={reasonInput}
            onChange={(e) => setReasonInput(e.target.value)}
            placeholder="Enter written justification for this advisory proportional hold decision..."
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
          />
        </div>

        {saveError && (
          <div
            data-testid="decision-save-error"
            className="flex items-start gap-2 rounded-xl border border-rose-500/50 bg-rose-500/15 px-3 py-2 text-rose-200"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{saveError}</span>
          </div>
        )}

        {saveSuccess && (
          <div
            data-testid="decision-save-success"
            className="flex items-start gap-2 rounded-xl border border-emerald-500/50 bg-emerald-500/15 px-3 py-2 text-emerald-200"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{saveSuccess}</span>
          </div>
        )}

        {auditWarning && (
          <div
            data-testid="decision-audit-warning"
            className="flex items-start gap-2 rounded-xl border border-amber-500/50 bg-amber-500/15 px-3 py-2 text-amber-200"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{auditWarning}</span>
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="button"
            data-testid="save-proportionate-decision-btn"
            disabled={saving}
            onClick={handleSaveDecision}
            className="rounded-xl border border-cyan-500/50 bg-cyan-500/20 px-4 py-1.5 font-semibold text-cyan-100 hover:bg-cyan-500/30 disabled:opacity-50"
          >
            {saving ? 'Saving Advisory Decision...' : 'Save Advisory Decision'}
          </button>
        </div>
      </form>

      {/* Append-Only Decision History */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="inline-flex items-center gap-1.5 font-semibold text-white">
            <History className="h-3.5 w-3.5 text-cyan-400" />
            Advisory Decision History ({decisionHistory.length})
          </h3>
          <span className="text-[10px] text-slate-400">
            Investigator advisories only — separate from bank freeze enforcement
          </span>
        </div>

        {decisionHistory.length === 0 ? (
          <div className="rounded-lg border border-slate-800 bg-slate-900/50 px-3 py-4 text-center text-slate-500">
            No advisory decisions recorded for {accountId} yet.
          </div>
        ) : (
          <div data-testid="decision-history-list" className="space-y-2">
            {decisionHistory.map((item) => (
              <div
                key={item.decisionId}
                className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 space-y-1"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-cyan-300">
                    {item.decisionId} • {item.decisionKind}
                  </span>
                  <div className="flex items-center gap-2 font-mono text-[10px]">
                    <span className="rounded border border-indigo-500/40 bg-indigo-500/15 px-1.5 py-0.5 text-indigo-200">
                      ADVISORY ONLY
                    </span>
                    <span className="text-slate-400">{formatUtcTimestamp(item.createdAt)}</span>
                  </div>
                </div>
                <div className="font-mono text-[11px] text-slate-200">
                  Rec: {formatInr(item.recommendedHold)} • Selected Hold: {formatInr(item.hold)} • Provable:{' '}
                  {formatInr(item.provable)} • Contested: {formatInr(item.contested)} • Actor: {item.actor}
                </div>
                {item.reason && <div className="text-[11px] text-slate-400">Reason: {item.reason}</div>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

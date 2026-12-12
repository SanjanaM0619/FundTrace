import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  Copy,
  FileText,
  History,
  Landmark,
  LogOut,
  Pause,
  Play,
  RotateCcw,
  Scale,
  Search,
  Shield,
  SkipForward,
  Volume2,
  VolumeX
} from 'lucide-react';
import {
  buildProportionateLedgerState,
  buildProportionateNotice,
  computeProportionateInvestigation,
  resolveSeedTxIds
} from '../integration/proportionateAdapter.js';
import { proportionateDecisionStore } from '../integration/proportionateDecisionStore.js';
import { formatAccountDisplayLabel, isPayDemoAccountId } from '../utils/typology.js';
import {
  buildTankNarration,
  formatTransferNarration,
  speakText,
  stopSpeaking
} from '../utils/voiceNarration.js';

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
    description: 'Adopt calculated multi-hop recommended hold (written reason optional).'
  },
  {
    id: 'LOWER_HOLD_TO_PROVABLE',
    label: 'Lower Hold to Provable Floor',
    description: 'Set advisory hold to indisputable worst-case provable floor (written reason required).'
  },
  {
    id: 'ADVISORY_FULL_HOLD_OVERRIDE',
    label: 'Full Freeze (Advisory Override)',
    description: 'Recommend full positive-equity hold for manual review — advisory only, no automatic freeze (written reason required).'
  }
];

export default function InvestigationWorkspace({
  accountId: initialAccountId,
  accounts = [],
  transactions = [],
  findings = [],
  paydemoState = null,
  reported1930Accounts = null,
  auditLog = [],
  decisionStore = proportionateDecisionStore,
  onSelectAccount = null,
  onBackToEvidence,
  onOpenCustomerPortal = null,
  onExitPortal = null,
  onToggle1930Report = null,
  onRecordAudit = null
}) {
  const [selectedAccountId, setSelectedAccountId] = useState(initialAccountId);
  const [scope, setScope] = useState('global'); // 'global' | 'case'
  const [accountFilterMode, setAccountFilterMode] = useState('flagged'); // 'flagged' | 'all'
  const [accountSearch, setAccountSearch] = useState('');
  const [local1930Map, setLocal1930Map] = useState({});
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [copiedNotice, setCopiedNotice] = useState(false);

  // Timeline stepping & historical snapshot inspection
  const [playbackCount, setPlaybackCount] = useState(null); // null = full latest snapshot
  const [isPlaying, setIsPlaying] = useState(false);
  const [inspectedStepTxId, setInspectedStepTxId] = useState(null);
  const [snapshotAtMsOverride, setSnapshotAtMsOverride] = useState(null);

  // Officer Decision Form State
  const [selectedAction, setSelectedAction] = useState('PROPORTIONATE_HOLD_CONFIRMED');
  const [reasonInput, setReasonInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveSuccess, setSaveSuccess] = useState('');
  const [auditWarning, setAuditWarning] = useState('');
  const [historyVersion, setHistoryVersion] = useState(0);

  useEffect(() => {
    if (initialAccountId) {
      setSelectedAccountId(initialAccountId);
    }
  }, [initialAccountId]);

  useEffect(() => {
    setSelectedAction('PROPORTIONATE_HOLD_CONFIRMED');
    setReasonInput('');
    setSaveError('');
    setSaveSuccess('');
    setAuditWarning('');
    setInspectedStepTxId(null);
    setSnapshotAtMsOverride(null);
    stopSpeaking();
  }, [selectedAccountId]);

  useEffect(() => () => stopSpeaking(), []);

  const activeAccountId = selectedAccountId || initialAccountId || '';
  const has1930Complaint = useMemo(() => {
    if (!activeAccountId) return false;
    if (
      reported1930Accounts &&
      typeof reported1930Accounts === 'object' &&
      Object.prototype.hasOwnProperty.call(reported1930Accounts, activeAccountId)
    ) {
      return Boolean(reported1930Accounts[activeAccountId]?.reported);
    }
    if (Array.isArray(auditLog) && auditLog.length > 0) {
      let found = null;
      for (const entry of auditLog) {
        if (entry?.targetId !== activeAccountId) continue;
        if (entry.action === 'NCRP_1930_REPORTED') found = true;
        else if (entry.action === 'NCRP_1930_CLEARED') found = false;
      }
      if (found !== null) return found;
    }
    if (Object.prototype.hasOwnProperty.call(local1930Map, activeAccountId)) {
      return Boolean(local1930Map[activeAccountId]);
    }
    return false;
  }, [activeAccountId, reported1930Accounts, auditLog, local1930Map]);

  const accountObj = useMemo(
    () => accounts.find((a) => (a.accountId ?? a.id) === activeAccountId) || null,
    [accounts, activeAccountId]
  );

  const isPayDemoAccount =
    isPayDemoAccountId(activeAccountId) || accountObj?.externalSource === 'PAYDEMO' || accountObj?.source === 'paydemo';
  const balanceHistoryUnavailable = isPayDemoAccount && accountObj?.balanceAvailable === false;

  const scopedAccounts = useMemo(() => {
    return accounts.filter((a) => {
      const id = a.accountId ?? a.id;
      const isPd = a.externalSource === 'PAYDEMO' || a.source === 'paydemo' || isPayDemoAccountId(id);
      return isPayDemoAccount ? isPd : !isPd;
    });
  }, [accounts, isPayDemoAccount]);

  const scopedTransactions = useMemo(() => {
    return transactions.filter((t) => {
      const id = t.txId ?? t.id;
      const isPd =
        t.externalSource === 'PAYDEMO' ||
        t.source === 'paydemo' ||
        String(id || '').startsWith('PD-') ||
        isPayDemoAccountId(t.from) ||
        isPayDemoAccountId(t.to);
      return isPayDemoAccount ? isPd : !isPd;
    });
  }, [transactions, isPayDemoAccount]);

  const scopedFindings = useMemo(() => {
    return findings.filter((f) => {
      const isPd = f?.externalSource === 'PAYDEMO' || String(f?.caseId || '').startsWith('PD-');
      return isPayDemoAccount ? isPd : !isPd;
    });
  }, [findings, isPayDemoAccount]);

  const accountFindings = useMemo(
    () =>
      scopedFindings.filter(
        (f) =>
          f?.accountId === activeAccountId ||
          (Array.isArray(f?.relatedAccountIds) && f.relatedAccountIds.includes(activeAccountId))
      ),
    [scopedFindings, activeAccountId]
  );

  const hasDirectFinding = accountFindings.length > 0;
  const primaryAccountFinding = hasDirectFinding ? accountFindings[0] : null;
  const effectiveScope = scope === 'case' && hasDirectFinding ? 'case' : 'global';

  const resolvedSeeds = useMemo(
    () =>
      resolveSeedTxIds({
        finding: primaryAccountFinding,
        findings: scopedFindings,
        scope: effectiveScope
      }),
    [primaryAccountFinding, scopedFindings, effectiveScope]
  );

  const fullLedgerState = useMemo(
    () =>
      buildProportionateLedgerState({
        accounts: scopedAccounts,
        transactions: scopedTransactions,
        seedTxIds: resolvedSeeds
      }),
    [scopedAccounts, scopedTransactions, resolvedSeeds]
  );

  const timelineEvents = fullLedgerState.eligibleTransactions || [];
  const totalTimelineSteps = timelineEvents.length;

  useEffect(() => {
    if (!isPlaying || totalTimelineSteps === 0) return undefined;
    const timer = setInterval(() => {
      setPlaybackCount((prev) => {
        const current = prev === null ? 0 : prev;
        if (current >= totalTimelineSteps) {
          setIsPlaying(false);
          return null;
        }
        return current + 1;
      });
    }, 900);
    return () => clearInterval(timer);
  }, [isPlaying, totalTimelineSteps]);

  const activeAtMs = useMemo(() => {
    if (typeof snapshotAtMsOverride === 'number' && Number.isFinite(snapshotAtMsOverride)) {
      return snapshotAtMsOverride;
    }
    if (playbackCount === null || totalTimelineSteps === 0) return null;
    if (playbackCount <= 0) {
      const firstTs = timelineEvents[0]?.ts;
      return typeof firstTs === 'number' ? firstTs - 1 : 0;
    }
    const idx = Math.min(playbackCount, totalTimelineSteps) - 1;
    return timelineEvents[idx]?.ts ?? null;
  }, [snapshotAtMsOverride, playbackCount, timelineEvents, totalTimelineSteps]);

  const activeTimelineTx = useMemo(() => {
    if (playbackCount === null || playbackCount <= 0 || totalTimelineSteps === 0) return null;
    const idx = Math.min(playbackCount, totalTimelineSteps) - 1;
    return timelineEvents[idx] || null;
  }, [playbackCount, timelineEvents, totalTimelineSteps]);

  useEffect(() => {
    if (!voiceEnabled || !activeTimelineTx) return;
    const stepNo = Math.min(playbackCount ?? totalTimelineSteps, totalTimelineSteps);
    speakText(formatTransferNarration(activeTimelineTx, scopedAccounts, stepNo), { enabled: true });
  }, [voiceEnabled, activeTimelineTx, playbackCount, totalTimelineSteps, scopedAccounts]);

  const investigation = useMemo(
    () =>
      computeProportionateInvestigation({
        accountId: activeAccountId,
        accounts: scopedAccounts,
        transactions: scopedTransactions,
        finding: primaryAccountFinding,
        findings: scopedFindings,
        scope: effectiveScope,
        atMs: activeAtMs
      }),
    [activeAccountId, scopedAccounts, scopedTransactions, primaryAccountFinding, scopedFindings, effectiveScope, activeAtMs]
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
    if (selectedAction === 'ADVISORY_FULL_HOLD_OVERRIDE' && balanceHistoryUnavailable) {
      setSelectedAction('PROPORTIONATE_HOLD_CONFIRMED');
    }
  }, [selectedAction, canLowerToProvable, balanceHistoryUnavailable]);

  const activeHold =
    selectedAction === 'LOWER_HOLD_TO_PROVABLE'
      ? holdSummary.provable
      : selectedAction === 'ADVISORY_FULL_HOLD_OVERRIDE'
        ? positiveBalance
        : holdSummary.hold;

  const activeContested = Math.max(0, Math.round((activeHold - holdSummary.provable) * 100) / 100);
  const activeFree = Math.max(0, Math.round((positiveBalance - activeHold) * 100) / 100);

  const naiveFullCreditedHold = Math.min(
    Math.max(0, Number(holdSummary.creditedSuspicious || 0)),
    positiveBalance
  );

  const involvedTxIds = useMemo(() => {
    const stepIds = (ledgerSteps || [])
      .filter((s) => s.hi > 0 || s.isSeed)
      .map((s) => s.txId)
      .filter(Boolean);
    if (stepIds.length > 0) return [...new Set(stepIds)];
    return Array.isArray(seedTxIds) ? seedTxIds : [];
  }, [ledgerSteps, seedTxIds]);

  const generatedNotice = useMemo(() => {
    const holderName = accountMeta?.holderName || accountObj?.holderName || activeAccountId;
    const bankName = accountMeta?.bank || accountObj?.bankName || 'Simulated Bank';
    if (balanceHistoryUnavailable) {
      const idList = involvedTxIds.length > 0 ? involvedTxIds.join(', ') : 'None';
      return [
        `Notice for ${holderName} (${bankName}):`,
        `Held amount: ${formatInr(activeHold)} | Available to use: Unavailable (Total balance: Unavailable).`,
        activeHold > 0
          ? `Reason: PayDemo account balance history is unavailable. Under our stated model (Lowest Intermediate Balance Rule), at most ${formatInr(activeHold)} is linked to transaction(s) ${idList}.`
          : `No suspicious funds are held under our stated model (Transactions reviewed: ${idList}).`,
        `The bank officer makes the final decision. (SIMULATED – no real money)`
      ].join('\n');
    }
    return buildProportionateNotice(
      {
        holderName,
        name: holderName,
        bank: bankName,
        bankName
      },
      {
        hold: activeHold,
        free: activeFree,
        balance: holdSummary.balance
      },
      involvedTxIds
    );
  }, [
    accountMeta,
    accountObj,
    activeAccountId,
    activeHold,
    activeFree,
    holdSummary.balance,
    involvedTxIds,
    balanceHistoryUnavailable
  ]);

  const storageStatus = useMemo(
    () => decisionStore?.getStorageStatus?.() ?? null,
    [decisionStore, historyVersion, activeAccountId]
  );

  const decisionHistory = useMemo(
    () => (activeAccountId ? decisionStore?.getDecisionsForAccount?.(activeAccountId) || [] : []),
    [decisionStore, activeAccountId, historyVersion]
  );

  const sidebarAccounts = useMemo(() => {
    const flaggedSet = new Set(
      scopedFindings.flatMap((f) => [f.accountId, ...(f.relatedAccountIds || [])]).filter(Boolean)
    );
    const connectedSet = new Set(
      scopedTransactions
        .filter((t) => t.from === activeAccountId || t.to === activeAccountId)
        .flatMap((t) => [t.from, t.to])
    );
    const q = accountSearch.trim().toLowerCase();
    return scopedAccounts
      .map((a) => {
        const id = a.accountId ?? a.id;
        const stateEntry = fullLedgerState.accountsState?.[id];
        const maxSusp = Math.max(0, Number(stateEntry?.sMax || 0));
        const isFlagged = flaggedSet.has(id) || maxSusp > 0 || Boolean(a.flagged) || connectedSet.has(id);
        return {
          id,
          holderName: a.holderName || a.name || id,
          bank: a.bankName || a.bank || 'Branch',
          accountType:
            a.accountType ||
            a.role ||
            (a.externalSource === 'PAYDEMO' || isPayDemoAccountId(id) ? 'PayDemo UPI' : 'Savings'),
          status: a.status || 'active',
          balance: Number(a.currentBalance ?? a.balance ?? 0),
          balanceUnavailable: Boolean(isPayDemoAccountId(id) && a.balanceAvailable === false),
          maxSusp,
          isFlagged,
          isPayDemo: a.externalSource === 'PAYDEMO' || isPayDemoAccountId(id),
          displayLabel: formatAccountDisplayLabel(id, a)
        };
      })
      .filter((item) => {
        if (accountFilterMode === 'flagged' && !item.isFlagged && item.id !== activeAccountId) {
          return false;
        }
        if (!q) return true;
        return `${item.id} ${item.displayLabel} ${item.holderName} ${item.bank}`
          .toLowerCase()
          .includes(q);
      })
      .sort((a, b) => Number(b.isFlagged) - Number(a.isFlagged) || b.maxSusp - a.maxSusp || a.id.localeCompare(b.id));
  }, [scopedAccounts, scopedFindings, scopedTransactions, fullLedgerState, accountFilterMode, accountSearch, activeAccountId]);

  const inspectedStep = useMemo(() => {
    if (!ledgerSteps.length) return null;
    if (inspectedStepTxId) {
      return ledgerSteps.find((s) => s.txId === inspectedStepTxId) || ledgerSteps[ledgerSteps.length - 1];
    }
    return ledgerSteps[ledgerSteps.length - 1];
  }, [ledgerSteps, inspectedStepTxId]);

  const provablePct = positiveBalance > 0 ? Math.min(100, (holdSummary.provable / positiveBalance) * 100) : 0;
  const contestedPct = positiveBalance > 0 ? Math.min(100 - provablePct, (holdSummary.contested / positiveBalance) * 100) : 0;
  const freePct = Math.max(0, 100 - provablePct - contestedPct);

  const isNegativeOpening =
    typeof accountMeta?.derivedOpeningBalance === 'number' && accountMeta.derivedOpeningBalance < 0;

  const progressCurrent = playbackCount === null ? totalTimelineSteps : playbackCount;
  const progressPct =
    totalTimelineSteps > 0 ? Math.round((progressCurrent / totalTimelineSteps) * 100) : 100;
  const progressStatus =
    totalTimelineSteps === 0
      ? 'No Evidence Steps'
      : isPlaying
        ? 'Playing Replay'
        : playbackCount === null || playbackCount >= totalTimelineSteps
          ? 'Complete Snapshot'
          : 'Paused Mid-Trail';

  function handleSelectAccount(nextId) {
    setSelectedAccountId(nextId);
    onSelectAccount?.(nextId);
  }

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
        accountId: activeAccountId,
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
        `Saved ${saveResult.decision.decisionId} (${saveResult.decision.decisionKind}) for ${activeAccountId}: Hold ${formatInr(saveResult.decision.hold)}, Free ${formatInr(saveResult.decision.free)} — advisory record only.`
      );

      if (typeof onRecordAudit === 'function') {
        try {
          const auditOutcome = await onRecordAudit({
            actor: saveResult.decision.actor,
            action: 'PROPORTIONATE_DECISION_SAVED',
            targetId: activeAccountId,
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
              `Decision ${saveResult.decision.decisionId} saved, but audit log recording returned a failure.`
            );
          }
        } catch {
          setAuditWarning(`Decision ${saveResult.decision.decisionId} saved, but audit logging threw an error.`);
        }
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div data-testid="investigation-workspace" className="min-h-screen bg-slate-950 text-slate-100">
      {/* A. Top Simulated Warning Banner */}
      <div className="border-b border-amber-500/40 bg-amber-500/15 px-4 py-1.5 text-center text-[11px] font-semibold text-amber-200">
        SIMULATED – NO REAL MONEY • Officer decides; FundTrace recommends. • Advisory Proportional Workspace (No Auto-Freeze)
      </div>

      {/* Header + Portal Navigation */}
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-slate-950/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              data-testid="workspace-back-to-evidence"
              onClick={() => onBackToEvidence?.()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-500/50 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Back to Evidence
            </button>

            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-indigo-500/40 bg-indigo-500/15 text-indigo-300">
                <Landmark className="h-4 w-4" />
              </div>
              <div>
                <div className="text-sm font-bold text-white leading-tight">
                  FundTrace Officer Console
                </div>
                <div className="text-[10px] text-slate-400">
                  FundProportionate Investigation Workspace • Multi-Hop Range &amp; LIBR
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-[10px] text-emerald-300">
              Sync: {paydemoState?.connectionStatus || 'LOCAL ENGINE READY'}
            </span>
            <span className="rounded-lg border border-indigo-500/40 bg-indigo-500/20 px-2.5 py-1 font-mono text-[11px] font-semibold text-indigo-200">
              Investigate: {formatAccountDisplayLabel(activeAccountId, accountObj)}
            </span>
            {onOpenCustomerPortal && (
              <button
                type="button"
                onClick={() => onOpenCustomerPortal()}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-900 px-2.5 py-1 text-slate-300 hover:text-white"
              >
                <Landmark className="h-3.5 w-3.5 text-cyan-400" /> Customer Portal
              </button>
            )}
            {onExitPortal && (
              <button
                type="button"
                onClick={() => onExitPortal()}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-900 px-2.5 py-1 text-slate-300 hover:text-white"
              >
                <LogOut className="h-3.5 w-3.5" /> Exit Portal
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-7xl px-4 py-4 space-y-4">
        {/* B. Evidence-Driven Progress Bar */}
        <section
          data-testid="workspace-progress-bar"
          className="rounded-2xl border border-slate-800 bg-slate-900/70 p-3.5 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Clock className="h-4 w-4 text-cyan-400" />
              <span className="text-xs font-semibold text-white">Investigation Progress</span>
              <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                {progressStatus}
              </span>
              <span className="rounded-md border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-cyan-300">
                Step {progressCurrent}/{totalTimelineSteps} ({progressPct}%)
              </span>
              {activeTimelineTx && (
                <span className="rounded-md border border-indigo-500/40 bg-indigo-500/10 px-2 py-0.5 font-mono text-[11px] text-indigo-200">
                  {activeTimelineTx.id} • {formatAccountDisplayLabel(activeTimelineTx.from_id)} →{' '}
                  {formatAccountDisplayLabel(activeTimelineTx.to_id)} ({formatInr(activeTimelineTx.amount)})
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <button
                type="button"
                data-testid="workspace-progress-play-btn"
                disabled={totalTimelineSteps === 0}
                onClick={() => {
                  setSnapshotAtMsOverride(null);
                  if (isPlaying) {
                    setIsPlaying(false);
                    stopSpeaking();
                  } else {
                    if (playbackCount === null || playbackCount >= totalTimelineSteps) {
                      setPlaybackCount(1);
                    }
                    setIsPlaying(true);
                  }
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 font-medium text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40"
              >
                {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                {isPlaying ? 'Pause' : playbackCount !== null && playbackCount < totalTimelineSteps ? 'Resume' : 'Play Replay'}
              </button>
              <button
                type="button"
                disabled={totalTimelineSteps === 0}
                onClick={() => {
                  setSnapshotAtMsOverride(null);
                  setIsPlaying(false);
                  setPlaybackCount((prev) => {
                    if (prev === null) return 1;
                    return Math.min(totalTimelineSteps, prev + 1);
                  });
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-slate-300 hover:text-white disabled:opacity-40"
              >
                <SkipForward className="h-3.5 w-3.5" /> Next
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsPlaying(false);
                  setSnapshotAtMsOverride(null);
                  setPlaybackCount(null);
                  stopSpeaking();
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-slate-300 hover:text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Full State
              </button>
              <button
                type="button"
                data-testid="workspace-voice-toggle"
                onClick={() => {
                  const next = !voiceEnabled;
                  setVoiceEnabled(next);
                  if (!next) {
                    stopSpeaking();
                  } else {
                    speakText(
                      buildTankNarration({
                        accountLabel: accountMeta?.holderName || formatAccountDisplayLabel(activeAccountId, accountObj),
                        holdSummary,
                        balanceUnavailable: balanceHistoryUnavailable
                      }),
                      { enabled: true }
                    );
                  }
                }}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 font-medium ${
                  voiceEnabled
                    ? 'border-indigo-400/60 bg-indigo-500/20 text-indigo-100'
                    : 'border-slate-700 bg-slate-950 text-slate-300 hover:text-white'
                }`}
              >
                {voiceEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
                {voiceEnabled ? 'Voice: ON' : 'Voice: OFF'}
              </button>
            </div>
          </div>

          {snapshotAtMsOverride !== null && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
              <span>
                Historical Snapshot Active @ {formatUtcTimestamp(snapshotAtMsOverride)} (Fund Tank, Balance, Leads &amp; Hold recalculated up to this transaction)
              </span>
              <button
                type="button"
                onClick={() => setSnapshotAtMsOverride(null)}
                className="font-semibold text-cyan-200 underline hover:text-white"
              >
                Return to Latest
              </button>
            </div>
          )}

          {totalTimelineSteps > 0 && (
            <div className="space-y-1.5">
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-950 border border-slate-800">
                <div
                  style={{ width: `${progressPct}%` }}
                  className="h-full bg-cyan-400 transition-all duration-300"
                />
              </div>
              <input
                type="range"
                aria-label="Timeline step slider"
                min={0}
                max={totalTimelineSteps}
                value={progressCurrent}
                onChange={(e) => {
                  setIsPlaying(false);
                  const val = Number(e.target.value);
                  setPlaybackCount(val >= totalTimelineSteps ? null : val);
                }}
                className="w-full accent-cyan-400 cursor-pointer"
              />
            </div>
          )}
        </section>

        {/* Main 2-Column Layout: Left Accounts List Sidebar + Right Investigation Workbench */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* C. Left Sidebar: Accounts List */}
          <aside
            data-testid="workspace-accounts-sidebar"
            className="lg:col-span-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-3 space-y-3 h-fit lg:sticky lg:top-20"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white">Accounts List ({sidebarAccounts.length})</span>
              <div className="flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-[10px]">
                {[
                  { id: 'flagged', label: 'Trail' },
                  { id: 'all', label: 'All' }
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setAccountFilterMode(tab.id)}
                    className={`rounded px-2 py-0.5 font-medium ${
                      accountFilterMode === tab.id ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                placeholder="Search ID / UPI / name..."
                value={accountSearch}
                onChange={(e) => setAccountSearch(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 pl-8 pr-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500"
              />
            </div>

            <div className="max-h-[60vh] overflow-y-auto space-y-1.5 pr-0.5">
              {sidebarAccounts.map((item) => {
                const isSelected = item.id === activeAccountId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`workspace-account-item-${item.id}`}
                    onClick={() => handleSelectAccount(item.id)}
                    className={`w-full text-left rounded-xl border px-2.5 py-2 transition ${
                      isSelected
                        ? 'border-cyan-400/70 bg-cyan-500/15'
                        : 'border-slate-800 bg-slate-950/70 hover:border-slate-700 hover:bg-slate-900'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="font-mono text-xs font-semibold text-white truncate">
                        {item.displayLabel}
                      </span>
                      {item.isPayDemo && (
                        <span className="rounded border border-violet-500/40 bg-violet-500/15 px-1 py-0.5 text-[9px] font-bold text-violet-200">
                          UPI
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center justify-between text-[10px] text-slate-400">
                      <span className="truncate">{item.holderName} • {item.bank} ({item.accountType})</span>
                      <span className="font-mono text-slate-200">
                        {item.balanceUnavailable ? 'Unavailable' : formatInr(item.balance)}
                      </span>
                    </div>
                    {item.maxSusp > 0 && (
                      <div className="mt-0.5 text-[10px] font-mono text-amber-300">
                        Max Hold: {formatInr(item.maxSusp)}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </aside>

          {/* D. Right Main Workbench */}
          <div className="lg:col-span-9 space-y-4">
            {/* ROW 1: Selected Account Card + Outgoing Leads */}
            <section className="grid grid-cols-1 xl:grid-cols-12 gap-4">
              <div className="xl:col-span-7 rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-0.5 font-mono text-xs font-bold text-cyan-300">
                        {formatAccountDisplayLabel(activeAccountId, accountObj)}
                      </span>
                      <span className="text-sm font-bold text-white">
                        {accountMeta?.holderName || accountObj?.holderName || activeAccountId}
                      </span>
                      <span className="rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] uppercase text-slate-300">
                        {accountMeta?.status || accountObj?.status || 'active'}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-slate-400">
                      Bank: {accountMeta?.bank || accountObj?.bankName || 'Simulated Bank'} • ID: {activeAccountId}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-950 p-1 text-[10px]">
                    <button
                      type="button"
                      data-testid="scope-global-btn"
                      onClick={() => setScope('global')}
                      className={`rounded-lg px-2 py-1 font-semibold ${
                        effectiveScope === 'global'
                          ? 'bg-cyan-500/20 text-cyan-200'
                          : 'text-slate-400'
                      }`}
                    >
                      Global Evidence
                    </button>
                    <button
                      type="button"
                      data-testid="scope-case-btn"
                      disabled={!hasDirectFinding}
                      onClick={() => hasDirectFinding && setScope('case')}
                      className={`rounded-lg px-2 py-1 font-semibold ${
                        effectiveScope === 'case'
                          ? 'bg-cyan-500/20 text-cyan-200'
                          : 'text-slate-400'
                      } disabled:opacity-40 disabled:cursor-not-allowed`}
                    >
                      Active Case
                    </button>
                  </div>
                </div>

                {balanceHistoryUnavailable && (
                  <div
                    data-testid="workspace-balance-unavailable-notice"
                    className="flex items-start gap-2 rounded-xl border border-slate-700 bg-slate-950/90 px-3 py-2 text-[11px] text-amber-200"
                  >
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-300" />
                    <div>
                      <strong>Balance &amp; Opening Balance Unavailable:</strong> PayDemo feed did not provide account balance history for this UPI ID. Displaying known settled PayDemo transfers only (no fabricated opening balance).
                    </div>
                  </div>
                )}

                {!balanceHistoryUnavailable && isNegativeOpening && (
                  <div
                    data-testid="negative-opening-warning"
                    className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200"
                  >
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-300" />
                    <div>
                      <strong>
                        Overdraft / Negative Opening Balance (
                        <span data-testid="fundtank-opening">{formatInr(accountMeta.derivedOpeningBalance)}</span>):
                      </strong>{' '}
                      Step-level deficit absorption preserves non-negative positive-equity bounds across every transaction.
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
                    <div className="text-[10px] text-slate-400">Balance @ Step</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-white">
                      {balanceHistoryUnavailable ? 'Unavailable' : formatInr(holdSummary.balance)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
                    <div className="text-[10px] text-slate-400">Credited Suspicious</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-amber-300">
                      {formatInr(holdSummary.creditedSuspicious)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
                    <div className="text-[10px] text-slate-400">Lowest Balance</div>
                    <div data-testid="workspace-lowest-balance" className="mt-0.5 font-mono text-sm font-bold text-slate-200">
                      {balanceHistoryUnavailable ? 'Unavailable' : formatInr(holdSummary.lowestBalance)}
                    </div>
                    {!balanceHistoryUnavailable && holdSummary.lowestTxId && (
                      <div className="text-[10px] font-mono text-slate-400">
                        @ {holdSummary.lowestTxId}
                      </div>
                    )}
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
                    <div className="text-[10px] text-slate-400">Direct Envelope</div>
                    <div data-testid="fundtank-envelope" className="mt-0.5 font-mono text-xs font-bold text-cyan-300">
                      {formatInr(policies?.envelopeDirectTrail?.min)}..{formatInr(policies?.envelopeDirectTrail?.max)}
                    </div>
                  </div>
                </div>

                {Array.isArray(seedTxIds) && seedTxIds.length > 0 && (
                  <div className="rounded-xl border border-slate-800/80 bg-slate-950/60 px-3 py-2 text-[11px]">
                    <span className="text-slate-400 mr-1.5">Active Multi-Hop Evidence Seeds ({seedTxIds.length}):</span>
                    <span className="font-mono text-cyan-200">{seedTxIds.join(', ')}</span>
                  </div>
                )}
              </div>

              {/* Outgoing Leads Panel */}
              <div
                data-testid="investigate-leads-list"
                className="xl:col-span-5 rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-2.5"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-white">
                    Outgoing Leads ({leads.length})
                  </h3>
                  <span className="text-[10px] text-slate-400">Click Inspect to trace downstream</span>
                </div>
                {leads.length === 0 ? (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-400">
                    No downstream suspicious transfers detected from this account at the current step.
                  </div>
                ) : (
                  <div className="max-h-44 overflow-y-auto space-y-1.5 pr-0.5">
                    {leads.map((lead, idx) => (
                      <div
                        key={`${lead.toId}-${lead.txId || idx}`}
                        className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-mono font-semibold text-cyan-200 truncate">
                            {formatAccountDisplayLabel(lead.toId)} ({lead.toName})
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {formatInr(lead.amount)} • {lead.txCount} tx • {lead.hops} hop(s)
                          </div>
                        </div>
                        <button
                          type="button"
                          data-testid={`workspace-inspect-lead-${lead.toId}`}
                          onClick={() => handleSelectAccount(lead.toId)}
                          className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25 shrink-0"
                        >
                          Inspect <ArrowRight className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {/* ROW 2: Fund Tank & Hold Breakdown */}
            <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold text-white">Fund Tank &amp; Multi-Hop Hold Breakdown</h3>
                  <p className="text-[11px] text-slate-400">
                    Visualizes worst-case provable disputed equity, contested multi-hop attribution, and clean usable customer balance.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="workspace-1930-report-btn"
                    onClick={() => {
                      const next = !has1930Complaint;
                      setLocal1930Map((prev) => ({ ...prev, [activeAccountId]: next }));
                      const payload = {
                        actor: 'INVESTIGATOR',
                        action: next ? 'NCRP_1930_REPORTED' : 'NCRP_1930_CLEARED',
                        targetId: activeAccountId,
                        details: {
                          advisoryOnly: true,
                          recommendedHold: holdSummary.hold,
                          provable: holdSummary.provable
                        }
                      };
                      if (typeof onToggle1930Report === 'function') {
                        onToggle1930Report({
                          accountId: activeAccountId,
                          reported: next,
                          actor: 'INVESTIGATOR',
                          details: payload.details
                        });
                      } else {
                        onRecordAudit?.(payload);
                      }
                    }}
                    className={`rounded-xl border px-3 py-1.5 text-[11px] font-semibold transition ${
                      has1930Complaint
                        ? 'border-indigo-400 bg-indigo-500/25 text-indigo-100'
                        : 'border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/50'
                    }`}
                  >
                    {has1930Complaint ? '1930 NCRP Reported ✓' : 'Report 1930 NCRP (Advisory)'}
                  </button>
                </div>
              </div>

              {/* Layered Fund Tank */}
              <div className="flex items-stretch gap-3 pt-1">
                <div className="flex-1 min-w-0 grid grid-cols-1 gap-2 text-xs">
                  <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-2.5">
                    <div className="text-[10px] text-rose-200">Provable Disputed Floor</div>
                    <div className="font-mono text-sm font-bold text-rose-300">{formatInr(holdSummary.provable)}</div>
                  </div>
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5">
                    <div className="text-[10px] text-amber-200">Contested Overlap</div>
                    <div className="font-mono text-sm font-bold text-amber-300">{formatInr(holdSummary.contested)}</div>
                  </div>
                  <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/10 p-2.5">
                    <div className="text-[10px] text-cyan-200">Recommended Multi-Hop Hold</div>
                    <div data-testid="fundtank-hold" className="font-mono text-sm font-bold text-cyan-300">{formatInr(holdSummary.hold)}</div>
                  </div>
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5">
                    <div className="text-[10px] text-emerald-200">Free to Customer</div>
                    <div data-testid="workspace-free-amount" className="font-mono text-sm font-bold text-emerald-300">
                      {balanceHistoryUnavailable ? 'Unavailable' : formatInr(holdSummary.free)}
                    </div>
                  </div>
                </div>
                <div className="w-7 shrink-0 overflow-hidden rounded-xl border border-slate-700 bg-slate-950 flex flex-col">
                  <div
                    style={{ flexBasis: 0, flexGrow: provablePct }}
                    title={`Provable: ${formatInr(holdSummary.provable)}`}
                    className="w-full bg-rose-500/80 transition-all duration-300"
                  />
                  <div
                    style={{ flexBasis: 0, flexGrow: contestedPct }}
                    title={`Contested: ${formatInr(holdSummary.contested)}`}
                    className="w-full bg-amber-400/80 transition-all duration-300"
                  />
                  <div
                    style={{ flexBasis: 0, flexGrow: freePct }}
                    title={`Free to Customer: ${formatInr(holdSummary.free)}`}
                    className="w-full bg-emerald-500/70 transition-all duration-300"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300 border-t border-slate-800 pt-2.5">
                <div className="flex flex-wrap gap-3 font-mono">
                  <span>Adapted FIFO: <strong className="text-white">{formatInr(policies?.fifo)}</strong></span>
                  <span>Adapted LIBR: <strong className="text-cyan-300">{formatInr(policies?.libr)}</strong></span>
                  <span>1930 Advisory State: <strong className="text-indigo-200">{has1930Complaint ? 'Escalated' : 'Standard LIBR'}</strong></span>
                </div>
                {separabilityHint && (
                  <span className="rounded-full border border-slate-700 bg-slate-950 px-2.5 py-0.5 text-[10px] text-slate-300">
                    FundTrace Rule: {separabilityHint.mixed ? 'Mixed / Interleaved' : 'Separable'}
                  </span>
                )}
              </div>
            </section>

            {/* ROW 3: 3 Strategy Comparison Cards */}
            <section
              data-testid="workspace-comparison-cards"
              className="grid grid-cols-1 md:grid-cols-3 gap-3"
            >
              <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5 space-y-1.5">
                <div className="text-[10px] font-semibold uppercase text-rose-300">Naive Option 1</div>
                <div className="text-sm font-bold text-white">Freeze Everything</div>
                <div data-testid="workspace-freeze-everything-amount" className="font-mono text-lg font-bold text-rose-300">
                  {balanceHistoryUnavailable ? 'Unavailable' : formatInr(positiveBalance)}
                </div>
                <p className="text-[11px] text-slate-400">
                  {balanceHistoryUnavailable
                    ? 'Total equity unavailable from PayDemo feed — cannot compute full-balance freeze without verified balance.'
                    : `Locks 100% of customer positive equity (Free: ${formatInr(0)}). Blocks clean salary & household funds (${formatInr(Math.max(0, positiveBalance - holdSummary.hold))} excess over multi-hop bound).`}
                </p>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5 space-y-1.5">
                <div className="text-[10px] font-semibold uppercase text-amber-300">Naive Option 2</div>
                <div className="text-sm font-bold text-white">Hold Full Credited Amount</div>
                <div className="font-mono text-lg font-bold text-amber-300">
                  {balanceHistoryUnavailable
                    ? formatInr(holdSummary.creditedSuspicious)
                    : formatInr(naiveFullCreditedHold)}
                </div>
                <p className="text-[11px] text-slate-400">
                  Holds cumulative incoming suspicious credits{balanceHistoryUnavailable ? ' (total balance unavailable)' : ' capped at balance'}, ignoring legitimate outbound spending (FIFO estimate: {formatInr(policies?.fifo)}).
                </p>
              </div>

              <div className="rounded-2xl border border-cyan-500/50 bg-cyan-500/10 p-3.5 space-y-1.5">
                <div className="text-[10px] font-semibold uppercase text-cyan-300">Recommended Proportional</div>
                <div className="text-sm font-bold text-white">FundTrace (LIBR Range)</div>
                <div className="font-mono text-lg font-bold text-cyan-200">{formatInr(holdSummary.hold)}</div>
                <p className="text-[11px] text-cyan-100/80">
                  Proven range [{formatInr(holdSummary.provable)}..{formatInr(holdSummary.hold)}], LIBR {formatInr(policies?.libr)}.{' '}
                  {balanceHistoryUnavailable
                    ? 'Clean balance: Unavailable.'
                    : `Unlocks ${formatInr(holdSummary.free)} for legitimate customer use.`}
                </p>
              </div>
            </section>

            {/* ROW 4: Officer Decision Panel + Live Bank Notice Preview */}
            <section className="grid grid-cols-1 xl:grid-cols-12 gap-4">
              <form
                onSubmit={handleSaveDecision}
                className="xl:col-span-6 rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-white">Officer Advisory Decision Panel</h3>
                  <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                    Advisory Only • No Auto-Freeze
                  </span>
                </div>

                {storageStatus?.recoveryRequired && (
                  <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-2.5 text-[11px] text-rose-200">
                    Storage integrity guard triggered ({storageStatus.status}). Persistent writes blocked safely.
                  </div>
                )}

                <div className="space-y-1.5">
                  {DECISION_OPTIONS.map((opt) => {
                    const disabled =
                      (opt.id === 'LOWER_HOLD_TO_PROVABLE' && !canLowerToProvable) ||
                      (opt.id === 'ADVISORY_FULL_HOLD_OVERRIDE' && balanceHistoryUnavailable);
                    return (
                      <label
                        key={opt.id}
                        className={`flex items-start gap-2.5 rounded-xl border p-2.5 text-xs cursor-pointer transition ${
                          selectedAction === opt.id
                            ? 'border-cyan-500/60 bg-cyan-500/10'
                            : 'border-slate-800 bg-slate-950/70'
                        } ${disabled ? 'opacity-45 cursor-not-allowed' : ''}`}
                      >
                        <input
                          type="radio"
                          data-testid={`action-option-${opt.id}`}
                          name="workspace-decision-action"
                          checked={selectedAction === opt.id}
                          disabled={disabled}
                          onChange={() => setSelectedAction(opt.id)}
                          className="mt-0.5 accent-cyan-400"
                        />
                        <div>
                          <div className="font-semibold text-white">{opt.label}</div>
                          <div className="text-[11px] text-slate-400">{opt.description}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>

                <div className="grid grid-cols-3 gap-2 rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 text-xs">
                  <div>
                    <div className="text-[10px] text-slate-400">Selected Hold</div>
                    <div className="font-mono font-bold text-cyan-300">{formatInr(activeHold)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400">Contested</div>
                    <div className="font-mono font-bold text-amber-300">{formatInr(activeContested)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400">Free</div>
                    <div data-testid="workspace-decision-free" className="font-mono font-bold text-emerald-300">
                      {balanceHistoryUnavailable ? 'Unavailable' : formatInr(activeFree)}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">
                    Written Officer Justification{' '}
                    {selectedAction !== 'PROPORTIONATE_HOLD_CONFIRMED' ? '(Required)' : '(Optional)'}
                  </label>
                  <textarea
                    id="investigate-decision-reason"
                    rows={2}
                    value={reasonInput}
                    onChange={(e) => setReasonInput(e.target.value)}
                    placeholder="Document legal / compliance rationale for advisory decision..."
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
                  />
                </div>

                {saveError && (
                  <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                    {saveError}
                  </div>
                )}
                {saveSuccess && (
                  <div
                    data-testid="decision-save-success"
                    className="flex items-start gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200"
                  >
                    <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-300" />
                    <span>{saveSuccess}</span>
                  </div>
                )}
                {auditWarning && (
                  <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                    {auditWarning}
                  </div>
                )}

                <button
                  type="submit"
                  data-testid="save-proportionate-decision-btn"
                  disabled={saving}
                  className="w-full rounded-xl border border-indigo-400/50 bg-indigo-500/20 px-4 py-2 text-xs font-bold text-indigo-100 hover:bg-indigo-500/30 disabled:opacity-50"
                >
                  {saving ? 'Saving Decision...' : 'Save Advisory Decision to Log'}
                </button>
              </form>

              {/* Formal Bank Notice Preview + Decision History */}
              <div className="xl:col-span-6 space-y-4">
                <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <FileText className="h-4 w-4 text-cyan-400" />
                      <h3 className="text-xs font-semibold text-white">Formal Bank Hold Notice Preview</h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText?.(
                          has1930Complaint
                            ? `${generatedNotice}\n\n[1930 NCRP Advisory Escalation Reference Logged]`
                            : generatedNotice
                        );
                        setCopiedNotice(true);
                        setTimeout(() => setCopiedNotice(false), 1800);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-[10px] text-slate-300 hover:text-white"
                    >
                      <Copy className="h-3 w-3" /> {copiedNotice ? 'Copied' : 'Copy Notice'}
                    </button>
                  </div>
                  <pre
                    data-testid="advisory-customer-notice"
                    className="whitespace-pre-wrap rounded-xl border border-slate-800 bg-slate-950/90 p-3 font-mono text-[11px] text-slate-200 max-h-56 overflow-y-auto"
                  >
                    {has1930Complaint
                      ? `${generatedNotice}\n\n[1930 NCRP Advisory Escalation Reference Logged]`
                      : generatedNotice}
                  </pre>
                </div>

                <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-2">
                  <div className="flex items-center gap-2">
                    <History className="h-4 w-4 text-indigo-400" />
                    <h3 className="text-xs font-semibold text-white">
                      Append-Only Decision History ({decisionHistory.length})
                    </h3>
                  </div>
                  {decisionHistory.length === 0 ? (
                    <div className="text-xs text-slate-400">
                      No advisory decisions recorded for this account yet.
                    </div>
                  ) : (
                    <div className="max-h-36 overflow-y-auto space-y-1.5">
                      {decisionHistory.map((d) => (
                        <div
                          key={d.decisionId}
                          className="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-[11px]"
                        >
                          <div className="flex items-center justify-between font-mono text-cyan-200">
                            <span>{d.decisionId} • {d.decisionKind}</span>
                            <span>Hold {formatInr(d.hold)}</span>
                          </div>
                          {d.reason && <div className="text-slate-300 mt-0.5">{d.reason}</div>}
                          <div className="text-[10px] text-slate-500 mt-0.5">
                            {d.actor} • {formatUtcTimestamp(d.createdAt)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* ROW 5: Chronological Account Transaction Ledger + Row Snapshot Inspection */}
            <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-white">
                  Chronological Proportionate Ledger ({ledgerSteps.length} steps)
                </h3>
                <span className="text-[11px] text-slate-400">
                  Click any transaction row to inspect exact step snapshot bounds
                </span>
              </div>

              {inspectedStep && (
                <div
                  data-testid="workspace-step-snapshot"
                  className="rounded-xl border border-cyan-500/30 bg-cyan-500/10 p-3 text-xs flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <span className="font-mono font-bold text-cyan-200">
                      Snapshot @ {inspectedStep.txId} ({inspectedStep.kind})
                    </span>{' '}
                    <span className="text-slate-300">
                      with {formatAccountDisplayLabel(inspectedStep.counterpartyId)} •{' '}
                      {formatUtcTimestamp(inspectedStep.timestamp)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
                    <span>
                      Min..Max: <strong>{formatInr(inspectedStep.minBefore)}..{formatInr(inspectedStep.maxBefore)}</strong> →{' '}
                      <strong className="text-cyan-200">{formatInr(inspectedStep.minAfter)}..{formatInr(inspectedStep.maxAfter)}</strong>
                    </span>
                    <span>
                      Balance:{' '}
                      <strong data-testid="workspace-snapshot-balance">
                        {balanceHistoryUnavailable ? 'Unavailable' : formatInr(inspectedStep.balanceAfter)}
                      </strong>
                    </span>
                    <span>LIBR: <strong>{formatInr(inspectedStep.librAfter)}</strong></span>
                    <button
                      type="button"
                      data-testid="workspace-load-snapshot-btn"
                      onClick={() => {
                        setIsPlaying(false);
                        setSnapshotAtMsOverride(
                          snapshotAtMsOverride === inspectedStep.ts ? null : inspectedStep.ts
                        );
                      }}
                      className="rounded-lg border border-cyan-400/50 bg-cyan-500/20 px-2 py-0.5 text-[10px] font-semibold text-cyan-100 hover:bg-cyan-500/30"
                    >
                      {snapshotAtMsOverride === inspectedStep.ts
                        ? 'Restore Latest'
                        : 'Load Historical Snapshot'}
                    </button>
                  </div>
                </div>
              )}

              <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/70">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
                    <tr>
                      <th className="px-3 py-2">Tx ID</th>
                      <th className="px-3 py-2">Time (UTC)</th>
                      <th className="px-3 py-2">Sender → Receiver</th>
                      <th className="px-3 py-2">Channel</th>
                      <th className="px-3 py-2 text-right">Amount</th>
                      <th className="px-3 py-2">Susp Range After</th>
                      <th className="px-3 py-2 text-right">Balance After</th>
                      <th className="px-3 py-2 text-right">LIBR After</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {ledgerSteps.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-3 py-6 text-center text-slate-500">
                          No eligible settled transactions recorded for this account at the current step.
                        </td>
                      </tr>
                    ) : (
                      ledgerSteps.map((step) => {
                        const isInspected = inspectedStep?.txId === step.txId;
                        const selfLabel = formatAccountDisplayLabel(activeAccountId, accountObj);
                        const peerLabel = formatAccountDisplayLabel(step.counterpartyId);
                        return (
                          <tr
                            key={step.txId}
                            onClick={() => setInspectedStepTxId(step.txId)}
                            className={`cursor-pointer transition ${
                              isInspected ? 'bg-cyan-500/15' : 'hover:bg-slate-800/40'
                            }`}
                          >
                            <td className="px-3 py-2 font-mono text-cyan-300 whitespace-nowrap">
                              {step.txId}
                              {step.isSeed && (
                                <span className="ml-1.5 rounded border border-rose-500/40 bg-rose-500/15 px-1 py-0.5 text-[9px] text-rose-200">
                                  SEED
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                              {formatUtcTimestamp(step.timestamp)}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <span className="inline-flex items-center gap-1 font-mono text-[11px]">
                                {step.kind === 'IN' ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleSelectAccount(step.counterpartyId);
                                      }}
                                      className="text-cyan-300 underline decoration-cyan-500/40 hover:text-cyan-200"
                                    >
                                      {peerLabel}
                                    </button>
                                    <span className="text-slate-500">→</span>
                                    <span className="text-slate-200">{selfLabel}</span>
                                  </>
                                ) : (
                                  <>
                                    <span className="text-slate-200">{selfLabel}</span>
                                    <span className="text-slate-500">→</span>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleSelectAccount(step.counterpartyId);
                                      }}
                                      className="text-cyan-300 underline decoration-cyan-500/40 hover:text-cyan-200"
                                    >
                                      {peerLabel}
                                    </button>
                                  </>
                                )}
                              </span>
                            </td>
                            <td className="px-3 py-2 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                              {step.channel || 'UPI'}
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-semibold text-white whitespace-nowrap">
                              {formatInr(step.amount)}
                            </td>
                            <td className="px-3 py-2 font-mono text-[11px] text-amber-200 whitespace-nowrap">
                              {formatInr(step.minAfter)}..{formatInr(step.maxAfter)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono text-slate-200 whitespace-nowrap">
                              {balanceHistoryUnavailable ? 'Unavailable' : formatInr(step.balanceAfter)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono text-cyan-200 whitespace-nowrap">
                              {formatInr(step.librAfter)}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}

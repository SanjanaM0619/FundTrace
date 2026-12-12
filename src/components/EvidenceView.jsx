import React, { useEffect, useMemo, useRef, useState } from 'react';
import cytoscape from 'cytoscape';
import {
  CheckCircle2,
  Cpu,
  GitBranch,
  GitCompare,
  HelpCircle,
  Layers,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  SkipBack,
  SkipForward
} from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  getAttributionEnvelope,
  getMinimumFreezeSet,
  runFreezeSimulation
} from '../integration/attributionAdapter.js';
import { formatAccountDisplayLabel, formatCurrency, maskAccountId } from '../utils/typology.js';
import { buildTrailSteps, getNextReplayStep } from '../utils/trailReplay.js';
import { MaskedAccountTag, TypologyBadge, useAccountInspect } from './TypologyBadge.jsx';
import CounterfactualPanel from './CounterfactualPanel.jsx';

export default function EvidenceView({
  finding,
  accounts,
  transactions,
  onRecordAudit,
  availableFindings = [],
  onSelectFinding = null,
  sourceFilter = 'all'
}) {
  const onInspectAccount = useAccountInspect();
  const cyContainerRef = useRef(null);
  const [selectedReasonIdx, setSelectedReasonIdx] = useState(null);
  const [selectedWitnessMode, setSelectedWitnessMode] = useState(null);
  const [detailTab, setDetailTab] = useState('facts'); // 'facts' | 'models' | 'uncertainty'
  const [simulateCutFreeze, setSimulateCutFreeze] = useState(true);

  // Pause & Replay state
  const [trailScope, setTrailScope] = useState('case'); // 'case' | 'ledger'
  const [isPlaying, setIsPlaying] = useState(false);
  const [replayStep, setReplayStep] = useState(null); // null = show full trail, 0..N-1 = active replay index
  const [playbackSpeedMs, setPlaybackSpeedMs] = useState(1100);

  const envelope = useMemo(
    () =>
      finding
        ? getAttributionEnvelope(finding.caseId, accounts, transactions, finding, {
            ledger: finding.ledger,
            trailIds: finding.globalTrailIds ?? finding.evidenceTxIds
          })
        : null,
    [finding, accounts, transactions]
  );

  const minFreezeSet = useMemo(
    () =>
      finding
        ? getMinimumFreezeSet(finding.caseId, accounts, transactions, finding, {
            trailIds: finding.trailIds ?? finding.evidenceTxIds
          })
        : null,
    [finding, accounts, transactions]
  );

  const freezeSim = useMemo(() => {
    if (!finding) return null;
    const trailIds = finding.trailIds ?? finding.evidenceTxIds ?? [];
    const matchingTimes = transactions
      .filter((t) => (trailIds instanceof Set ? trailIds.has(t.id ?? t.txId) : trailIds.includes(t.id ?? t.txId)))
      .map((t) => Date.parse(t.timestamp))
      .filter((ms) => Number.isFinite(ms));
    const cutStartMs = matchingTimes.length > 0 ? Math.min(...matchingTimes) : Date.now();

    const frozenMap = {};
    if (simulateCutFreeze && minFreezeSet?.accounts?.length) {
      for (const accId of minFreezeSet.accounts) {
        frozenMap[accId] = cutStartMs;
      }
    }
    // Only include actual P2 engine freezes (status === 'frozen'), never dashboard SIMULATED_HOLD
    for (const acc of accounts) {
      const id = acc.accountId ?? acc.id;
      if (acc.status === 'frozen') {
        frozenMap[id] = frozenMap[id] ?? cutStartMs;
      }
    }
    return runFreezeSimulation({ transactions, trailIds, frozen: frozenMap });
  }, [finding, accounts, transactions, minFreezeSet, simulateCutFreeze]);

  const txMap = useMemo(() => new Map(transactions.map((t) => [t.id ?? t.txId, t])), [transactions]);

  const trailSteps = useMemo(
    () =>
      buildTrailSteps({
        edges: finding?.graphEdges || [],
        transactions,
        mode: trailScope
      }),
    [finding, transactions, trailScope]
  );

  const evidenceTransactions = useMemo(
    () => (finding?.evidenceTxIds || []).map((id) => txMap.get(id)).filter(Boolean),
    [finding, txMap]
  );

  const extractWitnessIds = (w) => {
    if (Array.isArray(w)) return w;
    if (w && Array.isArray(w.steps)) return w.steps.map((s) => s.id ?? s.txId).filter(Boolean);
    return [];
  };

  const witnessMinIds = useMemo(() => extractWitnessIds(envelope?.witnessMin), [envelope]);
  const witnessMaxIds = useMemo(() => extractWitnessIds(envelope?.witnessMax), [envelope]);

  const witnessMinTxs = useMemo(
    () => witnessMinIds.map((id) => txMap.get(id)).filter(Boolean),
    [witnessMinIds, txMap]
  );

  const witnessMaxTxs = useMemo(
    () => witnessMaxIds.map((id) => txMap.get(id)).filter(Boolean),
    [witnessMaxIds, txMap]
  );

  const highlightedTxIds = useMemo(() => {
    if (!finding) return new Set();
    if (selectedReasonIdx !== null) {
      const detail = finding.reasonDetails?.[selectedReasonIdx];
      return new Set(detail?.observedTxIds || finding.evidenceTxIds || []);
    }
    if (selectedWitnessMode === 'min') return new Set(witnessMinIds);
    if (selectedWitnessMode === 'max') return new Set(witnessMaxIds);
    return new Set();
  }, [finding, selectedReasonIdx, selectedWitnessMode, witnessMinIds, witnessMaxIds]);

  // Reset selections when case or scope changes
  useEffect(() => {
    setSelectedReasonIdx(null);
    setSelectedWitnessMode(null);
    setIsPlaying(false);
    setReplayStep(null);
  }, [finding?.caseId, trailScope]);

  // Replay timer loop
  useEffect(() => {
    if (!isPlaying || trailSteps.length === 0) return undefined;

    const timer = setInterval(() => {
      setReplayStep((prev) => {
        const current = prev === null ? -1 : prev;
        if (current >= trailSteps.length - 1) {
          setIsPlaying(false);
          return trailSteps.length - 1;
        }
        return getNextReplayStep(current, trailSteps.length);
      });
    }, playbackSpeedMs);

    return () => clearInterval(timer);
  }, [isPlaying, trailSteps.length, playbackSpeedMs]);

  const activeReplayHop =
    replayStep !== null && replayStep >= 0 && replayStep < trailSteps.length
      ? trailSteps[replayStep]
      : null;

  useEffect(() => {
    if (!cyContainerRef.current || !finding) return undefined;

    const nodeIds = new Set(trailScope === 'case' ? finding.relatedAccountIds || [] : []);
    if (finding.accountId) nodeIds.add(finding.accountId);
    trailSteps.forEach((step) => {
      nodeIds.add(step.source);
      nodeIds.add(step.target);
    });

    const freezeAccountSet = new Set(minFreezeSet?.accounts || []);
    const isReplaying = replayStep !== null;

    const elements = [
      ...Array.from(nodeIds).map((accId) => {
        const isCurrentNode =
          activeReplayHop && (activeReplayHop.source === accId || activeReplayHop.target === accId);
        return {
          data: {
            id: accId,
            label: `${formatAccountDisplayLabel(accId)}${accId === finding.accountId ? ' ★' : ''}`,
            isFocus: accId === finding.accountId ? 'yes' : 'no',
            inFreezeSet: freezeAccountSet.has(accId) ? 'yes' : 'no',
            isCurrentNode: isCurrentNode ? 'yes' : 'no'
          }
        };
      }),
      ...trailSteps.map((step, idx) => {
        let replayState = 'full';
        if (isReplaying) {
          if (idx === replayStep) replayState = 'current';
          else if (idx < replayStep) replayState = 'visited';
          else replayState = 'future';
        }
        const matchesFilter = highlightedTxIds.size === 0 || highlightedTxIds.has(step.txId);

        return {
          data: {
            id: step.id,
            source: step.source,
            target: step.target,
            txId: step.txId,
            label: `${step.txId} (${formatCurrency(step.amount)})`,
            replayState,
            highlighted: matchesFilter ? 'yes' : 'no'
          }
        };
      })
    ];

    let cy = null;
    try {
      cy = cytoscape({
        container: cyContainerRef.current,
      elements,
      style: [
        {
          selector: 'node',
          style: {
            label: 'data(label)',
            'background-color': '#1e293b',
            'border-width': 2,
            'border-color': '#64748b',
            color: '#e2e8f0',
            'font-size': '10px',
            'text-valign': 'bottom',
            'text-margin-y': 6,
            width: 32,
            height: 32
          }
        },
        {
          selector: 'node[isFocus = "yes"]',
          style: {
            'background-color': '#0e7490',
            'border-color': '#22d3ee',
            'border-width': 3
          }
        },
        {
          selector: 'node[inFreezeSet = "yes"]',
          style: {
            'border-color': '#f59e0b',
            'border-style': 'dashed'
          }
        },
        {
          selector: 'node[isCurrentNode = "yes"]',
          style: {
            'background-color': '#b45309',
            'border-color': '#fbbf24',
            'border-width': 3.5
          }
        },
        {
          selector: 'edge',
          style: {
            width: 2,
            'line-color': '#475569',
            'target-arrow-color': '#475569',
            'target-arrow-shape': 'triangle',
            'curve-style': 'bezier',
            label: 'data(label)',
            'font-size': '9px',
            color: '#94a3b8',
            'text-background-color': '#020617',
            'text-background-opacity': 0.85,
            'text-background-padding': '2px'
          }
        },
        {
          selector: 'edge[highlighted = "yes"][replayState = "full"]',
          style: {
            width: 3,
            'line-color': '#22d3ee',
            'target-arrow-color': '#22d3ee',
            color: '#e0f2fe'
          }
        },
        {
          selector: 'edge[highlighted = "no"]',
          style: { opacity: 0.2 }
        },
        {
          selector: 'edge[replayState = "visited"]',
          style: {
            width: 3,
            'line-color': '#22d3ee',
            'target-arrow-color': '#22d3ee',
            color: '#bae6fd',
            opacity: 0.85
          }
        },
        {
          selector: 'edge[replayState = "current"]',
          style: {
            width: 4.5,
            'line-color': '#fbbf24',
            'target-arrow-color': '#fbbf24',
            color: '#fef08a',
            opacity: 1
          }
        },
        {
          selector: 'edge[replayState = "future"]',
          style: {
            'line-style': 'dashed',
            opacity: 0.12
          }
        }
      ],
        layout: { name: 'circle', padding: 24 }
      });

      cy.on('tap', 'node', (evt) => {
        const nodeId = evt.target.id();
        if (nodeId && onInspectAccount) {
          onInspectAccount(nodeId);
        }
      });
    } catch {
      return undefined;
    }

    return () => cy?.destroy();
  }, [finding, minFreezeSet, highlightedTxIds, trailSteps, replayStep, activeReplayHop, trailScope, onInspectAccount]);

  if (!finding) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-8 text-center text-xs text-slate-400">
        {sourceFilter === 'paydemo'
          ? 'No settled PayDemo transactions or cases imported yet for the Evidence graph.'
          : 'Select a case to inspect evidence.'}
      </div>
    );
  }

  const attributionChartData = envelope
    ? [
        {
          name: 'Bands',
          Provable: envelope.bands.provable,
          Contested: envelope.bands.contested,
          Unlinked: envelope.bands.unlinked
        }
      ]
    : [];

  function handleSelectReason(idx, detail) {
    const next = selectedReasonIdx === idx ? null : idx;
    setSelectedReasonIdx(next);
    setSelectedWitnessMode(null);
    if (next !== null) {
      onRecordAudit?.({
        action: 'EVIDENCE_FINDING_SELECTED',
        targetId: finding.caseId,
        details: { ruleId: detail.ruleId }
      });
    }
  }

  function handleTogglePlayPause() {
    if (trailSteps.length === 0) return;
    if (isPlaying) {
      setIsPlaying(false);
      onRecordAudit?.({
        action: 'TRAIL_REPLAY_PAUSED',
        targetId: finding.caseId,
        details: { step: replayStep, scope: trailScope }
      });
      return;
    }

    // Start from step 0 if not yet started or already at the final hop
    if (replayStep === null || replayStep >= trailSteps.length - 1) {
      setReplayStep(0);
    }
    setIsPlaying(true);
    onRecordAudit?.({
      action: 'TRAIL_REPLAY_STARTED',
      targetId: finding.caseId,
      details: { scope: trailScope }
    });
  }

  function handleStepBack() {
    setIsPlaying(false);
    if (trailSteps.length === 0) return;
    setReplayStep((prev) => {
      if (prev === null) return trailSteps.length - 1;
      return Math.max(0, prev - 1);
    });
  }

  function handleStepForward() {
    setIsPlaying(false);
    if (trailSteps.length === 0) return;
    setReplayStep((prev) => {
      if (prev === null) return 0;
      return Math.min(trailSteps.length - 1, prev + 1);
    });
  }

  function handleResetReplay() {
    setIsPlaying(false);
    setReplayStep(null);
  }

  const graphNodeIds = useMemo(() => {
    const ids = new Set(trailScope === 'case' ? finding.relatedAccountIds || [] : []);
    if (finding.accountId) ids.add(finding.accountId);
    trailSteps.forEach((step) => {
      if (step.source) ids.add(step.source);
      if (step.target) ids.add(step.target);
    });
    return Array.from(ids);
  }, [finding, trailSteps, trailScope]);

  return (
    <div className="space-y-4">
      {/* Compact Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800/90 bg-slate-900/60 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm font-bold text-cyan-300">{finding.caseId}</span>
          {finding.externalSource === 'PAYDEMO' ? (
            <span className="rounded-full border border-violet-400/50 bg-violet-500/15 px-2 py-0.5 text-[10px] font-bold text-violet-200">
              PAYDEMO SIMULATED
            </span>
          ) : (
            <span className="rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300">
              BASELINE
            </span>
          )}
          <MaskedAccountTag accountId={finding.accountId} />
          {availableFindings.length > 1 && typeof onSelectFinding === 'function' && (
            <select
              aria-label="Evidence Case Selector"
              value={finding.caseId}
              onChange={(e) => onSelectFinding(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-cyan-200"
            >
              {availableFindings.map((opt) => (
                <option key={opt.caseId} value={opt.caseId}>
                  {opt.caseId} ({opt.externalSource === 'PAYDEMO' ? 'PAYDEMO' : 'BASELINE'})
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {finding.isLiveFeedPreview && (
            <span className="rounded-full border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-0.5 text-[11px] text-cyan-200">
              Live Settled PayDemo Trail (No pattern rule triggered yet)
            </span>
          )}
          {(finding.reasons || []).map((r) => (
            <TypologyBadge key={r} ruleName={r} compact />
          ))}
        </div>
      </div>

      {/* Graph + Replay Controls + Attribution */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4 lg:col-span-7 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 font-semibold text-white">
                <GitBranch className="h-4 w-4 text-cyan-400" />
                Trail Graph
              </span>
              <div className="inline-flex rounded-lg bg-slate-950 p-0.5 border border-slate-800 text-[11px]">
                <button
                  type="button"
                  onClick={() => setTrailScope('case')}
                  className={`rounded-md px-2 py-0.5 font-medium ${
                    trailScope === 'case' ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Case Trail
                </button>
                <button
                  type="button"
                  onClick={() => setTrailScope('ledger')}
                  className={`rounded-md px-2 py-0.5 font-medium ${
                    trailScope === 'ledger' ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Full Ledger
                </button>
              </div>
            </div>

            <div className="flex items-center gap-3 text-[11px] text-slate-400">
              <span>● Focus</span>
              <span className="text-amber-300">◌ Freeze Set</span>
              {(selectedReasonIdx !== null || selectedWitnessMode !== null) && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedReasonIdx(null);
                    setSelectedWitnessMode(null);
                  }}
                  className="text-cyan-300 hover:underline"
                >
                  Reset Highlight
                </button>
              )}
            </div>
          </div>

          <div ref={cyContainerRef} className="h-64 w-full rounded-xl border border-slate-800 bg-slate-950" />

          {/* Interactive Graph Nodes & Directed Edges Summary */}
          <div
            data-testid="evidence-graph-details"
            className="rounded-xl border border-slate-800/80 bg-slate-950/70 p-2.5 space-y-2 text-xs"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] font-semibold uppercase text-slate-400 mr-1">
                Graph Nodes ({graphNodeIds.length}):
              </span>
              {graphNodeIds.map((nodeId) => (
                <MaskedAccountTag key={nodeId} accountId={nodeId} />
              ))}
            </div>
            {trailSteps.length > 0 && (
              <div className="max-h-28 overflow-y-auto space-y-1 border-t border-slate-800/70 pt-1.5">
                {trailSteps.map((step) => (
                  <div
                    key={step.id}
                    className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-300"
                  >
                    <span>
                      <strong className="text-cyan-300">{step.txId}</strong>:{' '}
                      {formatAccountDisplayLabel(step.source)} → {formatAccountDisplayLabel(step.target)}
                    </span>
                    <span className="text-slate-400">
                      {formatCurrency(step.amount)} •{' '}
                      {step.timestamp ? `${new Date(step.timestamp).toISOString().replace('T', ' ').slice(0, 19)}Z` : ''}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Pause & Replay Bar */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleTogglePlayPause}
                  aria-label={isPlaying ? 'Pause Trail Replay' : 'Play Trail Replay'}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    isPlaying
                      ? 'bg-amber-500/20 border border-amber-400/50 text-amber-200 hover:bg-amber-500/30'
                      : 'bg-cyan-600 text-white hover:bg-cyan-500'
                  }`}
                >
                  {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  {isPlaying ? 'Pause' : replayStep !== null && replayStep < trailSteps.length - 1 ? 'Resume' : 'Replay'}
                </button>
                <button
                  type="button"
                  onClick={handleStepBack}
                  title="Previous Hop"
                  aria-label="Previous Hop"
                  className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800"
                >
                  <SkipBack className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleStepForward}
                  title="Next Hop"
                  aria-label="Next Hop"
                  className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800"
                >
                  <SkipForward className="h-3.5 w-3.5" />
                </button>
                {replayStep !== null && (
                  <button
                    type="button"
                    onClick={handleResetReplay}
                    title="Show Full Trail"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:bg-slate-800"
                  >
                    <RotateCcw className="h-3 w-3" /> Full
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 text-[11px]">
                <span className="font-mono text-slate-300">
                  {replayStep === null ? `All ${trailSteps.length} hops` : `Hop ${replayStep + 1} / ${trailSteps.length}`}
                </span>
                <select
                  aria-label="Replay Speed"
                  value={playbackSpeedMs}
                  onChange={(e) => setPlaybackSpeedMs(Number(e.target.value))}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-200"
                >
                  <option value={1800}>0.5x</option>
                  <option value={1100}>1x</option>
                  <option value={550}>2x</option>
                </select>
              </div>
            </div>

            {trailSteps.length > 0 && (
              <input
                type="range"
                aria-label="Money Trail Replay Scrubber"
                min={0}
                max={trailSteps.length - 1}
                value={replayStep === null ? trailSteps.length - 1 : replayStep}
                onChange={(e) => {
                  setIsPlaying(false);
                  setReplayStep(Number(e.target.value));
                }}
                className="w-full accent-amber-400 cursor-pointer"
              />
            )}

            {activeReplayHop && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs">
                <span className="font-mono text-amber-200">
                  <strong>{activeReplayHop.txId}</strong>: {formatAccountDisplayLabel(activeReplayHop.source)} →{' '}
                  {formatAccountDisplayLabel(activeReplayHop.target)}
                </span>
                <span className="font-mono text-white">
                  {formatCurrency(activeReplayHop.amount)} • {activeReplayHop.channel} •{' '}
                  <span className="text-slate-300">
                    {activeReplayHop.timestamp ? new Date(activeReplayHop.timestamp).toISOString().slice(11, 19) + 'Z' : ''}
                  </span>
                </span>
              </div>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4 lg:col-span-5 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-white">
              <Layers className="h-4 w-4 text-emerald-400" />
              Attribution Envelope
            </span>
            <span className="font-mono text-[11px] text-amber-300">
              Cut: {formatCurrency(minFreezeSet?.cutValue ?? envelope?.max ?? 0)}
            </span>
          </div>

          {envelope && (
            <>
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5">
                  <div className="text-[10px] uppercase text-emerald-300">Provable</div>
                  <div className="font-mono font-bold text-white">{formatCurrency(envelope.bands.provable)}</div>
                </div>
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5">
                  <div className="text-[10px] uppercase text-amber-300">Contested</div>
                  <div className="font-mono font-bold text-white">{formatCurrency(envelope.bands.contested)}</div>
                </div>
                <div className="rounded-xl border border-slate-700 bg-slate-950 p-2.5">
                  <div className="text-[10px] uppercase text-slate-400">Unlinked</div>
                  <div className="font-mono font-bold text-slate-200">{formatCurrency(envelope.bands.unlinked)}</div>
                </div>
              </div>

              <div className="h-16 w-full">
                {typeof ResizeObserver === 'function' && (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={attributionChartData} layout="vertical" margin={{ left: 0, right: 6 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis type="number" hide />
                      <YAxis type="category" dataKey="name" hide />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', fontSize: '11px' }}
                      />
                      <Bar dataKey="Provable" stackId="a" fill="#10b981" />
                      <Bar dataKey="Contested" stackId="a" fill="#f59e0b" />
                      <Bar dataKey="Unlinked" stackId="a" fill="#475569" />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>

              <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs">
                <span className="text-slate-400">Freeze Set</span>
                <span className="font-mono text-amber-300">
                  {minFreezeSet?.unsupported
                    ? `Unsupported (${minFreezeSet.reason || 'Ambiguous SCC'})`
                    : (minFreezeSet?.accounts || []).map((id) => formatAccountDisplayLabel(id)).join(', ') || 'N/A'}
                </span>
              </div>

              {freezeSim && (
                <div className="rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Freeze Simulator (freezeAt)</span>
                    <button
                      type="button"
                      onClick={() => setSimulateCutFreeze((v) => !v)}
                      className="text-[11px] font-medium text-cyan-300 hover:underline"
                    >
                      {simulateCutFreeze ? 'Cut Preview: ON' : 'Holds Only'}
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
                    <div>
                      <span className="text-slate-500">Saved: </span>
                      <span className="text-emerald-300">{formatCurrency(freezeSim.saved)}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">In-Flight: </span>
                      <span className="text-slate-200">{formatCurrency(freezeSim.inFlight)}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">Blocked: </span>
                      <span className="text-rose-300">{formatCurrency(freezeSim.wronglyBlocked)}</span>
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedReasonIdx(null);
                    setSelectedWitnessMode(selectedWitnessMode === 'min' ? null : 'min');
                  }}
                  className={`rounded-xl border px-2.5 py-2 text-left text-xs transition ${
                    selectedWitnessMode === 'min'
                      ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                      : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <div className="font-semibold text-[11px]">Min Witnesses</div>
                  <div className="font-mono text-[11px] text-slate-400 truncate">
                    {witnessMinTxs.map((t) => t.txId).join(', ') || 'None'}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedReasonIdx(null);
                    setSelectedWitnessMode(selectedWitnessMode === 'max' ? null : 'max');
                  }}
                  className={`rounded-xl border px-2.5 py-2 text-left text-xs transition ${
                    selectedWitnessMode === 'max'
                      ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                      : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <div className="font-semibold text-[11px]">Max Witnesses</div>
                  <div className="font-mono text-[11px] text-slate-400 truncate">
                    {witnessMaxTxs.map((t) => t.txId).join(', ') || 'None'}
                  </div>
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Tabbed Facts vs Model Outputs vs Assumptions/Uncertainty */}
      <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4 space-y-3">
        <div className="inline-flex rounded-xl bg-slate-950 p-1 border border-slate-800 text-xs">
          <button
            type="button"
            onClick={() => setDetailTab('facts')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium ${
              detailTab === 'facts' ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-400 hover:text-white'
            }`}
          >
            <CheckCircle2 className="h-3.5 w-3.5" /> Observed Facts ({evidenceTransactions.length})
          </button>
          <button
            type="button"
            onClick={() => setDetailTab('models')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium ${
              detailTab === 'models' ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Cpu className="h-3.5 w-3.5" /> Model & Rules ({(finding.reasonDetails || []).length})
          </button>
          <button
            type="button"
            onClick={() => setDetailTab('uncertainty')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium ${
              detailTab === 'uncertainty' ? 'bg-amber-500/20 text-amber-300' : 'text-slate-400 hover:text-white'
            }`}
          >
            <HelpCircle className="h-3.5 w-3.5" /> Assumptions & Uncertainty
          </button>
          <button
            type="button"
            onClick={() => setDetailTab('counterfactuals')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium ${
              detailTab === 'counterfactuals' ? 'bg-indigo-500/20 text-indigo-300' : 'text-slate-400 hover:text-white'
            }`}
          >
            <GitCompare className="h-3.5 w-3.5" /> Counterfactuals
          </button>
        </div>

        {detailTab === 'facts' && (
          <div className="max-h-56 overflow-auto rounded-xl border border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950 text-slate-400">
                <tr>
                  <th className="px-3 py-2">Tx ID</th>
                  <th className="px-3 py-2">Route</th>
                  <th className="px-3 py-2">Channel</th>
                  <th className="px-3 py-2 text-right">Amount</th>
                  <th className="px-3 py-2">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {evidenceTransactions.map((tx) => {
                  const isReplayActive = activeReplayHop?.txId === tx.txId;
                  const isHighlighted = highlightedTxIds.has(tx.txId);
                  return (
                    <tr
                      key={tx.txId}
                      className={
                        isReplayActive
                          ? 'bg-amber-500/20'
                          : isHighlighted
                            ? 'bg-cyan-500/15'
                            : ''
                      }
                    >
                      <td className="px-3 py-2 font-mono text-cyan-300">{tx.txId}</td>
                      <td className="px-3 py-2 font-mono text-slate-300">
                        <MaskedAccountTag accountId={tx.from} /> → <MaskedAccountTag accountId={tx.to} />
                      </td>
                      <td className="px-3 py-2">{tx.channel}</td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-white">
                        {formatCurrency(tx.amount)}
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-400">
                        {new Date(tx.timestamp).toISOString().slice(11, 19)}Z
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {detailTab === 'models' && (
          <div className="space-y-2">
            <div className="flex gap-3 text-xs font-mono">
              <span className="rounded-lg bg-slate-950 border border-slate-800 px-3 py-1.5">
                Rule: <strong>{finding.modelOutputs?.ruleEngineScore ?? finding.ruleRisk}</strong>
              </span>
              <span className="rounded-lg bg-slate-950 border border-slate-800 px-3 py-1.5">
                ML:{' '}
                <strong>
                  {finding.modelOutputs?.mlAnomalyScore !== null &&
                  finding.modelOutputs?.mlAnomalyScore !== undefined
                    ? finding.modelOutputs.mlAnomalyScore
                    : finding.mlScore !== null && finding.mlScore !== undefined
                      ? finding.mlScore
                      : 'Unavailable'}
                </strong>
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(finding.reasonDetails || []).map((detail, idx) => (
                <button
                  key={`${detail.ruleId}-${idx}`}
                  type="button"
                  onClick={() => handleSelectReason(idx, detail)}
                  className={`rounded-xl border p-3 text-left text-xs transition ${
                    selectedReasonIdx === idx
                      ? 'border-cyan-400 bg-cyan-500/15'
                      : 'border-slate-800 bg-slate-950 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <TypologyBadge ruleName={detail.ruleId} compact />
                    <span className="font-mono text-[10px] text-slate-400">
                      {(detail.observedTxIds || []).join(', ')}
                    </span>
                  </div>
                  <p className="text-slate-300">{detail.detail}</p>
                </button>
              ))}
            </div>
          </div>
        )}

        {detailTab === 'uncertainty' && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
            <div className="rounded-xl border border-amber-500/30 bg-slate-950/70 p-3 space-y-1.5">
              <div className="inline-flex items-center gap-1.5 font-semibold text-amber-300">
                <ShieldCheck className="h-3.5 w-3.5" /> Assumptions
              </div>
              <ul className="list-disc pl-4 space-y-1 text-slate-300">
                {(finding.assumptions || []).map((a, i) => (
                  <li key={i}>{a}</li>
                ))}
              </ul>
            </div>
            <div className="rounded-xl border border-rose-500/30 bg-slate-950/70 p-3 space-y-1.5">
              <div className="inline-flex items-center gap-1.5 font-semibold text-rose-300">
                <HelpCircle className="h-3.5 w-3.5" /> Unresolved Uncertainty
              </div>
              <ul className="list-disc pl-4 space-y-1 text-slate-300">
                {(finding.uncertainty || []).map((u, i) => (
                  <li key={i}>{u}</li>
                ))}
              </ul>
            </div>
          </div>
        )}
        {detailTab === 'counterfactuals' && (
          <CounterfactualPanel
            finding={finding}
            accounts={accounts}
            transactions={transactions}
          />
        )}
      </div>
    </div>
  );
}

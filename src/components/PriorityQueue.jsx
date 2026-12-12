import React, { useMemo, useState } from 'react';
import { Eye, FileText, Filter, Sparkles } from 'lucide-react';
import { formatCurrency, getTypologyLabel } from '../utils/typology.js';
import {
  ALL_INVESTIGATION_CATEGORIES,
  matchesInvestigationCategory
} from '../utils/investigationCategories.js';
import { MaskedAccountTag, TypologyBadge } from './TypologyBadge.jsx';

const LEVEL_BADGES = {
  CRITICAL: 'bg-rose-500/20 text-rose-300 border-rose-500/50',
  HIGH: 'bg-orange-500/20 text-orange-300 border-orange-500/50',
  MEDIUM: 'bg-amber-500/20 text-amber-300 border-amber-500/50',
  LOW: 'bg-slate-700/60 text-slate-300 border-slate-600'
};

const SEVERITY_ORDER = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3
};

const CASE_STATUSES = ['OPEN', 'IN_REVIEW', 'ESCALATED', 'SIMULATED_HOLD_PLACED', 'CLOSED'];

export function sortQueueBySeverity(queue = []) {
  return [...queue].sort((a, b) => {
    const rankA = SEVERITY_ORDER[a.priorityLevel] ?? 99;
    const rankB = SEVERITY_ORDER[b.priorityLevel] ?? 99;
    if (rankA !== rankB) return rankA - rankB;
    const scoreDiff = Number(b.priorityScore || 0) - Number(a.priorityScore || 0);
    if (scoreDiff !== 0) return scoreDiff;
    return String(a.caseId || '').localeCompare(String(b.caseId || ''));
  });
}

function matchesPriorityFilter(priorityLevel, selectedPriority) {
  if (selectedPriority === 'ALL') return true;
  if (selectedPriority === 'HIGH') {
    return priorityLevel === 'HIGH' || priorityLevel === 'CRITICAL';
  }
  return priorityLevel === selectedPriority;
}

function matchesReasonFilter(reasons = [], selectedReason) {
  if (selectedReason === 'ALL') return true;
  return (reasons || []).some((r) => getTypologyLabel(r) === selectedReason);
}

export default function PriorityQueue({
  queue,
  transactions = [],
  sourceFilter = 'all',
  selectedCategory = ALL_INVESTIGATION_CATEGORIES,
  onResetCategory = null,
  selectedCaseId,
  newAlertCaseIds = new Set(),
  mlStatus = null,
  onSelectCase,
  onOpenEvidence,
  onOpenReport,
  onUpdateCaseStatus
}) {
  const [selectedReason, setSelectedReason] = useState('ALL');
  const [selectedPriority, setSelectedPriority] = useState('ALL');

  const sortedCases = useMemo(() => sortQueueBySeverity(queue), [queue]);

  const mlAlertsByAccount = useMemo(() => {
    const map = new Map();
    if (mlStatus?.available && Array.isArray(mlStatus.mlAlerts)) {
      for (const al of mlStatus.mlAlerts) {
        if (al?.accountId) {
          map.set(al.accountId, al);
        }
      }
    }
    return map;
  }, [mlStatus]);

  const standaloneMlAlerts = useMemo(() => {
    if (!mlStatus?.available || !Array.isArray(mlStatus.mlAlerts)) return [];
    const caseAccountIds = new Set(sortedCases.map((item) => item.accountId).filter(Boolean));
    return mlStatus.mlAlerts
      .filter((al) => al?.accountId && !caseAccountIds.has(al.accountId))
      .sort((a, b) => Number(b.score || 0) - Number(a.score || 0));
  }, [mlStatus, sortedCases]);

  const availableReasons = useMemo(() => {
    const labels = new Set();
    for (const item of sortedCases) {
      for (const r of item.reasons || []) {
        if (r) labels.add(getTypologyLabel(r));
      }
    }
    for (const al of standaloneMlAlerts) {
      for (const r of al.ruleNames || []) {
        if (r) labels.add(getTypologyLabel(r));
      }
    }
    return Array.from(labels).sort((a, b) => a.localeCompare(b));
  }, [sortedCases, standaloneMlAlerts]);

  const filteredCases = useMemo(
    () =>
      sortedCases.filter(
        (item) =>
          matchesInvestigationCategory(item, selectedCategory, transactions) &&
          matchesPriorityFilter(item.priorityLevel, selectedPriority) &&
          matchesReasonFilter(item.reasons, selectedReason)
      ),
    [sortedCases, selectedCategory, transactions, selectedPriority, selectedReason]
  );

  const filteredStandaloneAlerts = useMemo(() => {
    if (selectedPriority !== 'ALL') return [];
    if (selectedCategory && selectedCategory !== ALL_INVESTIGATION_CATEGORIES) return [];
    return standaloneMlAlerts.filter((al) => {
      if (sourceFilter === 'paydemo' && al.externalSource !== 'PAYDEMO') return false;
      if (sourceFilter === 'baseline' && al.externalSource === 'PAYDEMO') return false;
      return matchesReasonFilter(al.ruleNames, selectedReason);
    });
  }, [standaloneMlAlerts, selectedPriority, selectedCategory, selectedReason, sourceFilter]);

  const totalRowCount = sortedCases.length + standaloneMlAlerts.length;
  const visibleRowCount = filteredCases.length + filteredStandaloneAlerts.length;

  return (
    <div className="space-y-4">
      {/* Honest ML Status Notice */}
      {mlStatus && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800/90 bg-slate-900/60 px-4 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                mlStatus.available
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-rose-500/40 bg-rose-500/15 text-rose-300'
              }`}
            >
              {mlStatus.available ? `ML ACTIVE (${mlStatus.source})` : 'ML UNAVAILABLE'}
            </span>
            {typeof mlStatus.threshold === 'number' && (
              <span className="font-mono text-[11px] text-slate-400">
                Threshold: {mlStatus.threshold.toFixed(4)}
              </span>
            )}
            {mlStatus.reason && <span className="text-amber-300">{mlStatus.reason}</span>}
          </div>
          {mlStatus.syntheticBaselineNote && (
            <span className="text-[11px] text-slate-500">{mlStatus.syntheticBaselineNote}</span>
          )}
        </div>
      )}

      {/* Global Filter Controls directly above the Case / Account Table */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800/90 bg-slate-900/60 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-300">
            <Filter className="h-3.5 w-3.5 text-cyan-400" />
            Queue Filters
          </span>

          <div className="flex items-center gap-2">
            <label htmlFor="priority-reason-filter" className="text-[11px] font-medium text-slate-400">
              Reason
            </label>
            <select
              id="priority-reason-filter"
              aria-label="Filter by Reason"
              value={selectedReason}
              onChange={(e) => setSelectedReason(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
            >
              <option value="ALL">All Reasons</option>
              {availableReasons.map((reasonLabel) => (
                <option key={reasonLabel} value={reasonLabel}>
                  {reasonLabel}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="priority-level-filter" className="text-[11px] font-medium text-slate-400">
              Priority
            </label>
            <select
              id="priority-level-filter"
              aria-label="Filter by Priority"
              value={selectedPriority}
              onChange={(e) => setSelectedPriority(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
            >
              <option value="ALL">All Priorities</option>
              <option value="HIGH">HIGH</option>
              <option value="MEDIUM">MEDIUM</option>
              <option value="LOW">LOW</option>
            </select>
          </div>
        </div>

        <div className="text-[11px] font-mono text-slate-400">
          Showing {visibleRowCount} of {totalRowCount}
        </div>
      </div>

      {/* Queue Table */}
      <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-950/90 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-3 py-2.5">Rank</th>
                <th className="px-3 py-2.5">Case</th>
                <th className="px-3 py-2.5">Account</th>
                <th className="px-3 py-2.5 text-right">Rule / ML</th>
                <th className="px-3 py-2.5 text-right">Risk</th>
                <th className="px-3 py-2.5 text-right">At Risk</th>
                <th className="px-3 py-2.5 text-right">Urgency</th>
                <th className="px-3 py-2.5">Priority</th>
                <th className="px-3 py-2.5">Reasons</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5 text-right">Open</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {visibleRowCount === 0 ? (
                <tr>
                  <td colSpan={11} className="px-4 py-8 text-center text-slate-400">
                    {sourceFilter === 'paydemo' ? (
                      <div className="space-y-2">
                        <div className="font-semibold text-slate-200">No matching PayDemo cases</div>
                        {selectedCategory && selectedCategory !== ALL_INVESTIGATION_CATEGORIES && onResetCategory && (
                          <button
                            type="button"
                            onClick={onResetCategory}
                            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1 text-xs text-cyan-300 hover:bg-slate-800"
                          >
                            Reset Category
                          </button>
                        )}
                      </div>
                    ) : selectedCategory && selectedCategory !== ALL_INVESTIGATION_CATEGORIES ? (
                      <div className="space-y-2">
                        <div className="font-semibold text-slate-200">No cases in this category</div>
                        {onResetCategory && (
                          <button
                            type="button"
                            onClick={onResetCategory}
                            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1 text-xs text-cyan-300 hover:bg-slate-800"
                          >
                            Reset Category
                          </button>
                        )}
                      </div>
                    ) : (
                      'No cases or account anomalies match the selected filters.'
                    )}
                  </td>
                </tr>
              ) : (
                <>
                  {filteredCases.map((item, idx) => {
                    const isSelected = item.caseId === selectedCaseId;
                    const isNewAlert = newAlertCaseIds.has(item.caseId);
                    const matchedAlert = mlAlertsByAccount.get(item.accountId) || null;
                    const reasons = Array.isArray(item.reasons) ? item.reasons : [];
                    const displayedMlScore =
                      matchedAlert && typeof matchedAlert.score === 'number' && Number.isFinite(matchedAlert.score)
                        ? matchedAlert.score
                        : item.mlScore;

                    return (
                      <tr
                        key={item.caseId}
                        onClick={() => onSelectCase(item.caseId)}
                        className={`cursor-pointer transition ${
                          isNewAlert
                            ? 'bg-amber-500/10 hover:bg-amber-500/15 ring-1 ring-inset ring-amber-500/40'
                            : isSelected
                              ? 'bg-cyan-500/10'
                              : 'hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="px-3 py-2.5 font-mono whitespace-nowrap">
                          <span className="font-bold text-white">#{idx + 1}</span>{' '}
                          <span className="text-[10px] text-slate-400">vs #{item.rawRiskRank}</span>
                          {item.rankShift !== 0 && (
                            <span
                              className={`ml-1 rounded px-1 py-0.5 text-[10px] font-semibold ${
                                item.rankShift > 0
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : 'bg-slate-800 text-slate-400'
                              }`}
                            >
                              {item.rankShift > 0 ? `+${item.rankShift}` : item.rankShift}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-mono font-semibold text-cyan-300 whitespace-nowrap">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {item.caseId}
                            {item.finding?.externalSource === 'PAYDEMO' && (
                              <span className="rounded-full border border-violet-400/50 bg-violet-500/15 px-1.5 py-0.5 text-[9px] font-bold text-violet-200">
                                PAYDEMO SIMULATED
                              </span>
                            )}
                            {isNewAlert && (
                              <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/20 border border-amber-400/50 px-1.5 py-0.5 text-[10px] font-bold text-amber-300 animate-pulse">
                                <Sparkles className="h-2.5 w-2.5" /> NEW
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <MaskedAccountTag accountId={item.accountId} />
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                          <div className="flex flex-col items-end gap-1">
                            <span>
                              {item.ruleRisk.toFixed(2)} /{' '}
                              {displayedMlScore !== null && Number.isFinite(displayedMlScore) ? (
                                <span className={matchedAlert ? 'font-semibold text-amber-300' : 'text-slate-300'}>
                                  {displayedMlScore.toFixed(4)}
                                </span>
                              ) : (
                                <span title="ML score unavailable (not fabricated)" className="text-amber-300">
                                  N/A
                                </span>
                              )}
                            </span>
                            {matchedAlert && (
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                  matchedAlert.mlOnly
                                    ? 'bg-purple-500/20 text-purple-300 border border-purple-500/40'
                                    : 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                                }`}
                              >
                                {matchedAlert.mlOnly ? 'ML-ONLY' : 'RULE + ML'}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-200">
                          {(item.riskLikelihood * 100).toFixed(0)}%
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-white">
                          {formatCurrency(item.amountAtRisk)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-cyan-300">
                          {(item.urgency * 100).toFixed(0)}%
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                              LEVEL_BADGES[item.priorityLevel]
                            }`}
                          >
                            {item.priorityLevel}
                          </span>{' '}
                          <span className="font-mono text-slate-300">{item.priorityScore.toLocaleString()}</span>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap gap-1 max-w-[230px]">
                            {reasons.map((r) => (
                              <TypologyBadge key={r} ruleName={r} compact />
                            ))}
                          </div>
                        </td>
                        <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                          <select
                            aria-label={`Status for ${item.caseId}`}
                            value={item.status}
                            onChange={(e) => onUpdateCaseStatus(item.caseId, e.target.value)}
                            className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200"
                          >
                            {CASE_STATUSES.map((st) => (
                              <option key={st} value={st}>
                                {st}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => onOpenEvidence(item.caseId)}
                              title="Evidence View"
                              className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/25"
                            >
                              <Eye className="h-3 w-3" /> Evidence
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenReport(item.caseId)}
                              title="Investigation Report"
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                            >
                              <FileText className="h-3 w-3" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}

                  {filteredStandaloneAlerts.map((al) => {
                    const rowKey = `ml-${al.accountId}`;
                    const alertReasons = Array.isArray(al.ruleNames) ? al.ruleNames : [];
                    const ruleRatio = al.mlOnly ? null : Number(al.ruleRisk || 0) / 100;

                    return (
                      <tr key={rowKey} className="bg-slate-950/35 hover:bg-slate-800/30">
                        <td className="px-3 py-2.5 font-mono whitespace-nowrap">
                          <span className="rounded border border-purple-500/40 bg-purple-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-purple-300">
                            ML
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-[11px] italic text-slate-400 whitespace-nowrap">
                          Account Anomaly
                        </td>
                        <td className="px-3 py-2.5">
                          <MaskedAccountTag accountId={al.accountId} />
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                          <div className="flex flex-col items-end gap-1">
                            <span>
                              {ruleRatio !== null ? ruleRatio.toFixed(2) : '—'} /{' '}
                              <span className="font-semibold text-amber-300">{al.score.toFixed(4)}</span>
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                al.mlOnly
                                  ? 'bg-purple-500/20 text-purple-300 border border-purple-500/40'
                                  : 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                              }`}
                            >
                              {al.mlOnly ? 'ML-ONLY' : 'RULE + ML'}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-slate-500">—</td>
                        <td className="px-3 py-2.5 text-right font-mono text-slate-500">—</td>
                        <td className="px-3 py-2.5 text-right font-mono text-slate-500">—</td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span className="rounded-full border border-purple-500/40 bg-purple-500/15 px-2 py-0.5 text-[10px] font-semibold text-purple-200">
                            ML ANOMALY
                          </span>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap gap-1 max-w-[230px]">
                            {al.mlOnly ? (
                              <span className="rounded-md border border-purple-500/40 bg-purple-500/15 px-2 py-0.5 text-[10px] font-semibold text-purple-200">
                                IsolationForest Anomaly
                              </span>
                            ) : (
                              alertReasons.map((r) => <TypologyBadge key={r} ruleName={r} compact />)
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-[11px] text-slate-400 whitespace-nowrap">Account-level</td>
                        <td className="px-3 py-2.5 text-right text-[11px] text-slate-500 whitespace-nowrap">—</td>
                      </tr>
                    );
                  })}
                </>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

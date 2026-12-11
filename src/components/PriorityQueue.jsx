import React, { useState } from 'react';
import { ArrowUpDown, ChevronDown, ChevronUp, Eye, FileText, Sparkles } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import { PRIORITY_WEIGHTS_AND_ASSUMPTIONS } from '../integration/priorityAdapter.js';
import { formatCurrency } from '../utils/typology.js';
import { MaskedAccountTag, TypologyBadge } from './TypologyBadge.jsx';

const LEVEL_BADGES = {
  CRITICAL: 'bg-rose-500/20 text-rose-300 border-rose-500/50',
  HIGH: 'bg-orange-500/20 text-orange-300 border-orange-500/50',
  MEDIUM: 'bg-amber-500/20 text-amber-300 border-amber-500/50',
  LOW: 'bg-slate-700/60 text-slate-300 border-slate-600'
};

const CASE_STATUSES = ['OPEN', 'IN_REVIEW', 'ESCALATED', 'SIMULATED_HOLD_PLACED', 'CLOSED'];

export default function PriorityQueue({
  queue,
  selectedCaseId,
  newAlertCaseIds = new Set(),
  mlStatus = null,
  onSelectCase,
  onOpenEvidence,
  onOpenReport,
  onUpdateCaseStatus
}) {
  const [showFormula, setShowFormula] = useState(false);

  const chartData = queue.map((item) => ({
    caseId: item.caseId.replace('CASE-', ''),
    PriorityK: Math.round(item.priorityScore / 1000),
    RawRiskPct: Math.round(item.riskLikelihood * 100)
  }));

  return (
    <div className="space-y-4">
      {/* Compact Formula Bar + Toggleable Details */}
      <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono rounded-lg bg-cyan-500/10 border border-cyan-500/30 px-2.5 py-1 text-cyan-200">
              {PRIORITY_WEIGHTS_AND_ASSUMPTIONS.formula}
            </span>
            <span className="text-slate-400">
              Weights: Rule {PRIORITY_WEIGHTS_AND_ASSUMPTIONS.ruleWeight} • ML {PRIORITY_WEIGHTS_AND_ASSUMPTIONS.mlWeight} • Contested{' '}
              {PRIORITY_WEIGHTS_AND_ASSUMPTIONS.contestedFactor} • Half-life{' '}
              {PRIORITY_WEIGHTS_AND_ASSUMPTIONS.urgencyHalfLifeMinutes}m
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowFormula((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:text-white"
          >
            <ArrowUpDown className="h-3 w-3 text-amber-400" />
            Compare & Assumptions
            {showFormula ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
        </div>

        {showFormula && (
          <div className="mt-3 grid grid-cols-1 gap-4 border-t border-slate-800 pt-3 lg:grid-cols-2">
            <ul className="space-y-1 text-xs text-slate-300 list-disc pl-4">
              {PRIORITY_WEIGHTS_AND_ASSUMPTIONS.assumptions.map((a, idx) => (
                <li key={idx}>{a}</li>
              ))}
            </ul>
            <div className="h-40 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData} margin={{ top: 8, right: 20, left: -8, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                  <XAxis dataKey="caseId" tick={{ fill: '#94a3b8', fontSize: 10 }} padding={{ left: 8, right: 8 }} />
                  <YAxis tick={{ fill: '#94a3b8', fontSize: 10 }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0f172a',
                      borderColor: '#334155',
                      fontSize: '11px'
                    }}
                  />
                  <Bar dataKey="PriorityK" name="Priority (k)" fill="#22d3ee" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="RawRiskPct" name="Raw Risk (%)" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </div>

      {/* Honest ML Status & Synthetic Baseline Notice */}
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

      {/* ML Anomaly Alerts (from evaluateMlWithEvidence) */}
      {mlStatus?.available && mlStatus.mlAlerts?.length > 0 && (
        <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 px-4 py-3 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-cyan-200">
              ML Anomaly Alerts ({mlStatus.mlAlerts.length} accounts ≥{' '}
              {mlStatus.threshold?.toFixed(2)})
            </span>
            <span className="text-[11px] text-slate-400">
              Account-level IsolationForest scores separated from deterministic rules
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {mlStatus.mlAlerts.map((al) => (
              <div
                key={al.accountId}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-950 px-2.5 py-1 text-xs"
              >
                <MaskedAccountTag accountId={al.accountId} />
                <span className="font-mono font-semibold text-amber-300">
                  {al.score.toFixed(4)}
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
            ))}
          </div>
        </div>
      )}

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
              {queue.map((item) => {
                const isSelected = item.caseId === selectedCaseId;
                const isNewAlert = newAlertCaseIds.has(item.caseId);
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
                      <span className="font-bold text-white">#{item.priorityRank}</span>{' '}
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
                      <div className="flex items-center gap-1.5">
                        {item.caseId}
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
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-400">
                      {item.ruleRisk.toFixed(2)} /{' '}
                      {item.mlScore !== null && Number.isFinite(item.mlScore) ? (
                        item.mlScore.toFixed(2)
                      ) : (
                        <span title="ML score unavailable (not fabricated)" className="text-amber-300">
                          N/A
                        </span>
                      )}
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
                        {item.reasons.map((r) => (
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
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

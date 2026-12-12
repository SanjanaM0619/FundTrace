import React, { useMemo } from 'react';
import { Download, Printer } from 'lucide-react';
import { formatReportAsMarkdown, generateInvestigationReport } from '../report.js';
import { getAttributionEnvelope, getMinimumFreezeSet } from '../integration/attributionAdapter.js';
import { formatAccountDisplayLabel, formatCurrency, maskAccountId } from '../utils/typology.js';
import { TypologyBadge } from './TypologyBadge.jsx';

export default function ReportView({
  finding,
  accounts,
  transactions,
  notices,
  priorityItem,
  simulatedTime,
  onRecordAudit
}) {
  const report = useMemo(() => {
    if (!finding) return null;
    const account = accounts.find((a) => (a.accountId ?? a.id) === finding.accountId) || null;
    const envelope = getAttributionEnvelope(finding.caseId, accounts, transactions, finding, {
      ledger: finding.ledger,
      trailIds: finding.globalTrailIds ?? finding.evidenceTxIds,
      simulatedTime
    });
    const minFreezeSet = getMinimumFreezeSet(finding.caseId, accounts, transactions, finding, {
      trailIds: finding.trailIds ?? finding.evidenceTxIds
    });
    return generateInvestigationReport({
      finding,
      account,
      transactions,
      envelope,
      minFreezeSet,
      notices,
      priorityItem,
      simulatedTime
    });
  }, [finding, accounts, transactions, notices, priorityItem, simulatedTime]);

  if (!report) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-8 text-center text-xs text-slate-400">
        Select a case to generate report.
      </div>
    );
  }

  function handleDownloadMarkdown() {
    const md = formatReportAsMarkdown(report);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${report.reportId}.md`;
    a.click();
    URL.revokeObjectURL(url);
    onRecordAudit?.({
      action: 'REPORT_GENERATED',
      targetId: report.caseDetails.caseId,
      details: { reportId: report.reportId, format: 'markdown' }
    });
  }

  function handlePrint() {
    onRecordAudit?.({
      action: 'REPORT_GENERATED',
      targetId: report.caseDetails.caseId,
      details: { reportId: report.reportId, format: 'print' }
    });
    window.print();
  }

  return (
    <div className="space-y-4">
      <div className="no-print flex items-center justify-between rounded-2xl border border-slate-800/90 bg-slate-900/60 px-4 py-3">
        <span className="font-mono text-xs font-bold text-cyan-300">{report.reportId}</span>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={handleDownloadMarkdown}
            className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
          >
            <Download className="h-3.5 w-3.5" /> Markdown
          </button>
          <button
            type="button"
            onClick={handlePrint}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
          >
            <Printer className="h-3.5 w-3.5" /> Print
          </button>
        </div>
      </div>

      <div className="print-surface rounded-2xl border border-slate-800/90 bg-slate-900/70 p-5 space-y-4 text-xs">
        <div className="flex flex-wrap justify-between gap-2 border-b border-slate-800 pb-3">
          <div>
            <span className="text-[10px] font-bold uppercase text-amber-400">{report.disclaimer}</span>
            <h2 className="text-base font-bold text-white">{report.caseDetails.caseId}</h2>
          </div>
          <div className="font-mono text-slate-400 text-right">
            <div>{report.generatedAt}</div>
            <div>{report.caseDetails.status} • {report.caseDetails.priorityLevel || 'N/A'}</div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl bg-slate-950/70 p-3 border border-slate-800">
            <div className="text-slate-400">Account</div>
            <div className="font-mono font-bold text-white">{report.accountDetails.maskedAccountId}</div>
          </div>
          <div className="rounded-xl bg-slate-950/70 p-3 border border-slate-800">
            <div className="text-slate-400">Bank / KYC</div>
            <div className="text-white">{report.accountDetails.bankName} ({report.accountDetails.kycTier})</div>
          </div>
          <div className="rounded-xl bg-slate-950/70 p-3 border border-slate-800">
            <div className="text-slate-400">Rule / ML</div>
            <div className="font-mono text-white">
              {report.modelOutputs.ruleEngineScore} /{' '}
              {report.modelOutputs.mlAnomalyScore !== null && report.modelOutputs.mlAnomalyScore !== undefined
                ? report.modelOutputs.mlAnomalyScore
                : 'Unavailable'}
            </div>
          </div>
          <div className="rounded-xl bg-slate-950/70 p-3 border border-slate-800">
            <div className="text-slate-400">Provable / Contested</div>
            <div className="font-mono text-white">
              {formatCurrency(report.attributionResults?.bands?.provable ?? 0)} /{' '}
              {formatCurrency(report.attributionResults?.bands?.contested ?? 0)}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-800">
          <table className="w-full text-left">
            <thead className="bg-slate-950 text-slate-400">
              <tr>
                <th className="px-3 py-2">Tx ID</th>
                <th className="px-3 py-2">Route</th>
                <th className="px-3 py-2">Channel</th>
                <th className="px-3 py-2 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {report.observedFacts.transactionEvidence.map((tx) => (
                <tr key={tx.txId}>
                  <td className="px-3 py-1.5 font-mono text-cyan-300">{tx.txId}</td>
                  <td className="px-3 py-1.5 font-mono">
                    {formatAccountDisplayLabel(tx.from)} → {formatAccountDisplayLabel(tx.to)}
                  </td>
                  <td className="px-3 py-1.5">{tx.channel}</td>
                  <td className="px-3 py-1.5 text-right font-mono font-semibold text-white">
                    {formatCurrency(tx.amount)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {report.detectionExplanations.map((exp, i) => (
            <TypologyBadge key={i} ruleName={exp.ruleId || exp.typologyLabel} compact />
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-1">
            <div className="font-semibold text-amber-300">Assumptions</div>
            <ul className="list-disc pl-4 text-slate-300 space-y-0.5">
              {report.assumptions.map((a, idx) => <li key={idx}>{a}</li>)}
            </ul>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-1">
            <div className="font-semibold text-rose-300">Uncertainty</div>
            {report.uncertainty.length > 0 ? (
              <ul className="list-disc pl-4 text-slate-300 space-y-0.5">
                {report.uncertainty.map((u, idx) => <li key={idx}>{u}</li>)}
              </ul>
            ) : (
              <p className="text-slate-500">None flagged.</p>
            )}
          </div>
          <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/10 p-3 space-y-1">
            <div className="font-semibold text-cyan-200">Suggested Actions</div>
            <ul className="list-disc pl-4 text-slate-100 space-y-0.5">
              {report.suggestedActions.map((s, idx) => <li key={idx}>{s}</li>)}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}

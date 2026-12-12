import React, { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  Inbox,
  ListOrdered,
  Network,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles
} from 'lucide-react';
import sharedData from '../data/data.json' with { type: 'json' };
import PriorityQueue from './PriorityQueue.jsx';
import {
  ALL_INVESTIGATION_CATEGORIES,
  INVESTIGATION_CATEGORIES
} from '../utils/investigationCategories.js';
import TransactionLedgerView, { sortTransactionsNewestFirst } from './TransactionLedgerView.jsx';
import EvidenceView from './EvidenceView.jsx';
import ReportView from './ReportView.jsx';
import BankInbox from './BankInbox.jsx';
import LienPacket from './LienPacket.jsx';
import CsvUpload from './CsvUpload.jsx';
import ThresholdControls from './ThresholdControls.jsx';
import AuditLog from './AuditLog.jsx';
import FraudGymPanel from './FraudGymPanel.jsx';
import PayDemoFeedPanel from './PayDemoFeedPanel.jsx';
import { MaskedAccountTag } from './TypologyBadge.jsx';
import { formatCurrency } from '../utils/typology.js';
import {
  buildPayDemoLiveGraphFinding,
  filterTransactionsBySource
} from '../integration/paydemoAdapter.js';

const BASELINE_LEDGER_TX_IDS = new Set(
  (sharedData.transactions || []).map((tx) => tx.txId ?? tx.id).filter(Boolean)
);

const NAV_ITEMS = [
  { id: 'queue', label: 'Priority Queue', icon: ListOrdered },
  { id: 'transactions', label: 'Transactions', icon: ArrowLeftRight },
  { id: 'evidence', label: 'Evidence', icon: Network },
  { id: 'report', label: 'Report', icon: FileText },
  { id: 'inbox', label: 'Bank Inbox', icon: Inbox },
  { id: 'packet', label: 'Lien Packet', icon: FileSpreadsheet },
  { id: 'gym', label: 'Fraud Gym', icon: FlaskConical },
  { id: 'controls', label: 'CSV & Rules', icon: SlidersHorizontal },
  { id: 'audit', label: 'Audit Log', icon: ShieldCheck }
];

export default function InvestigatorDashboard({
  accounts,
  transactions,
  simulatedTime,
  priorityQueue,
  findings,
  detectionSource,
  mlStatus,
  notices,
  auditLog,
  thresholdConfig,
  newAlertCaseIds,
  newNoticeAlert,
  paydemoState = null,
  activeTab: controlledTab,
  onChangeTab,
  sourceFilter: controlledSourceFilter,
  onChangeSourceFilter,
  onPayDemoConnect,
  onPayDemoDisconnect,
  onDismissNoticeAlert,
  onUpdateCaseStatus,
  onRespondToNotice,
  onSimulateFollowUpNotice,
  onImportCsvRows,
  onUpdateThresholdConfig,
  onRecordAudit
}) {
  const [internalTab, setInternalTab] = useState('queue');
  const activeTab = controlledTab ?? internalTab;
  const setActiveTab = onChangeTab ?? setInternalTab;
  const [selectedCategory, setSelectedCategory] = useState(ALL_INVESTIGATION_CATEGORIES);
  const [internalSourceFilter, setInternalSourceFilter] = useState('all');
  const sourceFilter = controlledSourceFilter ?? internalSourceFilter;
  const setSourceFilter = onChangeSourceFilter ?? setInternalSourceFilter;
  const [selectedCaseId, setSelectedCaseId] = useState(priorityQueue[0]?.caseId || findings[0]?.caseId || null);
  const [selectedNoticeId, setSelectedNoticeId] = useState(notices[0]?.noticeId || null);

  const sourceFilteredPriorityQueue = useMemo(() => {
    if (sourceFilter === 'paydemo') {
      return priorityQueue.filter((item) => item.finding?.externalSource === 'PAYDEMO');
    }
    if (sourceFilter === 'baseline') {
      return priorityQueue.filter((item) => item.finding?.externalSource !== 'PAYDEMO');
    }
    return priorityQueue;
  }, [priorityQueue, sourceFilter]);

  const sourceFilteredFindings = useMemo(() => {
    if (sourceFilter === 'paydemo') {
      return findings.filter((f) => f?.externalSource === 'PAYDEMO');
    }
    if (sourceFilter === 'baseline') {
      return findings.filter((f) => f?.externalSource !== 'PAYDEMO');
    }
    return findings;
  }, [findings, sourceFilter]);

  const sourceFilteredMlStatus = useMemo(() => {
    if (!mlStatus) return mlStatus;
    const rawAlerts = Array.isArray(mlStatus.mlAlerts) ? mlStatus.mlAlerts : [];
    const filteredAlerts =
      sourceFilter === 'paydemo'
        ? rawAlerts.filter((a) => a?.externalSource === 'PAYDEMO')
        : sourceFilter === 'baseline'
          ? rawAlerts.filter((a) => a?.externalSource !== 'PAYDEMO')
          : rawAlerts;
    return {
      ...mlStatus,
      mlAlerts: filteredAlerts
    };
  }, [mlStatus, sourceFilter]);

  const livePayDemoEvidenceFinding = useMemo(() => {
    const pdAccounts = accounts.filter(
      (a) => a?.externalSource === 'PAYDEMO' || a?.source === 'paydemo' || String(a?.accountId ?? a?.id ?? '').startsWith('PD-')
    );
    const pdTransactions = transactions.filter(
      (t) => t?.externalSource === 'PAYDEMO' || t?.source === 'paydemo' || String(t?.txId ?? t?.id ?? '').startsWith('PD-')
    );
    return buildPayDemoLiveGraphFinding(pdAccounts, pdTransactions);
  }, [accounts, transactions]);

  const evidenceAvailableFindings = useMemo(() => {
    if (sourceFilter === 'baseline') {
      return sourceFilteredFindings;
    }
    if (!livePayDemoEvidenceFinding) {
      return sourceFilteredFindings;
    }
    const alreadyHas = sourceFilteredFindings.some((f) => f.caseId === livePayDemoEvidenceFinding.caseId);
    return alreadyHas ? sourceFilteredFindings : [...sourceFilteredFindings, livePayDemoEvidenceFinding];
  }, [sourceFilter, sourceFilteredFindings, livePayDemoEvidenceFinding]);

  const selectedPriorityItem =
    sourceFilteredPriorityQueue.find((p) => p.caseId === selectedCaseId) ||
    sourceFilteredPriorityQueue[0] ||
    null;
  const selectedFinding =
    sourceFilteredFindings.find((f) => f.caseId === selectedCaseId) ||
    selectedPriorityItem?.finding ||
    sourceFilteredFindings[0] ||
    null;
  const selectedEvidenceFinding =
    evidenceAvailableFindings.find((f) => f.caseId === selectedCaseId) ||
    selectedPriorityItem?.finding ||
    evidenceAvailableFindings[0] ||
    null;

  const totalTransactionVolume = transactions.reduce((sum, tx) => sum + Number(tx.amount || 0), 0);
  const suspiciousAccountsCount = new Set([
    ...findings.flatMap((f) => f.relatedAccountIds || [f.accountId]).filter(Boolean),
    ...(mlStatus?.mlAlerts || []).map((a) => a.accountId).filter(Boolean)
  ]).size;
  const totalAtRisk = priorityQueue.reduce((sum, item) => sum + item.amountAtRisk, 0);
  const highCriticalCount = priorityQueue.filter(
    (item) => item.priorityLevel === 'CRITICAL' || item.priorityLevel === 'HIGH'
  ).length;
  const pendingNoticesCount = notices.filter((n) => n.status === 'SENT').length;
  const sourceFilteredTransactions = useMemo(
    () => filterTransactionsBySource(transactions, sourceFilter, BASELINE_LEDGER_TX_IDS),
    [transactions, sourceFilter]
  );
  const recentSortedTransactions = useMemo(
    () => sortTransactionsNewestFirst(sourceFilteredTransactions),
    [sourceFilteredTransactions]
  );
  const liveTransactions = useMemo(
    () => recentSortedTransactions.filter((tx) => !BASELINE_LEDGER_TX_IDS.has(tx.txId ?? tx.id)),
    [recentSortedTransactions]
  );
  const recentFeedPreview = useMemo(
    () => (liveTransactions.length > 0 ? liveTransactions.slice(0, 5) : recentSortedTransactions.slice(0, 5)),
    [liveTransactions, recentSortedTransactions]
  );

  function openCaseTab(caseId, tabId) {
    setSelectedCaseId(caseId);
    setActiveTab(tabId);
    onRecordAudit?.({
      action: tabId === 'report' ? 'CASE_REPORT_VIEWED' : 'CASE_OPENED',
      targetId: caseId,
      details: { tab: tabId }
    });
  }

  function handleOpenLienPacket(notice) {
    setSelectedNoticeId(notice.noticeId);
    setActiveTab('packet');
    onRecordAudit?.({
      action: 'LIEN_PACKET_OPENED',
      targetId: notice.noticeId,
      details: { caseId: notice.caseId }
    });
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      {/* Left Navigation Rail */}
      <aside className="no-print lg:col-span-3 space-y-3">
        <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-2 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            const badge =
              item.id === 'queue'
                ? sourceFilteredPriorityQueue.length
                : item.id === 'transactions'
                  ? sourceFilteredTransactions.length
                  : item.id === 'inbox'
                    ? notices.length
                    : item.id === 'audit'
                      ? auditLog.length
                      : null;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center justify-between rounded-xl px-3 py-2 text-xs font-medium transition ${
                  isActive
                    ? 'bg-cyan-500/15 text-cyan-200 border border-cyan-500/40'
                    : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-100 border border-transparent'
                }`}
              >
                <span className="flex items-center gap-2">
                  <Icon className="h-4 w-4" />
                  {item.label}
                </span>
                {badge !== null && (
                  <span className="rounded-full bg-slate-950 border border-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Investigation Category Selector */}
        <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-3 space-y-1.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Active Case Category
          </div>
          <select
            aria-label="Active Investigator Case Selector"
            value={selectedCategory}
            onChange={(e) => {
              setSelectedCategory(e.target.value);
              if (activeTab !== 'queue') {
                setActiveTab('queue');
              }
            }}
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-2 font-mono text-xs text-cyan-300"
          >
            <option value={ALL_INVESTIGATION_CATEGORIES}>All Categories</option>
            {INVESTIGATION_CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </select>
        </div>
      </aside>

      {/* Main Content */}
      <div className="lg:col-span-9 space-y-4">
        {/* Live KPI Strip */}
        <div className="no-print grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
          <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Tx Volume</div>
            <div className="mt-0.5 text-base font-bold tabular-nums text-white">
              {formatCurrency(totalTransactionVolume)}
            </div>
            <div className="text-[10px] text-slate-500">{transactions.length} transactions</div>
          </div>
          <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Suspicious</div>
            <div className="mt-0.5 text-lg font-bold tabular-nums text-amber-300">
              {suspiciousAccountsCount}
            </div>
            <div className="text-[10px] text-slate-500">
              {mlStatus?.mlAlerts?.length || 0} ML alerts
            </div>
          </div>
          <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Active Cases</div>
            <div className="mt-0.5 text-lg font-bold tabular-nums text-white">{priorityQueue.length}</div>
          </div>
          <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">High / Critical</div>
            <div className="mt-0.5 text-lg font-bold tabular-nums text-rose-400">{highCriticalCount}</div>
          </div>
          <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Total At Risk</div>
            <div className="mt-0.5 text-base font-bold tabular-nums text-amber-300">{formatCurrency(totalAtRisk)}</div>
          </div>
          <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Pending Notices</div>
            <div className="mt-0.5 text-lg font-bold tabular-nums text-cyan-300">{pendingNoticesCount}</div>
          </div>
        </div>

        <PayDemoFeedPanel
          paydemoState={paydemoState}
          sourceFilter={sourceFilter}
          onChangeSourceFilter={setSourceFilter}
          onConnect={onPayDemoConnect}
          onDisconnect={onPayDemoDisconnect}
        />

        {activeTab === 'queue' && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ArrowLeftRight className="h-4 w-4 text-cyan-400" />
                  <h2 className="text-xs font-semibold text-white">
                    {liveTransactions.length > 0
                      ? `Recent Live Customer & Ledger Transfers (${liveTransactions.length} new)`
                      : 'Recent Shared Ledger Transactions'}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('transactions')}
                  className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/25"
                >
                  View All Transactions ({transactions.length})
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 text-slate-400">
                    <tr>
                      <th className="py-1.5 pr-3">Tx ID</th>
                      <th className="py-1.5 pr-3">Sender → Receiver</th>
                      <th className="py-1.5 pr-3 text-right">Amount</th>
                      <th className="py-1.5 pr-3">Channel</th>
                      <th className="py-1.5 pr-3">Status</th>
                      <th className="py-1.5">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {recentFeedPreview.map((tx) => {
                      const txId = tx.txId ?? tx.id;
                      const isPayDemo = tx.externalSource === 'PAYDEMO' || tx.source === 'paydemo';
                      const isLive = !BASELINE_LEDGER_TX_IDS.has(txId);
                      return (
                        <tr key={txId} className={isLive ? 'bg-cyan-500/5' : ''}>
                          <td className="py-2 pr-3 font-mono font-semibold text-cyan-300 whitespace-nowrap">
                            <span className="inline-flex items-center gap-1.5">
                              {txId}
                              {isPayDemo ? (
                                <span className="inline-flex items-center gap-0.5 rounded-full border border-violet-400/50 bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-bold text-violet-200">
                                  PAYDEMO SIMULATED
                                </span>
                              ) : (
                                isLive && (
                                  <span className="inline-flex items-center gap-0.5 rounded-full border border-emerald-400/50 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                                    <Sparkles className="h-2.5 w-2.5" /> LIVE
                                  </span>
                                )
                              )}
                            </span>
                          </td>
                          <td className="py-2 pr-3 whitespace-nowrap">
                            <span className="inline-flex items-center gap-1.5">
                              <MaskedAccountTag accountId={tx.from} displayLabel={tx.fromUpi || null} />
                              <ArrowRight className="h-3 w-3 text-slate-500" />
                              <MaskedAccountTag accountId={tx.to} displayLabel={tx.toUpi || null} />
                            </span>
                          </td>
                          <td className="py-2 pr-3 text-right font-mono font-semibold tabular-nums text-white whitespace-nowrap">
                            {formatCurrency(tx.amount)}
                          </td>
                          <td className="py-2 pr-3 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                            {tx.channel}
                          </td>
                          <td className="py-2 pr-3 whitespace-nowrap">
                            <span className="inline-flex items-center gap-1">
                              <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase text-emerald-300">
                                {tx.status ?? 'settled'}
                              </span>
                              {isPayDemo && tx.originalStatus && (
                                <span className="rounded border border-violet-500/40 bg-violet-500/10 px-1 py-0.5 font-mono text-[9px] font-semibold text-violet-200">
                                  {tx.originalStatus}
                                </span>
                              )}
                            </span>
                          </td>
                          <td className="py-2 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                            {String(tx.timestamp || '').replace('T', ' ').slice(0, 19)}Z
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <PriorityQueue
              queue={sourceFilteredPriorityQueue}
              transactions={sourceFilteredTransactions}
              sourceFilter={sourceFilter}
              selectedCategory={selectedCategory}
              onResetCategory={() => setSelectedCategory(ALL_INVESTIGATION_CATEGORIES)}
              selectedCaseId={selectedFinding?.caseId}
              newAlertCaseIds={newAlertCaseIds}
              mlStatus={sourceFilteredMlStatus}
              onSelectCase={(caseId) => {
                setSelectedCaseId(caseId);
                onRecordAudit?.({ action: 'CASE_OPENED', targetId: caseId });
              }}
              onOpenEvidence={(caseId) => openCaseTab(caseId, 'evidence')}
              onOpenReport={(caseId) => openCaseTab(caseId, 'report')}
              onUpdateCaseStatus={onUpdateCaseStatus}
            />
          </div>
        )}

        {activeTab === 'transactions' && (
          <TransactionLedgerView
            transactions={transactions}
            findings={findings}
            baselineTxIds={BASELINE_LEDGER_TX_IDS}
            sourceFilter={sourceFilter}
            onChangeSourceFilter={setSourceFilter}
            telemetryEvents={paydemoState?.telemetryEvents || []}
            onOpenCaseEvidence={(caseId) => openCaseTab(caseId, 'evidence')}
          />
        )}

        {activeTab === 'evidence' && (
          <EvidenceView
            finding={selectedEvidenceFinding}
            availableFindings={evidenceAvailableFindings}
            onSelectFinding={(caseId) => setSelectedCaseId(caseId)}
            sourceFilter={sourceFilter}
            accounts={accounts}
            transactions={sourceFilteredTransactions}
            onRecordAudit={onRecordAudit}
          />
        )}

        {activeTab === 'report' && (
          <ReportView
            finding={selectedFinding}
            accounts={accounts}
            transactions={transactions}
            notices={notices}
            priorityItem={selectedPriorityItem}
            simulatedTime={simulatedTime}
            onRecordAudit={onRecordAudit}
          />
        )}

        {activeTab === 'inbox' && (
          <BankInbox
            notices={notices}
            newNoticeAlert={newNoticeAlert}
            onDismissNoticeAlert={onDismissNoticeAlert}
            onRespondToNotice={onRespondToNotice}
            onSimulateFollowUpNotice={onSimulateFollowUpNotice}
            onOpenLienPacket={handleOpenLienPacket}
          />
        )}

        {activeTab === 'packet' && (
          <LienPacket
            notices={notices}
            selectedNoticeId={selectedNoticeId}
            onSelectNoticeId={setSelectedNoticeId}
            simulatedTime={simulatedTime}
          />
        )}

        {activeTab === 'gym' && (
          <FraudGymPanel
            accounts={accounts}
            transactions={transactions}
            onRecordAudit={onRecordAudit}
          />
        )}

        {activeTab === 'controls' && (
          <div className="space-y-4">
            <ThresholdControls
              config={thresholdConfig}
              onChangeConfig={onUpdateThresholdConfig}
              activeFindingsCount={findings.length}
              detectionSource={detectionSource}
            />
            <CsvUpload
              accounts={accounts}
              transactions={transactions}
              onImportValidRows={onImportCsvRows}
            />
          </div>
        )}

        {activeTab === 'audit' && <AuditLog auditLog={auditLog} />}
      </div>
    </div>
  );
}

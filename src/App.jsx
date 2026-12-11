import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BellRing, Landmark, Shield, X } from 'lucide-react';
import initialTransactions from '../sample_data/transactions.json';
import { bankStore } from './bankStore.js';
import { diffDetectionAlerts, runDetectionIntegration } from './integration/detectionAdapter.js';
import { buildPriorityQueue } from './integration/priorityAdapter.js';
import { fetchFollowUpNotices } from './integration/noticeAdapter.js';
import { getTypologyLabel } from './utils/typology.js';
import CustomerDashboard from './components/CustomerDashboard.jsx';
import InvestigatorDashboard from './components/InvestigatorDashboard.jsx';
import AccountDetailModal from './components/AccountDetailModal.jsx';
import { AccountInspectContext } from './components/TypologyBadge.jsx';

const BASELINE_TX_IDS = new Set(initialTransactions.map((t) => t.txId));

function getInitialViewMode() {
  if (typeof window === 'undefined') return 'customer';
  const param = new URLSearchParams(window.location.search).get('view');
  if (param === 'customer' || param === 'investigator') return param;
  return 'customer';
}

export default function App() {
  const [storeState, setStoreState] = useState(() => bankStore.getState());
  const [viewMode, setViewMode] = useState(getInitialViewMode);
  const [liveAlerts, setLiveAlerts] = useState([]);
  const [newNoticeAlert, setNewNoticeAlert] = useState(null);
  const [inspectedAccountId, setInspectedAccountId] = useState(null);

  const prevFindingsRef = useRef(null);
  const prevNoticesLenRef = useRef(storeState.notices.length);

  useEffect(() => {
    const unsubscribe = bankStore.subscribe((nextState) => {
      setStoreState(nextState);
    });
    return unsubscribe;
  }, []);

  const detectionOutput = useMemo(
    () =>
      runDetectionIntegration({
        accounts: storeState.accounts,
        transactions: storeState.transactions,
        config: storeState.thresholdConfig,
        baselineTxIds: BASELINE_TX_IDS,
        simulatedTime: storeState.simulatedTime
      }),
    [storeState.accounts, storeState.transactions, storeState.thresholdConfig, storeState.simulatedTime]
  );

  useEffect(() => {
    const currentFindings = detectionOutput.findings;
    if (prevFindingsRef.current !== null) {
      const diffs = diffDetectionAlerts(prevFindingsRef.current, currentFindings);
      if (diffs.length > 0) {
        setLiveAlerts(diffs);
      }
    }
    prevFindingsRef.current = currentFindings;
  }, [detectionOutput.findings]);

  useEffect(() => {
    if (storeState.notices.length > prevNoticesLenRef.current) {
      const latest = storeState.notices[storeState.notices.length - 1];
      setNewNoticeAlert(latest);
    }
    prevNoticesLenRef.current = storeState.notices.length;
  }, [storeState.notices]);

  const priorityQueue = useMemo(
    () =>
      buildPriorityQueue({
        findings: detectionOutput.findings,
        mlScores: detectionOutput.mlScores,
        accounts: storeState.accounts,
        transactions: storeState.transactions,
        simulatedTime: storeState.simulatedTime,
        caseStatusOverrides: storeState.caseStatuses
      }),
    [
      detectionOutput.findings,
      detectionOutput.mlScores,
      storeState.accounts,
      storeState.transactions,
      storeState.simulatedTime,
      storeState.caseStatuses
    ]
  );

  const newAlertCaseIds = useMemo(() => new Set(liveAlerts.map((a) => a.caseId)), [liveAlerts]);

  function handleSimulateFollowUpNotice(actingBank) {
    const external = fetchFollowUpNotices({
      notices: storeState.notices,
      actingBank,
      simulatedTime: storeState.simulatedTime
    });
    if (external.length > 0) {
      external.forEach((n) => bankStore.addIncomingNotice(n, 'NOTICE_ENGINE'));
      return;
    }
    const parent = storeState.notices[0];
    bankStore.addIncomingNotice(
      {
        caseId: parent?.caseId || 'CASE-2026-001',
        fromBank: parent?.toBank || 'Meridian Simulated Bank',
        toBank: actingBank === parent?.toBank ? 'Horizon National Demo' : actingBank,
        toAccount: 'ACC-1004',
        txIds: ['TX-0003'],
        timestamps: [storeState.simulatedTime],
        amountSent: 92000,
        provable: 55000,
        contested: 37000,
        reasons: ['PASS_THROUGH_RATIO', 'HOP_SPEED'],
        status: 'SENT',
        parentNoticeId: parent?.noticeId || 'NTC-1001'
      },
      'NOTICE_ADAPTER_MOCK'
    );
  }

  return (
    <AccountInspectContext.Provider value={setInspectedAccountId}>
      <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Top Bar */}
      <header className="no-print sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-2.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-cyan-500/15 border border-cyan-500/40 text-cyan-300">
              <Shield className="h-4 w-4" />
            </div>
            <span className="text-sm font-bold text-white tracking-tight">Fund Trail Investigator</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl border border-slate-800 bg-slate-900 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setViewMode('customer')}
                className={`inline-flex items-center gap-1 rounded-lg px-3 py-1 font-medium transition ${
                  viewMode === 'customer' ? 'bg-cyan-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Landmark className="h-3.5 w-3.5" /> Customer
              </button>
              <button
                type="button"
                onClick={() => setViewMode('investigator')}
                className={`inline-flex items-center gap-1 rounded-lg px-3 py-1 font-medium transition ${
                  viewMode === 'investigator' ? 'bg-cyan-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Shield className="h-3.5 w-3.5" /> Investigator
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-5 space-y-5">
        {liveAlerts.length > 0 && (
          <div className="no-print flex items-center justify-between gap-3 rounded-2xl border border-amber-400/50 bg-amber-500/15 px-4 py-3 text-xs text-amber-100">
            <div className="flex items-center gap-2.5">
              <BellRing className="h-4 w-4 text-amber-300 animate-pulse shrink-0" />
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {liveAlerts.map((alert) => (
                  <span key={alert.caseId}>
                    <strong className="font-mono text-white">{alert.caseId}</strong>:{' '}
                    {alert.firedRules.map(getTypologyLabel).join(', ')}
                  </span>
                ))}
              </div>
            </div>
            <button
              type="button"
              aria-label="Dismiss live alert notification"
              onClick={() => setLiveAlerts([])}
              className="rounded-lg p-1 text-amber-200 hover:bg-amber-500/20"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {viewMode === 'customer' && (
          <section className="no-print">
            <CustomerDashboard
              accounts={storeState.accounts}
              transactions={storeState.transactions}
              simulatedTime={storeState.simulatedTime}
              totalSystemMoney={storeState.totalSystemMoney}
              onSubmitTransfer={(payload) => bankStore.submitTransfer(payload)}
              onResetDemo={() => {
                setLiveAlerts([]);
                prevFindingsRef.current = null;
                bankStore.resetDemo();
              }}
              onAdvanceTime={(mins) => bankStore.advanceTime(mins)}
            />
          </section>
        )}

        {viewMode === 'investigator' && (
          <section>
            <InvestigatorDashboard
              accounts={storeState.accounts}
              transactions={storeState.transactions}
              simulatedTime={storeState.simulatedTime}
              priorityQueue={priorityQueue}
              findings={detectionOutput.findings}
              detectionSource={detectionOutput.source}
              mlStatus={detectionOutput.mlStatus}
              notices={storeState.notices}
              auditLog={storeState.auditLog}
              thresholdConfig={storeState.thresholdConfig}
              newAlertCaseIds={newAlertCaseIds}
              newNoticeAlert={newNoticeAlert}
              onDismissNoticeAlert={() => setNewNoticeAlert(null)}
              onUpdateCaseStatus={(caseId, status) => bankStore.updateCaseStatus(caseId, status)}
              onRespondToNotice={(payload) => bankStore.respondToNotice(payload)}
              onSimulateFollowUpNotice={handleSimulateFollowUpNotice}
              onImportCsvRows={(rows) => bankStore.addCsvTransactions(rows)}
              onUpdateThresholdConfig={(patch) => bankStore.updateThresholdConfig(patch)}
              onRecordAudit={(payload) => bankStore.recordAuditEvent(payload)}
            />
          </section>
        )}
      </main>

      <AccountDetailModal
        accountId={inspectedAccountId}
        accounts={storeState.accounts}
        transactions={storeState.transactions}
        findings={detectionOutput.findings}
        notices={storeState.notices}
        auditLog={storeState.auditLog}
        onClose={() => setInspectedAccountId(null)}
        onSelectAccount={(id) => setInspectedAccountId(id)}
      />
    </div>
    </AccountInspectContext.Provider>
  );
}

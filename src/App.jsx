import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BellRing, Landmark, LogOut, Shield, X } from 'lucide-react';
import initialTransactions from '../sample_data/transactions.json' with { type: 'json' };
import { bankStore } from './bankStore.js';
import { diffDetectionAlerts } from './integration/detectionAdapter.js';
import {
  mergeDatasetWithPayDemo,
  paydemoConnector,
  runSourceAwareDetection
} from './integration/paydemoAdapter.js';
import { buildPriorityQueue } from './integration/priorityAdapter.js';
import { fetchFollowUpNotices } from './integration/noticeAdapter.js';
import { getTypologyLabel, maskAccountId } from './utils/typology.js';
import RoleSelectionScreen from './components/RoleSelectionScreen.jsx';
import CustomerDashboard from './components/CustomerDashboard.jsx';
import InvestigatorDashboard from './components/InvestigatorDashboard.jsx';
import AccountDetailModal from './components/AccountDetailModal.jsx';
import InvestigationWorkspace from './components/InvestigationWorkspace.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import { AccountInspectContext } from './components/TypologyBadge.jsx';

const BASELINE_TX_IDS = new Set(initialTransactions.map((t) => t.txId));

function getDefaultCustomerAccountId(accounts = []) {
  const first = accounts[0];
  return first ? (first.accountId ?? first.id ?? 'A01') : 'A01';
}

function getInitialPortalSession(accounts = []) {
  const defaultAccount = getDefaultCustomerAccountId(accounts);
  if (typeof window === 'undefined') {
    return { screen: 'role', customerAccountId: defaultAccount };
  }
  const params = new URLSearchParams(window.location.search);
  const view = params.get('view');
  const accountParam = params.get('account');

  if (view === 'investigator') {
    return { screen: 'investigator', customerAccountId: defaultAccount };
  }
  if (view === 'customer') {
    if (accountParam) {
      const upper = accountParam.trim().toUpperCase();
      const match = accounts.find((a) => String(a.accountId ?? a.id ?? '').toUpperCase() === upper);
      if (match) {
        return { screen: 'customer', customerAccountId: match.accountId ?? match.id };
      }
    }
    return { screen: 'customer', customerAccountId: defaultAccount };
  }
  return { screen: 'role', customerAccountId: defaultAccount };
}

function syncPortalUrl(screen, customerAccountId) {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  try {
    const base = window.location.pathname || '/';
    if (screen === 'investigator') {
      window.history.replaceState({}, '', `${base}?view=investigator`);
    } else if (screen === 'customer') {
      const qs = customerAccountId ? `?view=customer&account=${encodeURIComponent(customerAccountId)}` : '?view=customer';
      window.history.replaceState({}, '', `${base}${qs}`);
    } else {
      window.history.replaceState({}, '', base);
    }
  } catch {
    // Ignore history restriction in non-standard environments
  }
}

export default function App() {
  const [storeState, setStoreState] = useState(() => bankStore.getState());
  const [paydemoState, setPaydemoState] = useState(() => paydemoConnector.getState());
  const [sourceFilter, setSourceFilter] = useState('all'); // 'all' | 'baseline' | 'paydemo'
  const [session, setSession] = useState(() => getInitialPortalSession(storeState.accounts));
  const [liveAlerts, setLiveAlerts] = useState([]);
  const [newNoticeAlert, setNewNoticeAlert] = useState(null);
  const [inspectedAccountId, setInspectedAccountId] = useState(null);
  const [investigatorTab, setInvestigatorTab] = useState('queue');
  const [workspaceAccountId, setWorkspaceAccountId] = useState(null);

  const prevFindingsRef = useRef(null);
  const prevNoticesLenRef = useRef(storeState.notices.length);

  useEffect(() => {
    const unsubscribe = bankStore.subscribe((nextState) => {
      setStoreState(nextState);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    const unsubscribePayDemo = paydemoConnector.subscribe((nextPayDemoState) => {
      setPaydemoState(nextPayDemoState);
    });
    return () => {
      unsubscribePayDemo();
      if (paydemoConnector.getState().enabled) {
        paydemoConnector.disconnect();
      }
    };
  }, []);

  const mergedDataset = useMemo(
    () =>
      mergeDatasetWithPayDemo({
        baselineAccounts: storeState.accounts,
        baselineTransactions: storeState.transactions,
        paydemoAccounts: paydemoState.accounts,
        paydemoTransactions: paydemoState.settledTransactions
      }),
    [storeState.accounts, storeState.transactions, paydemoState.accounts, paydemoState.settledTransactions]
  );

  const detectionOutput = useMemo(
    () =>
      runSourceAwareDetection({
        baselineAccounts: storeState.accounts,
        baselineTransactions: storeState.transactions,
        paydemoAccounts: paydemoState.accounts,
        paydemoTransactions: paydemoState.settledTransactions,
        config: storeState.thresholdConfig
      }),
    [
      storeState.accounts,
      storeState.transactions,
      paydemoState.accounts,
      paydemoState.settledTransactions,
      storeState.thresholdConfig
    ]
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
        accounts: mergedDataset.accounts,
        transactions: mergedDataset.transactions,
        simulatedTime: storeState.simulatedTime,
        caseStatusOverrides: storeState.caseStatuses
      }),
    [
      detectionOutput.findings,
      detectionOutput.mlScores,
      mergedDataset.accounts,
      mergedDataset.transactions,
      storeState.simulatedTime,
      storeState.caseStatuses
    ]
  );

  const newAlertCaseIds = useMemo(() => new Set(liveAlerts.map((a) => a.caseId)), [liveAlerts]);

  function handleSimulateFollowUpNotice(actingBank) {
    const trailIds =
      detectionOutput.mlStatus?.ruleTrailIds?.length > 0
        ? detectionOutput.mlStatus.ruleTrailIds
        : detectionOutput.findings.flatMap((f) => f.evidenceTxIds || []);

    const holds = detectionOutput.findings.flatMap((f) => f.holds || []);

    const external = fetchFollowUpNotices({
      accounts: storeState.accounts,
      transactions: storeState.transactions,
      trailIds,
      holds,
      frozen: storeState.frozenAccounts,
      nowMs: storeState.simulatedTime,
      notices: storeState.notices,
      actingBank,
      simulatedTime: storeState.simulatedTime
    });
    if (external.length > 0) {
      bankStore.addIncomingNotice(external[0], 'NOTICE_ENGINE');
    }
  }

  function openRoleSelection() {
    setInspectedAccountId(null);
    setWorkspaceAccountId(null);
    const defaultId = getDefaultCustomerAccountId(storeState.accounts);
    syncPortalUrl('role', defaultId);
    setSession((prev) => ({ screen: 'role', customerAccountId: prev.customerAccountId || defaultId }));
  }

  function openCustomerPortal(accountIdOverride = null) {
    setInspectedAccountId(null);
    setWorkspaceAccountId(null);
    const targetAccountId =
      accountIdOverride || session.customerAccountId || getDefaultCustomerAccountId(storeState.accounts);
    syncPortalUrl('customer', targetAccountId);
    setSession({ screen: 'customer', customerAccountId: targetAccountId });
  }

  function openInvestigatorPortal() {
    setInspectedAccountId(null);
    setWorkspaceAccountId(null);
    syncPortalUrl('investigator', null);
    setSession((prev) => ({ ...prev, screen: 'investigator' }));
  }

  if (session.screen === 'role') {
    return (
      <ErrorBoundary onReset={openRoleSelection}>
        <RoleSelectionScreen
          onSelectCustomer={() => openCustomerPortal()}
          onSelectInvestigator={openInvestigatorPortal}
        />
      </ErrorBoundary>
    );
  }

  if (session.screen === 'customer') {
    const activeCustomerAccountId =
      session.customerAccountId || getDefaultCustomerAccountId(storeState.accounts);

    return (
      <ErrorBoundary onReset={openRoleSelection}>
        <div className="min-h-screen bg-slate-50 text-slate-900">
        <header className="no-print sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-teal-600 text-white shadow-sm">
                <Landmark className="h-4 w-4" />
              </div>
              <div>
                <div className="text-sm font-bold text-slate-900 tracking-tight">FundTrace Banking</div>
                <div className="text-[11px] text-slate-500 font-mono">
                  Account {maskAccountId(activeCustomerAccountId)}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800">
                SIMULATED – NO REAL MONEY
              </span>
              <button
                type="button"
                onClick={openInvestigatorPortal}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Shield className="h-3.5 w-3.5 text-indigo-600" />
                Investigator Portal
              </button>
              <button
                type="button"
                onClick={openRoleSelection}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-100 px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-200"
              >
                <LogOut className="h-3.5 w-3.5" />
                Exit Portal
              </button>
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
          <CustomerDashboard
            authenticatedAccountId={activeCustomerAccountId}
            accounts={storeState.accounts}
            transactions={storeState.transactions}
            simulatedTime={storeState.simulatedTime}
            totalSystemMoney={storeState.totalSystemMoney}
            onSelectAccount={(nextId) => openCustomerPortal(nextId)}
            onSubmitTransfer={(payload) => bankStore.submitTransfer(payload)}
            onResetDemo={() => {
              setLiveAlerts([]);
              prevFindingsRef.current = null;
              bankStore.resetDemo();
            }}
            onAdvanceTime={(mins) => bankStore.advanceTime(mins)}
            onSignOut={openRoleSelection}
          />
        </main>
      </div>
      </ErrorBoundary>
    );
  }

  if (session.screen === 'investigator' && workspaceAccountId) {
    return (
      <ErrorBoundary onReset={openRoleSelection}>
        <AccountInspectContext.Provider value={setInspectedAccountId}>
          <InvestigationWorkspace
            accountId={workspaceAccountId}
            accounts={mergedDataset.accounts}
            transactions={mergedDataset.transactions}
            findings={detectionOutput.findings}
            paydemoState={paydemoState}
            onSelectAccount={(nextId) => setWorkspaceAccountId(nextId)}
            onBackToEvidence={() => {
              setWorkspaceAccountId(null);
              setInvestigatorTab('evidence');
            }}
            onOpenCustomerPortal={() => openCustomerPortal()}
            onExitPortal={openRoleSelection}
            onRecordAudit={(payload) => bankStore.recordAuditEvent(payload)}
          />
        </AccountInspectContext.Provider>
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary onReset={openRoleSelection}>
      <AccountInspectContext.Provider value={setInspectedAccountId}>
      <div className="min-h-screen bg-slate-950 text-slate-100">
        {/* Top Bar */}
        <header className="no-print sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-2.5">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-cyan-500/15 border border-cyan-500/40 text-cyan-300">
                <Shield className="h-4 w-4" />
              </div>
              <div>
                <span className="text-sm font-bold text-white tracking-tight">FundTrace Investigator</span>
                <span className="ml-2 hidden sm:inline rounded-md border border-slate-800 bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-slate-400">
                  BANK &amp; COMPLIANCE PORTAL (DEMO)
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[10px] font-semibold text-amber-300">
                SIMULATED – NO REAL MONEY
              </span>
              <button
                type="button"
                onClick={() => openCustomerPortal()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-3 py-1 font-medium text-slate-300 hover:border-slate-700 hover:text-white"
              >
                <Landmark className="h-3.5 w-3.5 text-cyan-400" /> Customer Portal
              </button>
              <button
                type="button"
                onClick={openRoleSelection}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-3 py-1 font-medium text-slate-300 hover:border-slate-700 hover:text-white"
              >
                <LogOut className="h-3.5 w-3.5" /> Exit Portal
              </button>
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

          <section>
            <InvestigatorDashboard
              accounts={mergedDataset.accounts}
              transactions={mergedDataset.transactions}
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
              paydemoState={paydemoState}
              activeTab={investigatorTab}
              onChangeTab={setInvestigatorTab}
              sourceFilter={sourceFilter}
              onChangeSourceFilter={setSourceFilter}
              onPayDemoConnect={(url) => paydemoConnector.connect(url)}
              onPayDemoDisconnect={() => paydemoConnector.disconnect()}
              onDismissNoticeAlert={() => setNewNoticeAlert(null)}
              onUpdateCaseStatus={(caseId, status) => bankStore.updateCaseStatus(caseId, status)}
              onRespondToNotice={(payload) => bankStore.respondToNotice(payload)}
              onSimulateFollowUpNotice={handleSimulateFollowUpNotice}
              onImportCsvRows={(rows) => bankStore.addCsvTransactions(rows)}
              onUpdateThresholdConfig={(patch) => bankStore.updateThresholdConfig(patch)}
              onRecordAudit={(payload) => bankStore.recordAuditEvent(payload)}
            />
          </section>
        </main>

        <AccountDetailModal
          accountId={inspectedAccountId}
          accounts={mergedDataset.accounts}
          transactions={mergedDataset.transactions}
          findings={detectionOutput.findings}
          notices={storeState.notices}
          auditLog={storeState.auditLog}
          onClose={() => setInspectedAccountId(null)}
          onSelectAccount={(id) => setInspectedAccountId(id)}
          onRecordAudit={(payload) => bankStore.recordAuditEvent(payload)}
          onOpenInvestigationWorkspace={
            investigatorTab === 'evidence'
              ? (id) => {
                  setInspectedAccountId(null);
                  setWorkspaceAccountId(id);
                }
              : undefined
          }
          onLaunchWorkspace={(id) => {
            setInspectedAccountId(null);
            setWorkspaceAccountId(id);
          }}
        />
      </div>
    </AccountInspectContext.Provider>
    </ErrorBoundary>
  );
}

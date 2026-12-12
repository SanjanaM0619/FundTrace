import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  EyeOff,
  History,
  Landmark,
  RotateCcw,
  Send,
  ShieldAlert,
  UserCheck,
  Wallet
} from 'lucide-react';
import { SUPPORTED_CHANNELS } from '../bankStore.js';
import { formatCurrency, maskAccountId } from '../utils/typology.js';

const QUICK_AMOUNTS = [1000, 10000, 45000, 100000];

const STATUS_BADGE = {
  active: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  dormant: 'bg-amber-50 text-amber-800 border-amber-200',
  SIMULATED_HOLD: 'bg-rose-50 text-rose-700 border-rose-200',
  frozen: 'bg-rose-100 text-rose-800 border-rose-300'
};

export default function CustomerDashboard({
  authenticatedAccountId,
  accounts = [],
  transactions = [],
  simulatedTime,
  onSelectAccount,
  onSubmitTransfer,
  onResetDemo,
  onAdvanceTime,
  onSignOut
}) {
  const [activeView, setActiveView] = useState('home'); // 'home' | 'send' | 'receive' | 'history' | 'details'
  const [historyFilter, setHistoryFilter] = useState('all'); // 'all' | 'sent' | 'received'
  const [showFullAccountNo, setShowFullAccountNo] = useState(false);

  // Send Money / Bank Transfer form & 2-step confirmation state
  const [recipientInput, setRecipientInput] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [channel, setChannel] = useState('UPI');
  const [remark, setRemark] = useState('');
  const [sendStep, setSendStep] = useState('form'); // 'form' | 'review' | 'success'
  const [sendError, setSendError] = useState(null);
  const [confirmedTx, setConfirmedTx] = useState(null);
  const [demoFeedback, setDemoFeedback] = useState(null);
  const [copiedId, setCopiedId] = useState(false);

  const selectedAccount = useMemo(() => {
    if (!authenticatedAccountId) return accounts[0] || null;
    const upper = String(authenticatedAccountId).toUpperCase();
    return accounts.find((a) => String(a.accountId ?? a.id).toUpperCase() === upper) || null;
  }, [accounts, authenticatedAccountId]);

  const accountId = selectedAccount?.accountId ?? selectedAccount?.id ?? '';

  const accountTransactions = useMemo(() => {
    if (!accountId) return [];
    return [...transactions]
      .filter((tx) => tx.from === accountId || tx.to === accountId)
      .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  }, [transactions, accountId]);

  const sentTransactions = useMemo(
    () => accountTransactions.filter((tx) => tx.from === accountId),
    [accountTransactions, accountId]
  );

  const receivedTransactions = useMemo(
    () => accountTransactions.filter((tx) => tx.to === accountId),
    [accountTransactions, accountId]
  );

  const filteredHistory =
    historyFilter === 'sent'
      ? sentTransactions
      : historyFilter === 'received'
        ? receivedTransactions
        : accountTransactions;

  function openSendFlow(defaultChannel = 'UPI') {
    setChannel(SUPPORTED_CHANNELS.includes(defaultChannel) ? defaultChannel : 'UPI');
    setSendStep('form');
    setSendError(null);
    setConfirmedTx(null);
    setActiveView('send');
  }

  function handleReviewSubmit(e) {
    e.preventDefault();
    const cleanedRecipient = recipientInput.trim().toUpperCase();
    const numAmount = Number(amountInput);

    if (!cleanedRecipient) {
      setSendError('Please enter a recipient account number.');
      return;
    }
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
      setSendError('Please enter a transfer amount greater than ₹0.');
      return;
    }

    setRecipientInput(cleanedRecipient);
    setSendError(null);
    setSendStep('review');
  }

  function handleConfirmPayment() {
    if (!selectedAccount) return;
    const res = onSubmitTransfer({
      from: accountId,
      to: recipientInput.trim().toUpperCase(),
      amount: Number(amountInput),
      channel,
      note: remark.trim()
    });

    if (res.ok && res.tx) {
      setConfirmedTx(res.tx);
      setSendError(null);
      setSendStep('success');
      setDemoFeedback(null);
    } else {
      setSendError(res.reason || 'Transfer could not be processed.');
      setSendStep('form');
    }
  }

  function resetSendForm(keepView = true) {
    setRecipientInput('');
    setAmountInput('');
    setRemark('');
    setSendError(null);
    setConfirmedTx(null);
    setSendStep('form');
    if (!keepView) setActiveView('home');
  }

  function handleCopyAccountId() {
    if (typeof navigator !== 'undefined' && navigator.clipboard && accountId) {
      navigator.clipboard.writeText(accountId).catch(() => {});
    }
    setCopiedId(true);
    setTimeout(() => setCopiedId(false), 1800);
  }

  if (!selectedAccount) {
    return (
      <div className="mx-auto max-w-xl rounded-2xl border border-rose-200 bg-white p-6 text-center space-y-4">
        <ShieldAlert className="mx-auto h-8 w-8 text-rose-600" />
        <h2 className="text-base font-bold text-slate-900">Account Session Unavailable</h2>
        <p className="text-xs text-slate-600">
          Your signed-in account could not be located in the current store state. Please sign in again.
        </p>
        <button
          type="button"
          onClick={onSignOut}
          className="rounded-xl bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-700"
        >
          Return to Customer Login
        </button>
      </div>
    );
  }

  const displayBank = selectedAccount.bank
    ? `${selectedAccount.bank} • ${selectedAccount.bankName}`
    : selectedAccount.bankName;

  const isHeldOrFrozen =
    selectedAccount.status === 'frozen' ||
    selectedAccount.status === 'SIMULATED_HOLD' ||
    selectedAccount.simulatedHold;

  return (
    <div className="space-y-5">
      {/* Customer Sub-Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-2.5 shadow-sm">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: 'home', label: 'Home' },
            { id: 'send', label: 'Send Money' },
            { id: 'receive', label: 'Receive' },
            { id: 'history', label: `History (${accountTransactions.length})` },
            { id: 'details', label: 'Account Details' }
          ].map((nav) => (
            <button
              key={nav.id}
              type="button"
              onClick={() => {
                if (nav.id === 'send' && sendStep === 'success') {
                  resetSendForm(true);
                }
                setActiveView(nav.id);
              }}
              className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                activeView === nav.id
                  ? 'bg-teal-600 text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {nav.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {accounts.length > 0 && onSelectAccount && (
            <select
              aria-label="Demo Customer Account"
              value={accountId}
              onChange={(e) => {
                resetSendForm(false);
                setDemoFeedback(null);
                onSelectAccount(e.target.value);
              }}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[11px] font-semibold text-slate-700 focus:border-teal-600 focus:outline-none"
            >
              {accounts.map((acc) => {
                const id = acc.accountId ?? acc.id;
                return (
                  <option key={id} value={id}>
                    {id} • {acc.holderName || acc.name || 'Account'}
                  </option>
                );
              })}
            </select>
          )}
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[11px] text-slate-600">
            <Clock className="h-3.5 w-3.5 text-teal-600" />
            {new Date(simulatedTime).toISOString().slice(11, 19)}Z
          </span>
          <button
            type="button"
            onClick={() => onAdvanceTime(15)}
            className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
          >
            +15m
          </button>
          <button
            type="button"
            onClick={() => onAdvanceTime(60)}
            className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
          >
            +1h
          </button>
          <button
            type="button"
            onClick={() => {
              onResetDemo();
              resetSendForm(true);
              setDemoFeedback('Demo state reset to initial baseline.');
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
          >
            <RotateCcw className="h-3 w-3" />
            Reset Demo
          </button>
        </div>
      </div>

      {demoFeedback && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-800">
          <span>{demoFeedback}</span>
          <button
            type="button"
            onClick={() => setDemoFeedback(null)}
            className="font-semibold text-emerald-700 hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {isHeldOrFrozen && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
          <div>
            <strong>
              {selectedAccount.status === 'frozen'
                ? 'Account Frozen (Compliance Action):'
                : 'Simulated Hold Active on Account:'}
            </strong>{' '}
            Outbound transfers from {maskAccountId(accountId)} are currently restricted. You may still view transaction history and account details.
          </div>
        </div>
      )}

      {/* VIEW 1: CUSTOMER HOME */}
      {activeView === 'home' && (
        <div className="space-y-5">
          {/* Primary Account Card */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-slate-500">Welcome back,</span>
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                      STATUS_BADGE[selectedAccount.status] || 'bg-slate-100 text-slate-700 border-slate-200'
                    }`}
                  >
                    {selectedAccount.status === 'SIMULATED_HOLD'
                      ? 'SIMULATED HOLD'
                      : String(selectedAccount.status || 'active').toUpperCase()}
                  </span>
                </div>
                <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                  {selectedAccount.holderName}
                </h1>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                  <span className="inline-flex items-center gap-1.5 font-mono">
                    Account:{' '}
                    <strong className="text-slate-900">
                      {showFullAccountNo ? accountId : maskAccountId(accountId)}
                    </strong>
                    <button
                      type="button"
                      onClick={() => setShowFullAccountNo((v) => !v)}
                      aria-label={showFullAccountNo ? 'Mask account number' : 'Show account number'}
                      className="rounded p-0.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                    >
                      {showFullAccountNo ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Building2 className="h-3.5 w-3.5 text-teal-600" />
                    {displayBank}
                  </span>
                  <span className="font-mono text-[11px] text-slate-500">
                    {selectedAccount.accountType} • {selectedAccount.kycTier}
                  </span>
                </div>
              </div>

              <div className="rounded-2xl border border-teal-100 bg-teal-50/70 px-5 py-3.5 text-left sm:text-right">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-teal-800">
                  Available Balance
                </div>
                <div className="mt-0.5 text-2xl font-bold tabular-nums text-slate-900 sm:text-3xl">
                  {formatCurrency(selectedAccount.balance)}
                </div>
                <div className="text-[11px] text-teal-700">Simulated INR Account</div>
              </div>
            </div>
          </div>

          {/* Quick Action Grid */}
          <div className="space-y-2.5">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">Quick Actions</h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <button
                type="button"
                onClick={() => openSendFlow('UPI')}
                className="flex flex-col items-start gap-2 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:border-teal-400 hover:shadow-md"
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-50 text-teal-700 border border-teal-100">
                  <Send className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-xs font-bold text-slate-900">Send Money</div>
                  <div className="text-[11px] text-slate-500">UPI / Instant pay</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setActiveView('receive')}
                className="flex flex-col items-start gap-2 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:border-teal-400 hover:shadow-md"
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-100">
                  <ArrowDownLeft className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-xs font-bold text-slate-900">Receive Money</div>
                  <div className="text-[11px] text-slate-500">Account details</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => openSendFlow('NEFT')}
                className="flex flex-col items-start gap-2 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:border-teal-400 hover:shadow-md"
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-50 text-sky-700 border border-sky-100">
                  <Landmark className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-xs font-bold text-slate-900">Bank Transfer</div>
                  <div className="text-[11px] text-slate-500">NEFT / RTGS / IMPS</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setActiveView('history')}
                className="flex flex-col items-start gap-2 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:border-teal-400 hover:shadow-md"
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-100">
                  <History className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-xs font-bold text-slate-900">Transaction History</div>
                  <div className="text-[11px] text-slate-500">{accountTransactions.length} entries</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setActiveView('details')}
                className="col-span-2 sm:col-span-1 flex flex-col items-start gap-2 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:border-teal-400 hover:shadow-md"
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-700 border border-slate-200">
                  <Wallet className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-xs font-bold text-slate-900">View Account Details</div>
                  <div className="text-[11px] text-slate-500">Profile &amp; KYC</div>
                </div>
              </button>
            </div>
          </div>

          {/* Recent Transactions Preview */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900">Recent Transactions</h2>
              <button
                type="button"
                onClick={() => setActiveView('history')}
                className="text-xs font-semibold text-teal-700 hover:text-teal-800 hover:underline"
              >
                View Full History →
              </button>
            </div>
            <TransactionTable transactions={accountTransactions.slice(0, 5)} accountId={accountId} />
          </div>
        </div>
      )}

      {/* VIEW 2: SEND MONEY / BANK TRANSFER */}
      {activeView === 'send' && (
        <div className="mx-auto max-w-xl rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 space-y-5">
          {sendStep === 'form' && (
            <form onSubmit={handleReviewSubmit} className="space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    {channel === 'NEFT' || channel === 'RTGS' ? 'Bank Transfer' : 'Send Money'}
                  </h2>
                  <p className="text-xs text-slate-500">
                    From {selectedAccount.holderName} ({maskAccountId(accountId)}) • Balance:{' '}
                    <strong className="text-slate-800">{formatCurrency(selectedAccount.balance)}</strong>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveView('home')}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
                >
                  <ArrowLeft className="h-3.5 w-3.5" /> Back
                </button>
              </div>

              <div>
                <label htmlFor="recipient-account-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Recipient Account Number
                </label>
                <input
                  id="recipient-account-input"
                  type="text"
                  autoComplete="off"
                  placeholder="Enter recipient account number (e.g. A02)"
                  value={recipientInput}
                  onChange={(e) => {
                    setRecipientInput(e.target.value);
                    if (sendError) setSendError(null);
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="transfer-amount-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Amount (INR)
                  </label>
                  <input
                    id="transfer-amount-input"
                    type="number"
                    min="1"
                    step="any"
                    placeholder="0"
                    value={amountInput}
                    onChange={(e) => {
                      setAmountInput(e.target.value);
                      if (sendError) setSendError(null);
                    }}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />
                </div>

                <div>
                  <label htmlFor="transfer-channel-select" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Transfer Channel
                  </label>
                  <select
                    id="transfer-channel-select"
                    value={channel}
                    onChange={(e) => setChannel(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  >
                    {SUPPORTED_CHANNELS.map((ch) => (
                      <option key={ch} value={ch}>
                        {ch}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {QUICK_AMOUNTS.map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => setAmountInput(String(amt))}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-xs font-medium text-slate-700 hover:border-teal-400 hover:bg-teal-50 hover:text-teal-800"
                  >
                    {formatCurrency(amt)}
                  </button>
                ))}
              </div>

              <div>
                <label htmlFor="transfer-remark-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Description / Remark (Optional)
                </label>
                <input
                  id="transfer-remark-input"
                  type="text"
                  placeholder="Add payment note or remark"
                  value={remark}
                  onChange={(e) => setRemark(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                />
              </div>

              {sendError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
                >
                  {sendError}
                </div>
              )}

              <button
                type="submit"
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-teal-600 px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-700"
              >
                Review Transaction Details
              </button>
            </form>
          )}

          {sendStep === 'review' && (
            <div className="space-y-4">
              <div className="border-b border-slate-100 pb-3">
                <h2 className="text-base font-bold text-slate-900">Review Payment</h2>
                <p className="text-xs text-slate-500">
                  Please verify transaction details before submitting to FundTrace store.
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-2.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-500">Sender Account</span>
                  <span className="font-mono font-semibold text-slate-900">
                    {selectedAccount.holderName} ({maskAccountId(accountId)})
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Recipient Account</span>
                  <span className="font-mono font-semibold text-slate-900">{recipientInput}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Payment Channel</span>
                  <span className="font-semibold text-slate-900">{channel}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Remark</span>
                  <span className="text-slate-800">{remark.trim() || '—'}</span>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-2.5 text-sm">
                  <span className="font-semibold text-slate-700">Total Transfer Amount</span>
                  <span className="font-mono font-bold text-teal-700">
                    {formatCurrency(Number(amountInput))}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setSendStep('form')}
                  className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Edit Details
                </button>
                <button
                  type="button"
                  onClick={handleConfirmPayment}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-teal-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-teal-700"
                >
                  <Send className="h-3.5 w-3.5" />
                  Confirm &amp; Pay
                </button>
              </div>
            </div>
          )}

          {sendStep === 'success' && confirmedTx && (
            <div className="space-y-5 text-center">
              <div className="space-y-2">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                  <CheckCircle2 className="h-8 w-8" />
                </div>
                <h2 className="text-lg font-bold text-slate-900">Transaction Successful</h2>
                <div className="text-2xl font-bold tabular-nums text-emerald-700">
                  {formatCurrency(confirmedTx.amount)}
                </div>
                <span className="inline-block rounded-full border border-emerald-200 bg-emerald-50 px-3 py-0.5 text-[11px] font-semibold uppercase text-emerald-700">
                  Status: {confirmedTx.status}
                </span>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-left text-xs space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-500">Transaction ID</span>
                  <span className="font-mono font-bold text-slate-900">{confirmedTx.txId}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Sender</span>
                  <span className="font-mono font-semibold text-slate-900">{confirmedTx.from}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Receiver</span>
                  <span className="font-mono font-semibold text-slate-900">{confirmedTx.to}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Channel</span>
                  <span className="font-semibold text-slate-900">{confirmedTx.channel}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Date &amp; Time</span>
                  <span className="font-mono text-slate-800">{confirmedTx.timestamp}</span>
                </div>
                {confirmedTx.note && (
                  <div className="flex justify-between">
                    <span className="text-slate-500">Remark</span>
                    <span className="text-slate-800">{confirmedTx.note}</span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <button
                  type="button"
                  onClick={() => resetSendForm(false)}
                  className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Back to Home
                </button>
                <button
                  type="button"
                  onClick={() => {
                    resetSendForm(true);
                    setActiveView('history');
                  }}
                  className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  View History
                </button>
                <button
                  type="button"
                  onClick={() => resetSendForm(true)}
                  className="rounded-xl bg-teal-600 px-3 py-2 text-xs font-semibold text-white hover:bg-teal-700"
                >
                  New Payment
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* VIEW 3: RECEIVE MONEY */}
      {activeView === 'receive' && (
        <div className="mx-auto max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-base font-bold text-slate-900">Receive Money</h2>
            <button
              type="button"
              onClick={() => setActiveView('home')}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Back
            </button>
          </div>

          <div className="rounded-2xl border border-teal-200 bg-teal-50/70 p-5 space-y-3 text-center">
            <div className="text-xs font-semibold uppercase tracking-wider text-teal-800">
              Your Receiving Account Identifier
            </div>
            <div className="font-mono text-2xl font-bold text-slate-900">{accountId}</div>
            <div className="text-xs text-slate-700">
              {selectedAccount.holderName} • {displayBank}
            </div>
            <button
              type="button"
              onClick={handleCopyAccountId}
              className="inline-flex items-center gap-1.5 rounded-xl border border-teal-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-teal-800 hover:bg-teal-50"
            >
              {copiedId ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedId ? 'Copied Account ID' : 'Copy Account ID'}
            </button>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs text-slate-600 leading-relaxed">
            In this simulated environment, incoming funds appear in your ledger immediately whenever another customer signs in and sends a transfer to <strong className="font-mono text-slate-800">{accountId}</strong>, or when transactions are imported via CSV.
          </div>
        </div>
      )}

      {/* VIEW 4: FULL TRANSACTION HISTORY */}
      {activeView === 'history' && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">Transaction History</h2>
              <p className="text-xs text-slate-500">
                Showing settled transactions for {selectedAccount.holderName} ({maskAccountId(accountId)})
              </p>
            </div>
            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs">
              {[
                { id: 'all', label: `All (${accountTransactions.length})` },
                { id: 'sent', label: `Sent (${sentTransactions.length})` },
                { id: 'received', label: `Received (${receivedTransactions.length})` }
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setHistoryFilter(tab.id)}
                  className={`rounded-lg px-3 py-1 font-semibold transition ${
                    historyFilter === tab.id
                      ? 'bg-white text-teal-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <TransactionTable transactions={filteredHistory} accountId={accountId} />
        </div>
      )}

      {/* VIEW 5: ACCOUNT DETAILS */}
      {activeView === 'details' && (
        <div className="mx-auto max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <UserCheck className="h-5 w-5 text-teal-600" />
              <h2 className="text-base font-bold text-slate-900">Account Details</h2>
            </div>
            <button
              type="button"
              onClick={() => setActiveView('home')}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Back
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
            {[
              { label: 'Account Holder', value: selectedAccount.holderName },
              { label: 'Account Number', value: `${accountId} (${maskAccountId(accountId)})`, mono: true },
              { label: 'Bank & Branch', value: displayBank },
              { label: 'Account Status', value: String(selectedAccount.status || 'active').toUpperCase() },
              { label: 'Account Type', value: selectedAccount.accountType },
              { label: 'KYC Verification', value: selectedAccount.kycTier },
              { label: 'Available Balance', value: formatCurrency(selectedAccount.balance), mono: true },
              {
                label: 'Declared Monthly Income',
                value: selectedAccount.declaredMonthlyIncome
                  ? formatCurrency(selectedAccount.declaredMonthlyIncome)
                  : 'N/A',
                mono: true
              },
              { label: 'Last Active Date', value: selectedAccount.lastActiveDate || 'N/A', mono: true }
            ].map((row) => (
              <div key={row.label} className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  {row.label}
                </div>
                <div className={`mt-0.5 font-semibold text-slate-900 ${row.mono ? 'font-mono' : ''}`}>
                  {row.value}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function TransactionTable({ transactions, accountId }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200">
      <table className="w-full text-left text-xs">
        <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
          <tr>
            <th className="px-3.5 py-2.5 font-semibold">Transaction ID</th>
            <th className="px-3.5 py-2.5 font-semibold">Type</th>
            <th className="px-3.5 py-2.5 font-semibold">Counterparty</th>
            <th className="px-3.5 py-2.5 font-semibold">Channel</th>
            <th className="px-3.5 py-2.5 font-semibold">Status</th>
            <th className="px-3.5 py-2.5 font-semibold text-right">Amount</th>
            <th className="px-3.5 py-2.5 font-semibold">Date &amp; Time</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 bg-white">
          {transactions.length === 0 ? (
            <tr>
              <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                No transactions found for this account.
              </td>
            </tr>
          ) : (
            transactions.map((tx) => {
              const isSent = tx.from === accountId;
              const peerId = isSent ? tx.to : tx.from;
              const status = tx.status || 'settled';
              const tsText = tx.timestamp ? new Date(tx.timestamp).toISOString().replace('T', ' ').slice(0, 19) + 'Z' : '—';
              return (
                <tr key={tx.txId || tx.id} className="hover:bg-slate-50/80">
                  <td className="px-3.5 py-2.5 font-mono font-semibold text-slate-800">
                    {tx.txId || tx.id}
                  </td>
                  <td className="px-3.5 py-2.5">
                    {isSent ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 font-medium text-rose-700 border border-rose-100">
                        <ArrowUpRight className="h-3 w-3" /> Debit
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700 border border-emerald-100">
                        <ArrowDownLeft className="h-3 w-3" /> Credit
                      </span>
                    )}
                  </td>
                  <td className="px-3.5 py-2.5 font-mono text-slate-700">
                    {peerId}
                  </td>
                  <td className="px-3.5 py-2.5">
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                      {tx.channel}
                    </span>
                  </td>
                  <td className="px-3.5 py-2.5">
                    <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                      {status}
                    </span>
                  </td>
                  <td
                    className={`px-3.5 py-2.5 text-right font-mono tabular-nums font-bold ${
                      isSent ? 'text-rose-700' : 'text-emerald-700'
                    }`}
                  >
                    {isSent ? '-' : '+'}
                    {formatCurrency(tx.amount)}
                  </td>
                  <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-500">
                    {tsText}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}

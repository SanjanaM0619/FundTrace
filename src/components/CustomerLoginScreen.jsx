import React, { useState } from 'react';
import { AlertCircle, ArrowLeft, ArrowRight, KeyRound, LockKeyhole, Shield } from 'lucide-react';

export default function CustomerLoginScreen({
  accounts = [],
  onAuthenticated,
  onBack,
  onSwitchToInvestigator
}) {
  const [accountInput, setAccountInput] = useState('');
  const [error, setError] = useState(null);

  function handleSubmit(e) {
    e.preventDefault();
    const cleaned = accountInput.trim();
    if (!cleaned) {
      setError('Please enter your account number.');
      return;
    }

    const upper = cleaned.toUpperCase();
    const match = accounts.find((acc) => {
      const id = String(acc.accountId ?? acc.id ?? '').toUpperCase();
      return id === upper;
    });

    if (!match) {
      setError(`Account number "${cleaned}" was not found. Please check your account number and try again.`);
      return;
    }

    setError(null);
    onAuthenticated(match.accountId ?? match.id);
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3.5 sm:px-6">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 text-sm font-semibold text-slate-700 hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" />
            FundTrace
          </button>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-[11px] font-semibold text-amber-800">
            <LockKeyhole className="h-3 w-3" />
            SIMULATED – NO REAL MONEY
          </span>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-6 sm:p-8">
          <div className="space-y-2 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-teal-50 text-teal-700 border border-teal-100">
              <KeyRound className="h-6 w-6" />
            </div>
            <h1 className="text-xl font-bold text-slate-900">Customer Sign In</h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              Enter your registered FundTrace account number to view your personal dashboard and make transfers.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="customer-account-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Account Number
              </label>
              <input
                id="customer-account-input"
                type="text"
                autoComplete="off"
                placeholder="Enter account number (e.g. A01)"
                value={accountInput}
                onChange={(e) => {
                  setAccountInput(e.target.value);
                  if (error) setError(null);
                }}
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-700"
              >
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-2"
            >
              Sign In to Account
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>

          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[11px] text-slate-600 leading-relaxed">
            This simulation validates your account number against existing FundTrace account records. Private account directories are not shown before sign-in.
          </div>

          <div className="flex items-center justify-between border-t border-slate-200 pt-4 text-xs">
            <button
              type="button"
              onClick={onBack}
              className="font-medium text-slate-600 hover:text-slate-900"
            >
              ← Back to Role Selection
            </button>
            <button
              type="button"
              onClick={onSwitchToInvestigator}
              className="inline-flex items-center gap-1 font-semibold text-indigo-600 hover:text-indigo-700"
            >
              <Shield className="h-3.5 w-3.5" />
              Investigator Login
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}

import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  Eye,
  EyeOff,
  LockKeyhole,
  Shield,
  Smartphone
} from 'lucide-react';
import { getDemoOfficerConfig, verifyDemoOfficerCredentials } from '../utils/demoAuth.js';

export default function InvestigatorLoginScreen({
  accountsCount = 0,
  transactionsCount = 0,
  onEnterWorkbench,
  onBack,
  onSwitchToCustomer
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState(null);

  const demoConfig = getDemoOfficerConfig();

  function handleSubmit(e) {
    e.preventDefault();
    const res = verifyDemoOfficerCredentials(username, password);
    if (!res.ok) {
      setError(res.reason);
      return;
    }
    setError(null);
    onEnterWorkbench(res.username);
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
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-700 border border-indigo-100">
              <Building2 className="h-6 w-6" />
            </div>
            <h1 className="text-xl font-bold text-slate-900">Bank / Investigator Sign In</h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              Enter your officer credentials to access the FundTrace compliance workbench, trace fund flows, and review live transactions.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3 text-center">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-[11px] font-medium text-slate-500">Monitored Accounts</div>
              <div className="mt-0.5 font-mono text-lg font-bold text-slate-900">{accountsCount}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-[11px] font-medium text-slate-500">Ledger Transactions</div>
              <div className="mt-0.5 font-mono text-lg font-bold text-slate-900">{transactionsCount}</div>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="investigator-username-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Officer Username
              </label>
              <input
                id="investigator-username-input"
                type="text"
                autoComplete="username"
                placeholder="Enter officer username"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  if (error) setError(null);
                }}
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label htmlFor="investigator-password-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Password
              </label>
              <div className="relative">
                <input
                  id="investigator-password-input"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="Enter password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (error) setError(null);
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
                <button
                  type="button"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-2.5 rounded-md p-1 text-slate-400 hover:text-slate-700"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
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
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:ring-offset-2"
            >
              Sign In to Investigator Dashboard
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>

          <div className="rounded-xl border border-indigo-100 bg-indigo-50/70 px-3.5 py-2.5 text-[11px] text-indigo-950 space-y-1 leading-relaxed">
            <div className="font-semibold flex items-center gap-1.5">
              <Shield className="h-3.5 w-3.5 text-indigo-700" />
              DEMO ACCESS ONLY (NOT PRODUCTION SECURITY)
            </div>
            <div>
              No server authentication backend exists in this client-side simulation. Configured demo credentials:
            </div>
            <div className="font-mono text-[11px] text-indigo-900 bg-white/80 rounded-lg border border-indigo-200/70 px-2.5 py-1.5">
              Username: <strong>{demoConfig.username}</strong> • Password: <strong>{demoConfig.passcode}</strong>
            </div>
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
              onClick={onSwitchToCustomer}
              className="inline-flex items-center gap-1 font-semibold text-teal-700 hover:text-teal-800"
            >
              <Smartphone className="h-3.5 w-3.5" />
              Customer Login
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}

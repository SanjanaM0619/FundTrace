import React from 'react';
import { ArrowRight, Building2, LockKeyhole, Shield } from 'lucide-react';

export default function RoleSelectionScreen({ onSelectInvestigator }) {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Brand Bar */}
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-600 text-white shadow-sm">
              <Shield className="h-5 w-5" />
            </div>
            <div>
              <div className="text-base font-bold tracking-tight text-slate-900">FundTrace</div>
              <div className="text-xs text-slate-500">Digital Banking &amp; Financial Crime Investigation</div>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-[11px] font-semibold text-amber-800">
            <LockKeyhole className="h-3 w-3" />
            SIMULATED – NO REAL MONEY
          </span>
        </div>
      </header>

      {/* Main Selection Section */}
      <main className="flex-1 flex items-center justify-center px-4 py-10 sm:px-6">
        <div className="w-full max-w-4xl space-y-8">
          <div className="text-center space-y-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              Select FundTrace Portal
            </h1>
            <p className="mx-auto max-w-xl text-sm text-slate-600">
              Simulated demo environment — open either portal directly without login credentials to explore customer transfers and financial crime investigation tools.
            </p>
          </div>

          <div className="mx-auto max-w-lg">
            {/* Investigator Portal Card */}
            <div className="group flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6 shadow-sm transition hover:border-indigo-400 hover:shadow-md">
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-700 border border-indigo-100">
                    <Building2 className="h-6 w-6" />
                  </div>
                  <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-700">
                    Compliance &amp; Fraud Ops
                  </span>
                </div>

                <div className="space-y-1.5">
                  <h2 className="text-lg font-bold text-slate-900">Investigator Portal</h2>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Open the investigation workbench directly to review incoming customer transactions, trace multi-hop fund flows, run attribution &amp; freeze analysis, and issue interbank notices.
                  </p>
                </div>

                <ul className="space-y-1.5 text-xs text-slate-600 pt-1">
                  <li className="flex items-center gap-2">
                    <Shield className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
                    Priority investigation queue &amp; live ML anomaly scores
                  </li>
                  <li className="flex items-center gap-2">
                    <Shield className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
                    TimeGraph tracing, attribution bands &amp; min freeze sets
                  </li>
                  <li className="flex items-center gap-2">
                    <Shield className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
                    Fraud Gym benchmarks, counterfactuals &amp; audit logs
                  </li>
                </ul>
              </div>

              <button
                type="button"
                onClick={onSelectInvestigator}
                className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:ring-offset-2"
              >
                Investigator Portal
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}

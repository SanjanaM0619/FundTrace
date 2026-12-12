import defaultModel from '../data/model.json' with { type: 'json' };
import { detect } from '../detect.js';
import { counterfactuals } from '../counterfactual.js';
import { generateDataset } from '../generator.js';
import { runEvasionScenario, runGym } from '../gym.js';
import { scoreDataset } from '../ml.js';
import { toBackendAccounts, toBackendTransactions } from './attributionAdapter.js';

function normalizeDataset(accounts = [], transactions = []) {
  return {
    accounts: toBackendAccounts(accounts).map((acc) => ({
      ...acc,
      declaredMonthlyIncome:
        acc.declaredMonthlyIncome === null || acc.externalSource === 'PAYDEMO' || acc.source === 'paydemo'
          ? (typeof acc.declaredMonthlyIncome === 'number' ? acc.declaredMonthlyIncome : null)
          : (acc.declaredMonthlyIncome ?? 100000),
      lastActiveDate: acc.lastActiveDate ?? '2026-01-01',
      // Preserve real P2 statuses; never coerce dashboard SIMULATED_HOLD into P2 'frozen'
      status: acc.status === 'frozen' ? 'frozen' : (acc.status === 'dormant' ? 'dormant' : 'active')
    })),
    transactions: toBackendTransactions(transactions)
  };
}

/**
 * Runs P3's runGym(scenario) without modifying or inventing scores.
 * Computes scores via scoreDataset() when computeScores=true and valid transactions exist,
 * or passes explicit scenarioScores / omits scores so runGym reports availability honestly.
 */
export function runFraudGymScenario({
  accounts = [],
  transactions = [],
  scores = undefined,
  computeScores = true,
  threshold = defaultModel.alert_threshold ?? 0.5,
  expectedAccounts = undefined,
  expectedTrailIds = undefined
}) {
  try {
    const ds = normalizeDataset(accounts, transactions);

    let effectiveScores = scores;
    if (effectiveScores === undefined && computeScores && ds.transactions.length > 0 && ds.accounts.length > 0) {
      const scored = scoreDataset(ds, defaultModel);
      const flat = {};
      for (const [accId, entry] of Object.entries(scored)) {
        if (typeof entry?.score === 'number' && Number.isFinite(entry.score)) {
          flat[accId] = entry.score;
        }
      }
      if (Object.keys(flat).length > 0) {
        effectiveScores = flat;
      }
    }

    const scenario = {
      accounts: ds.accounts,
      transactions: ds.transactions,
      threshold
    };
    if (effectiveScores !== undefined) scenario.scores = effectiveScores;
    if (expectedAccounts !== undefined) scenario.expectedAccounts = expectedAccounts;
    if (expectedTrailIds !== undefined) scenario.expectedTrailIds = expectedTrailIds;

    const result = runGym(scenario);
    return { ok: true, result, error: null };
  } catch (err) {
    return {
      ok: false,
      result: null,
      error: err?.message || 'Failed to evaluate Fraud Gym scenario.'
    };
  }
}

/**
 * Generates a synthetic dataset using P3's generateDataset({ seed, size, fraudRate })
 * and evaluates it through runGym().
 */
export function runGeneratedGymScenario({ seed = 42, size = 28, fraudRate = 0.06, threshold = defaultModel.alert_threshold ?? 0.5 } = {}) {
  try {
    const generated = generateDataset({ seed, size, fraudRate });
    const gymRes = runFraudGymScenario({
      accounts: generated.data.accounts,
      transactions: generated.data.transactions,
      computeScores: true,
      threshold
    });
    return {
      ok: gymRes.ok,
      generated,
      result: gymRes.result,
      error: gymRes.error
    };
  } catch (err) {
    return {
      ok: false,
      generated: null,
      result: null,
      error: err?.message || 'Failed to generate synthetic Fraud Gym scenario.'
    };
  }
}

/**
 * Runs P3's built-in evasion benchmark (Scenario A or B, before vs after).
 */
export function runEvasionBenchmark({ type = 'A', seed = undefined, size = 300 } = {}) {
  try {
    const effectiveSeed = seed ?? (type === 'A' ? 101 : 102);
    const before = runEvasionScenario({ type, seed: effectiveSeed, variant: 'before', size, model: defaultModel });
    const after = runEvasionScenario({ type, seed: effectiveSeed, variant: 'after', size, model: defaultModel });
    return { ok: true, before, after, error: null };
  } catch (err) {
    return {
      ok: false,
      before: null,
      after: null,
      error: err?.message || 'Failed to run Fraud Gym evasion scenario.'
    };
  }
}

/**
 * Runs P3's counterfactuals(alert, dataset) for every detect() flag matching the selected case.
 */
export function runCaseCounterfactuals({ finding, accounts = [], transactions = [] }) {
  if (!finding) {
    return { ok: false, alertResults: [], error: 'No case selected for counterfactual analysis.' };
  }

  try {
    const ds = normalizeDataset(accounts, transactions);
    if (ds.accounts.length === 0 || ds.transactions.length === 0) {
      return { ok: false, alertResults: [], error: 'Accounts or transactions unavailable.' };
    }

    const R = detect(ds);
    const caseAccounts = new Set(finding.relatedAccountIds || [finding.accountId].filter(Boolean));
    const caseTxIds = new Set(finding.evidenceTxIds || []);

    const matchingFlags = R.flags.filter(
      (f) =>
        (f.accounts || []).some((a) => caseAccounts.has(a)) ||
        (f.txIds || []).some((id) => caseTxIds.has(id))
    );

    const alertResults = matchingFlags.map((flag) => ({
      flagId: flag.id,
      rule: flag.rule,
      accounts: flag.accounts || [],
      why: flag.why,
      items: counterfactuals(flag, ds)
    }));

    return { ok: true, alertResults, error: null };
  } catch (err) {
    return {
      ok: false,
      alertResults: [],
      error: err?.message || 'Counterfactual evaluation failed.'
    };
  }
}

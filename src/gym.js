// Intervention Engine: Fraud Gym runner.
// Contract defined in FUNCTION_CONTRACTS.md Section 7.
// Note: Does not generate or invent ML scores; handles absent src/data/scores.json explicitly.

import { detect } from './detect.js';

function compareIds(a, b) {
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function validateScoreMap(scores) {
  if (!scores || typeof scores !== 'object' || Array.isArray(scores)) {
    throw new TypeError('scenario.scores must be a plain object mapping accountId to score');
  }
  const clean = {};
  for (const [accId, val] of Object.entries(scores)) {
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 1) {
      throw new RangeError(`Invalid anomaly score for ${accId}: ${String(val)}`);
    }
    clean[accId] = val;
  }
  return clean;
}

function loadDefaultScoresIfPresent() {
  const fs = typeof process !== 'undefined' ? process.getBuiltinModule?.('node:fs') : undefined;
  if (!fs) {
    return { available: false, scores: {} };
  }
  const scoresUrl = new URL('./data/scores.json', import.meta.url);
  if (!fs.existsSync(scoresUrl)) {
    return { available: false, scores: {} };
  }
  const raw = JSON.parse(fs.readFileSync(scoresUrl, 'utf8'));
  return { available: true, scores: validateScoreMap(raw) };
}

function resolveExpectedAccountsFromTrail(transactions, expectedTrailIds) {
  const trailSet = new Set(expectedTrailIds);
  const endpoints = new Set();
  for (const tx of transactions) {
    if (trailSet.has(tx.id)) {
      if (tx.from) endpoints.add(tx.from);
      if (tx.to) endpoints.add(tx.to);
    }
  }
  return [...endpoints].sort(compareIds);
}

/**
 * Evaluate a scenario against unmodified detect() rules and ML anomaly scores.
 *
 * @param {{
 *   id?: string,
 *   name?: string,
 *   accounts: Array<object>,
 *   transactions: Array<object>,
 *   scores?: Record<string, number>,
 *   threshold?: number,
 *   expectedAccounts?: string[],
 *   expectedTrailIds?: string[]
 * }} scenario
 * @returns {{
 *   detectedByRules: { flaggedAccounts: string[], trailIds: string[], flagCount: number, hit: boolean },
 *   detectedByModel: { flaggedAccounts: string[], scores: Record<string, number>, hit: boolean },
 *   notes: string[]
 * }}
 */
export function runGym(scenario) {
  if (!scenario || typeof scenario !== 'object' || Array.isArray(scenario)) {
    throw new Error('Invalid scenario: object with accounts and transactions arrays is required');
  }
  const { accounts, transactions, scores: rawScores, threshold = 0.5, expectedAccounts, expectedTrailIds } = scenario;

  if (!Array.isArray(accounts) || !Array.isArray(transactions)) {
    throw new Error('Invalid scenario: accounts and transactions must be arrays');
  }
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new RangeError(`Invalid threshold: ${String(threshold)} (must be between 0 and 1)`);
  }
  if (expectedAccounts !== undefined && !Array.isArray(expectedAccounts)) {
    throw new TypeError('expectedAccounts must be an Array when provided');
  }
  if (expectedTrailIds !== undefined && !Array.isArray(expectedTrailIds)) {
    throw new TypeError('expectedTrailIds must be an Array when provided');
  }

  const notes = [];
  const hasExpAccounts = Array.isArray(expectedAccounts) && expectedAccounts.length > 0;
  const hasExpTrail = Array.isArray(expectedTrailIds) && expectedTrailIds.length > 0;

  // 1. Rules evaluation (unmodified detect() from src/detect.js; guard empty transactions)
  let ruleFlagged = [];
  let ruleTrailIds = [];
  let flagCount = 0;
  let rulesHit = false;

  if (transactions.length === 0) {
    notes.push('No transactions provided in scenario; rule detection skipped.');
  } else {
    const result = detect({ accounts, transactions });
    ruleFlagged = Object.keys(result.risk).sort(compareIds);
    ruleTrailIds = [...result.trailIds].sort(compareIds);
    flagCount = result.flags.length;

    const ruleSet = new Set(ruleFlagged);
    if (hasExpAccounts || hasExpTrail) {
      const accOk = !hasExpAccounts || expectedAccounts.every((id) => ruleSet.has(id));
      const trailOk = !hasExpTrail || expectedTrailIds.every((id) => result.trailIds.has(id));
      rulesHit = accOk && trailOk;
    } else {
      rulesHit = ruleFlagged.length > 0;
    }
    notes.push(`Rules flagged ${ruleFlagged.length} account(s) across ${flagCount} flag(s).`);
  }

  // 2. ML Model evaluation (strictly distinguish unavailable scores from genuine 0 scores)
  const modelSource =
    rawScores !== undefined
      ? { available: true, scores: validateScoreMap(rawScores) }
      : loadDefaultScoresIfPresent();

  let modelFlagged = [];
  let modelHit = false;

  if (!modelSource.available) {
    notes.push(
      'Model scores unavailable: src/data/scores.json is not present and scenario.scores was not provided (no dummy scores generated).'
    );
  } else {
    modelFlagged = Object.entries(modelSource.scores)
      .filter(([, score]) => score >= threshold)
      .map(([id]) => id)
      .sort(compareIds);

    const modelSet = new Set(modelFlagged);
    if (hasExpAccounts) {
      modelHit = expectedAccounts.every((id) => modelSet.has(id));
    } else if (hasExpTrail) {
      const endpoints = resolveExpectedAccountsFromTrail(transactions, expectedTrailIds);
      modelHit = endpoints.length > 0 && endpoints.every((id) => modelSet.has(id));
    } else {
      modelHit = modelFlagged.length > 0;
    }

    const totalScored = Object.keys(modelSource.scores).length;
    notes.push(
      `Model evaluated ${totalScored} account score(s) at threshold ${threshold}; ${modelFlagged.length} account(s) flagged.`
    );

    if (transactions.length > 0) {
      const ruleSet = new Set(ruleFlagged);
      const rulesOnly = ruleFlagged.filter((id) => !modelSet.has(id));
      const modelOnly = modelFlagged.filter((id) => !ruleSet.has(id));
      if (rulesOnly.length > 0) {
        notes.push(`Rules-only detections: ${rulesOnly.join(', ')}.`);
      }
      if (modelOnly.length > 0) {
        notes.push(`Model-only detections: ${modelOnly.join(', ')}.`);
      }
    }
  }

  return {
    detectedByRules: {
      flaggedAccounts: ruleFlagged,
      trailIds: ruleTrailIds,
      flagCount,
      hit: rulesHit,
    },
    detectedByModel: {
      flaggedAccounts: modelFlagged,
      scores: modelSource.scores,
      hit: modelHit,
    },
    notes,
  };
}

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { detect } from '../src/detect.js';
import { runBackendDetectionEngine } from '../src/integration/detectionAdapter.js';
import {
  buildProportionateLedgerState,
  buildProportionateNotice,
  computeProportionateInvestigation,
  resolveSeedTxIds,
} from '../src/integration/proportionateAdapter.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataPath = path.resolve(here, '../src/data/data.json');
const baselineData = JSON.parse(fs.readFileSync(dataPath, 'utf8'));

function assertAllStepInvariants(ledgerState) {
  for (const row of ledgerState.ledgerRows) {
    const fPos = Math.max(0, row.fromBalanceAfter);
    const tPos = Math.max(0, row.toBalanceAfter);

    assert.ok(row.fromSMinAfter >= 0, `${row.id} fromSMinAfter >= 0`);
    assert.ok(row.fromSMinAfter <= row.fromFifoAfter, `${row.id} fromSMin <= fromFifo`);
    assert.ok(row.fromSMinAfter <= row.fromLibrAfter, `${row.id} fromSMin <= fromLibr`);
    assert.ok(row.fromFifoAfter <= row.fromSMaxAfter, `${row.id} fromFifo <= fromSMax`);
    assert.ok(row.fromLibrAfter <= row.fromSMaxAfter, `${row.id} fromLibr <= fromSMax`);
    assert.ok(row.fromSMaxAfter <= fPos, `${row.id} fromSMax <= pos(fromBal)`);

    assert.ok(row.toSMinAfter >= 0, `${row.id} toSMinAfter >= 0`);
    assert.ok(row.toSMinAfter <= row.toFifoAfter, `${row.id} toSMin <= toFifo`);
    assert.ok(row.toSMinAfter <= row.toLibrAfter, `${row.id} toSMin <= toLibr`);
    assert.ok(row.toFifoAfter <= row.toSMaxAfter, `${row.id} toFifo <= toSMax`);
    assert.ok(row.toLibrAfter <= row.toSMaxAfter, `${row.id} toLibr <= toSMax`);
    assert.ok(row.toSMaxAfter <= tPos, `${row.id} toSMax <= pos(toBal)`);
  }
}

function assertResultInvariants(res) {
  const { holdSummary, policies } = res;
  const posBal = Math.max(0, holdSummary.balance);
  assert.ok(holdSummary.provable >= 0);
  assert.ok(holdSummary.provable <= policies.fifo);
  assert.ok(holdSummary.provable <= policies.libr);
  assert.ok(policies.fifo <= holdSummary.hold);
  assert.ok(policies.libr <= holdSummary.hold);
  assert.ok(holdSummary.hold <= posBal);
  assert.equal(holdSummary.contested, holdSummary.hold - holdSummary.provable);
  assert.equal(holdSummary.free, posBal - holdSummary.hold);
  assert.equal(holdSummary.provable + holdSummary.contested + holdSummary.free, posBal);
}

test('Phase 1A: validates all 28 baseline data.json accounts, opening reconstruction, and A26', () => {
  const R = detect(baselineData);
  assert.equal(R.trailIds.size, 31);
  assert.equal(R.flags.length, 16);
  assert.equal(R.holds.length, 12);
  assert.equal(Object.keys(R.risk).length, 12);
  const findings = runBackendDetectionEngine(baselineData.accounts, baselineData.transactions);
  const ledgerState = buildProportionateLedgerState({
    accounts: baselineData.accounts,
    transactions: baselineData.transactions,
    seedTxIds: R.trailIds,
  });

  assertAllStepInvariants(ledgerState);

  for (const acc of baselineData.accounts) {
    const res = computeProportionateInvestigation({
      accountId: acc.id,
      accounts: baselineData.accounts,
      transactions: baselineData.transactions,
      findings,
    });
    assert.equal(res.holdSummary.balance, acc.balance, `${acc.id} replayed balance mismatch`);
    assert.equal(res.accountMeta.currentBalance, acc.balance);
    assertResultInvariants(res);
  }

  const a26 = computeProportionateInvestigation({
    accountId: 'A26',
    accounts: baselineData.accounts,
    transactions: baselineData.transactions,
    findings,
  });
  assert.equal(a26.accountMeta.derivedOpeningBalance, -30000);
  assert.equal(a26.accountMeta.hasOverdraftOpening, true);
  assert.equal(a26.holdSummary.balance, 73000);
  assert.equal(a26.holdSummary.provable, 0);
  assert.equal(a26.holdSummary.hold, 0);
  assert.equal(a26.holdSummary.free, 73000);
});

test('Phase 1A: multi-hop hold on A19, A27, A28 stays distinct from single-account envelope().max and uses global fallback', () => {
  const findings = runBackendDetectionEngine(baselineData.accounts, baselineData.transactions);
  // None of A19, A27, A28 are primary case targets; passing only global findings must still trace downstream taint
  const downstreamExpected = {
    A19: { minHold: 1, multiHopHold: 190000, multiHopProvable: 107108 },
    A27: { minHold: 1, multiHopHold: 5200, multiHopProvable: 0 },
    A28: { minHold: 1, multiHopHold: 2200, multiHopProvable: 0 },
  };

  for (const [accId, exp] of Object.entries(downstreamExpected)) {
    const res = computeProportionateInvestigation({
      accountId: accId,
      accounts: baselineData.accounts,
      transactions: baselineData.transactions,
      finding: null,
      findings,
    });
    assertResultInvariants(res);
    assert.equal(res.holdSummary.hold, exp.multiHopHold);
    assert.equal(res.holdSummary.provable, exp.multiHopProvable);
    assert.equal(res.policies.envelopeDirectTrail.max, 0);
    assert.ok(res.holdSummary.hold > res.policies.envelopeDirectTrail.max);
  }
});

test('Phase 1A: A26/overdraft step-level deficit absorption avoids output-clamp bugs', () => {
  // Case A: negative opening (-30,000) + full absorption of 20k seed fraud -> -10k + 25k clean -> +15k
  const accountsA = [
    { id: 'S', name: 'Sender', bank: 'Bank A', balance: 30000 },
    { id: 'C', name: 'Clean', bank: 'Bank B', balance: 25000 },
    { id: 'A26', name: 'M. Landlord', bank: 'HDFC Bank', balance: 15000 },
  ];
  const txsA = [
    { id: 'T1', from: 'S', to: 'A26', amount: 20000, timestamp: '2026-11-01T10:00:00.000Z', channel: 'RTGS', status: 'settled' },
    { id: 'T2', from: 'C', to: 'A26', amount: 25000, timestamp: '2026-11-01T11:00:00.000Z', channel: 'UPI', status: 'settled' },
  ];
  const stateA = buildProportionateLedgerState({ accounts: accountsA, transactions: txsA, seedTxIds: ['T1'] });
  assertAllStepInvariants(stateA);
  const resA = computeProportionateInvestigation({ accountId: 'A26', accounts: accountsA, transactions: txsA, seedTxIds: ['T1'] });
  assert.equal(resA.accountMeta.derivedOpeningBalance, -30000);
  assert.equal(resA.holdSummary.provable, 0);
  assert.equal(resA.holdSummary.hold, 0);
  assert.equal(resA.holdSummary.free, 15000);
  assert.equal(resA.policies.envelopeDirectTrail.max, 0);

  // Case B: negative opening (-30,000) + 20k clean (-10k) + 50k seed fraud (+40k) -> partial deficit absorption (40k equity kept)
  const accountsB = [
    { id: 'S', name: 'Sender', bank: 'Bank A', balance: 0 },
    { id: 'C', name: 'Clean', bank: 'Bank B', balance: 30000 },
    { id: 'A26', name: 'M. Landlord', bank: 'HDFC Bank', balance: 40000 },
  ];
  const txsB = [
    { id: 'T1', from: 'C', to: 'A26', amount: 20000, timestamp: '2026-11-01T10:00:00.000Z', channel: 'UPI' },
    { id: 'T2', from: 'S', to: 'A26', amount: 50000, timestamp: '2026-11-01T11:00:00.000Z', channel: 'RTGS' },
  ];
  const stateB = buildProportionateLedgerState({ accounts: accountsB, transactions: txsB, seedTxIds: ['T2'] });
  assertAllStepInvariants(stateB);
  const resB = computeProportionateInvestigation({ accountId: 'A26', accounts: accountsB, transactions: txsB, seedTxIds: ['T2'] });
  assertResultInvariants(resB);
  assert.equal(resB.holdSummary.provable, 40000);
  assert.equal(resB.holdSummary.hold, 40000);
  assert.equal(resB.holdSummary.free, 0);
  assert.equal(resB.policies.envelopeDirectTrail.max, 40000);
});

test('Phase 1A: sender withdrawal creating overdraft & downstream recipient never corrupt sMax or lo > amount', () => {
  // Sender X (-5000 open) gets 3000 seed (-2000), sends 4000 to innocent R -> X is -6000; then Clean restores X to +14000
  const accounts = [
    { id: 'S', name: 'Source', bank: 'B1', balance: 47000 },
    { id: 'C', name: 'Clean', bank: 'B2', balance: 30000 },
    { id: 'X', name: 'Overdrafter', bank: 'B3', balance: 14000 },
    { id: 'R', name: 'Recipient', bank: 'B4', balance: 4000 },
  ];
  const txs = [
    { id: 'T1', from: 'S', to: 'X', amount: 3000, timestamp: '2026-11-02T10:00:00.000Z', channel: 'UPI' },
    { id: 'T2', from: 'X', to: 'R', amount: 4000, timestamp: '2026-11-02T11:00:00.000Z', channel: 'IMPS' },
    { id: 'T3', from: 'C', to: 'X', amount: 20000, timestamp: '2026-11-02T12:00:00.000Z', channel: 'RTGS' },
  ];
  const state = buildProportionateLedgerState({ accounts, transactions: txs, seedTxIds: ['T1'] });
  assertAllStepInvariants(state);

  const resX = computeProportionateInvestigation({ accountId: 'X', accounts, transactions: txs, seedTxIds: ['T1'] });
  const resR = computeProportionateInvestigation({ accountId: 'R', accounts, transactions: txs, seedTxIds: ['T1'] });
  assertResultInvariants(resX);
  assertResultInvariants(resR);
  assert.equal(resX.holdSummary.hold, 0);
  assert.equal(resR.holdSummary.provable, 0);
  assert.equal(resR.holdSummary.hold, 0);

  // Also test positive account X gets 10k seed, overdraws 15k to R -> bal -5k, clean +20k -> +15k
  const acc2 = [
    { id: 'S', name: 'Source', bank: 'B1', balance: 0 },
    { id: 'C', name: 'Clean', bank: 'B2', balance: 0 },
    { id: 'X', name: 'Overdrafter', bank: 'B3', balance: 15000 },
    { id: 'R', name: 'Recipient', bank: 'B4', balance: 15000 },
  ];
  const txs2 = [
    { id: 'T1', from: 'S', to: 'X', amount: 10000, timestamp: '2026-11-02T10:00:00.000Z', channel: 'UPI' },
    { id: 'T2', from: 'X', to: 'R', amount: 15000, timestamp: '2026-11-02T11:00:00.000Z', channel: 'RTGS' },
    { id: 'T3', from: 'C', to: 'X', amount: 20000, timestamp: '2026-11-02T12:00:00.000Z', channel: 'NEFT' },
  ];
  const st2 = buildProportionateLedgerState({ accounts: acc2, transactions: txs2, seedTxIds: ['T1'] });
  assertAllStepInvariants(st2);
  const x2 = computeProportionateInvestigation({ accountId: 'X', accounts: acc2, transactions: txs2, seedTxIds: ['T1'] });
  const r2 = computeProportionateInvestigation({ accountId: 'R', accounts: acc2, transactions: txs2, seedTxIds: ['T1'] });
  assertResultInvariants(x2);
  assertResultInvariants(r2);
  assert.equal(x2.holdSummary.hold, 0);
  assert.equal(r2.holdSummary.hold, 10000);
  assert.equal(r2.holdSummary.provable, 10000);
});

test('Phase 1A: FIFO vs LIBR interval consistency, partial/full withdrawals, and RTGS preservation', () => {
  const accounts = [
    { id: 'A1', name: 'Victim', bank: 'B1', balance: 0 },
    { id: 'A2', name: 'Clean', bank: 'B2', balance: 0 },
    { id: 'A3', name: 'Merchant', bank: 'B3', balance: 23000 },
    { id: 'A4', name: 'Supplier', bank: 'B4', balance: 12000 },
  ];
  const txs = [
    { id: 'T1', from: 'A1', to: 'A3', amount: 5000, timestamp: '2026-11-03T10:00:00.000Z', channel: 'RTGS' },
    { id: 'T2', from: 'A2', to: 'A3', amount: 20000, timestamp: '2026-11-03T10:05:00.000Z', channel: 'UPI' },
    { id: 'T3', from: 'A3', to: 'A4', amount: 12000, timestamp: '2026-11-03T10:10:00.000Z', channel: 'RTGS' },
  ];
  // Opening A3 = 23000 - (25000 - 12000) = 10000 clean
  const res = computeProportionateInvestigation({ accountId: 'A3', accounts, transactions: txs, seedTxIds: ['T1'] });
  assertResultInvariants(res);
  assert.equal(res.accountMeta.derivedOpeningBalance, 10000);
  assert.equal(res.holdSummary.provable, 0);
  assert.equal(res.holdSummary.hold, 5000);
  assert.equal(res.policies.fifo, 3000); // 10k opening clean + 2k of 5k seed leaves 3k seed in A3
  assert.equal(res.policies.libr, 5000);
  assert.equal(res.leads[0].channel, 'RTGS');
  assert.equal(res.ledgerSteps[0].channel, 'RTGS');
});

test('Phase 1A: equal timestamps sort deterministically by ASCII idCmp and protect intraday overdrafts', () => {
  const accounts = [
    { id: 'S', name: 'Source', bank: 'B1', balance: 30000 },
    { id: 'X', name: 'Mid', bank: 'B2', balance: 15000 },
    { id: 'R', name: 'Recv', bank: 'B3', balance: 15000 },
  ];
  // Both share exact timestamp; ASCII T02 < T10 so T02 debit runs before T10 credit creating temporary -5000 overdraft
  const txsReversedInput = [
    { id: 'T10', from: 'S', to: 'X', amount: 20000, timestamp: '2026-11-04T09:00:00.000Z', channel: 'RTGS' },
    { id: 'T02', from: 'X', to: 'R', amount: 15000, timestamp: '2026-11-04T09:00:00.000Z', channel: 'UPI' },
  ];
  const st = buildProportionateLedgerState({ accounts, transactions: txsReversedInput, seedTxIds: ['T10'] });
  assertAllStepInvariants(st);
  assert.deepEqual(st.ledgerRows.map((r) => r.id), ['T02', 'T10']);

  const resX = computeProportionateInvestigation({ accountId: 'X', accounts, transactions: txsReversedInput, seedTxIds: ['T10'] });
  assertResultInvariants(resX);
  assert.equal(resX.holdSummary.provable, 15000);
  assert.equal(resX.holdSummary.hold, 15000);
  assert.equal(resX.holdSummary.contested, 0);
  assert.equal(resX.holdSummary.free, 0);
});

test('Phase 1A: resolveSeedTxIds skips empty globalTrailIds ([] / Set(0)) and falls back cleanly without hardcoded IDs', () => {
  assert.deepEqual(
    resolveSeedTxIds({
      finding: { globalTrailIds: [], evidenceTxIds: ['T010'] },
      findings: [
        { globalTrailIds: new Set(), evidenceTxIds: ['T011'] },
        { globalTrailIds: new Set(['T002', 'T001']), evidenceTxIds: ['T012'] },
      ],
    }),
    ['T001', 'T002']
  );

  assert.deepEqual(
    resolveSeedTxIds({
      finding: { globalTrailIds: new Set(), evidenceTxIds: [] },
      findings: [{ globalTrailIds: [], evidenceTxIds: ['T099', 'T005'] }],
    }),
    ['T005', 'T099']
  );

  // Scoped to active case only ignores globalTrailIds
  assert.deepEqual(
    resolveSeedTxIds({
      finding: { globalTrailIds: ['T001', 'T002'], evidenceTxIds: ['T002'] },
      scope: 'case',
    }),
    ['T002']
  );
});

test('Phase 1A: filters pending/rejected/self/invalid records, ignores unknown accounts safely, and preserves input immutability', () => {
  const accounts = [
    Object.freeze({ id: 'A1', name: 'Sender', bank: 'B1', balance: 5000 }),
    Object.freeze({ id: 'A2', name: 'Receiver', bank: 'B2', balance: 5000 }),
  ];
  const txs = [
    Object.freeze({ id: 'T1', from: 'A1', to: 'A2', amount: 1000, timestamp: '2026-11-05T10:00:00.000Z', channel: 'UPI', status: 'settled' }),
    Object.freeze({ id: 'T2', from: 'A1', to: 'A2', amount: 9000, timestamp: '2026-11-05T10:01:00.000Z', channel: 'UPI', status: 'pending' }),
    Object.freeze({ id: 'T3', from: 'A1', to: 'A2', amount: 9000, timestamp: '2026-11-05T10:02:00.000Z', channel: 'UPI', status: 'rejected' }),
    Object.freeze({ id: 'T4', from: 'A1', to: 'A1', amount: 3000, timestamp: '2026-11-05T10:03:00.000Z', channel: 'UPI', status: 'settled' }),
    Object.freeze({ id: 'T5', from: 'A1', to: 'A2', amount: -100, timestamp: '2026-11-05T10:04:00.000Z', channel: 'UPI', status: 'settled' }),
    Object.freeze({ id: 'T6', from: 'A1', to: 'A2', amount: 500, timestamp: 'not-a-date', channel: 'UPI', status: 'settled' }),
    null,
  ];
  Object.freeze(accounts);
  Object.freeze(txs);

  const beforeAccounts = JSON.stringify(accounts);
  const beforeTxs = JSON.stringify(txs);

  const res1 = computeProportionateInvestigation({
    accountId: 'A2',
    accounts,
    transactions: txs,
    seedTxIds: ['T1', 'T2', null, 'MISSING'],
  });
  const res2 = computeProportionateInvestigation({
    accountId: 'A2',
    accounts,
    transactions: txs,
    seedTxIds: ['T1', 'T2', null, 'MISSING'],
  });

  assert.equal(JSON.stringify(accounts), beforeAccounts);
  assert.equal(JSON.stringify(txs), beforeTxs);
  assert.deepEqual(res1, res2);
  assert.equal(res1.ledgerSteps.length, 1);
  assert.equal(res1.holdSummary.hold, 1000);
  assert.equal(res1.holdSummary.free, 4000);
  assert.match(res1.defaultNotice, /SIMULATED – no real money/);

  // Direct notice helper check with zero held & missing account fallback
  const unknownRes = computeProportionateInvestigation({
    accountId: 'NO_SUCH_ACC',
    accounts,
    transactions: txs,
    seedTxIds: ['T1'],
  });
  assert.equal(unknownRes.holdSummary.hold, 0);
  assert.equal(unknownRes.holdSummary.balance, 0);
  const zeroNotice = buildProportionateNotice({ name: 'Test User', bank: 'Test Bank' }, { hold: 0, free: 5000, balance: 5000 }, []);
  assert.match(zeroNotice, /Held amount: ₹0/);
  assert.match(zeroNotice, /SIMULATED – no real money/);
});

test('Phase C regression: resolveSeedTxIds combines all applicable Baseline + PayDemo global collections without stopping at the first, keeps Active Case isolated, and fixes PD-neha@hdfc downstream hold', () => {
  // 1. Direct resolveSeedTxIds: both Baseline and PayDemo globalTrailIds included, deduplicated, sorted deterministically
  const combinedSeeds = resolveSeedTxIds({
    finding: null,
    findings: [
      { caseId: 'CASE-01', externalSource: null, globalTrailIds: new Set(['T002', 'T001']), evidenceTxIds: ['T099'] },
      { caseId: 'CASE-EMPTY', externalSource: null, globalTrailIds: [], evidenceTxIds: ['T098'] },
      { caseId: 'PD-CASE-01', externalSource: 'PAYDEMO', globalTrailIds: new Set(['PD-TXN2', 'PD-TXN1', 'T001']), evidenceTxIds: ['PD-EV'] },
    ],
    scope: 'global',
  });
  assert.deepEqual(combinedSeeds, ['PD-TXN1', 'PD-TXN2', 'T001', 'T002']);

  // Empty globalTrailIds everywhere falls back deterministically without duplicates
  assert.deepEqual(
    resolveSeedTxIds({
      finding: null,
      findings: [
        { globalTrailIds: [], evidenceTxIds: ['T010', 'T002'] },
        { globalTrailIds: new Set(), evidenceTxIds: ['PD-T1', 'T002'] },
      ],
      scope: 'global',
    }),
    ['PD-T1', 'T002', 'T010']
  );

  // Active Case Trail stays strictly isolated to the selected finding and never leaks unrelated findings
  assert.deepEqual(
    resolveSeedTxIds({
      finding: { caseId: 'CASE-02', globalTrailIds: ['T001', 'T002'], evidenceTxIds: [] },
      findings: [{ caseId: 'CASE-01', globalTrailIds: ['T001'], evidenceTxIds: ['T099'] }],
      scope: 'case',
    }),
    []
  );

  // 2. Exact PD-neha@hdfc reproduction alongside full baseline data.json findings
  const pdUsers = [
    { id: 'PD-anita@sbi', accountId: 'PD-anita@sbi', name: 'Anita (anita@sbi)', bank: 'State Bank', balance: 50000 },
    { id: 'PD-priya@hdfc', accountId: 'PD-priya@hdfc', name: 'Priya (priya@hdfc)', bank: 'HDFC Bank', balance: 0 },
    { id: 'PD-ravi@canara', accountId: 'PD-ravi@canara', name: 'Ravi (ravi@canara)', bank: 'Canara Bank', balance: 0 },
    { id: 'PD-neha@hdfc', accountId: 'PD-neha@hdfc', name: 'Neha Downstream (neha@hdfc)', bank: 'HDFC Bank', balance: 50000 },
    { id: 'PD-unrelated@icici', accountId: 'PD-unrelated@icici', name: 'Unrelated PD', bank: 'ICICI Bank', balance: 10000 },
  ];
  const pdTxs = [
    { id: 'PD-CYC1', from: 'PD-anita@sbi', to: 'PD-priya@hdfc', amount: 100000, timestamp: '2026-12-12T06:00:00Z', status: 'settled', channel: 'UPI' },
    { id: 'PD-CYC2', from: 'PD-priya@hdfc', to: 'PD-ravi@canara', amount: 100000, timestamp: '2026-12-12T06:05:00Z', status: 'settled', channel: 'UPI' },
    { id: 'PD-CYC3', from: 'PD-ravi@canara', to: 'PD-anita@sbi', amount: 100000, timestamp: '2026-12-12T06:10:00Z', status: 'settled', channel: 'UPI' },
    { id: 'PD-HOP4', from: 'PD-anita@sbi', to: 'PD-neha@hdfc', amount: 50000, timestamp: '2026-12-12T06:15:00Z', status: 'settled', channel: 'UPI' },
    { id: 'PD-UNREL1', from: 'PD-unrelated@icici', to: 'PD-unrelated2@sbi', amount: 5000, timestamp: '2026-12-12T06:20:00Z', status: 'settled', channel: 'UPI' },
  ];

  const baselineFindings = runBackendDetectionEngine(baselineData.accounts, baselineData.transactions);
  const pdFindings = runBackendDetectionEngine(pdUsers, pdTxs).map((f) => ({
    ...f,
    caseId: `PD-${f.caseId}`,
    externalSource: 'PAYDEMO',
  }));
  const combinedFindings = [...baselineFindings, ...pdFindings];
  const combinedAccounts = [...baselineData.accounts, ...pdUsers];
  const combinedTxs = [...baselineData.transactions, ...pdTxs];

  // Downstream PD-neha@hdfc has no direct finding, yet Global scope must discover PD-CASE-01 seeds -> ₹50,000 hold
  const nehaCombined = computeProportionateInvestigation({
    accountId: 'PD-neha@hdfc',
    accounts: combinedAccounts,
    transactions: combinedTxs,
    finding: null,
    findings: combinedFindings,
    scope: 'global',
  });
  assertResultInvariants(nehaCombined);
  assert.deepEqual(nehaCombined.seedTxIds, ['PD-CYC1', 'PD-CYC2', 'PD-CYC3']);
  assert.equal(nehaCombined.holdSummary.provable, 50000);
  assert.equal(nehaCombined.holdSummary.hold, 50000);
  assert.equal(nehaCombined.holdSummary.free, 0);

  // Disconnected clean PD account must NOT absorb unrelated Baseline or unrelated PayDemo seeds
  const unrelPd = computeProportionateInvestigation({
    accountId: 'PD-unrelated@icici',
    accounts: combinedAccounts,
    transactions: combinedTxs,
    finding: null,
    findings: combinedFindings,
    scope: 'global',
  });
  assert.deepEqual(unrelPd.seedTxIds, []);
  assert.equal(unrelPd.holdSummary.hold, 0);

  // Explicit seedTxIds override remains exact
  const explicitOverride = computeProportionateInvestigation({
    accountId: 'PD-neha@hdfc',
    accounts: combinedAccounts,
    transactions: combinedTxs,
    findings: combinedFindings,
    seedTxIds: ['PD-HOP4'],
    scope: 'global',
  });
  assert.deepEqual(explicitOverride.seedTxIds, ['PD-HOP4']);
  assert.equal(explicitOverride.holdSummary.hold, 50000);

  // Baseline A05 and A19 remain 100% invariant when combinedFindings include PayDemo cases
  const a19BaselineOnly = computeProportionateInvestigation({
    accountId: 'A19',
    accounts: baselineData.accounts,
    transactions: baselineData.transactions,
    findings: baselineFindings,
    scope: 'global',
  });
  const a19Combined = computeProportionateInvestigation({
    accountId: 'A19',
    accounts: combinedAccounts,
    transactions: combinedTxs,
    findings: combinedFindings,
    scope: 'global',
  });
  assert.deepEqual(a19Combined.seedTxIds, a19BaselineOnly.seedTxIds);
  assert.deepEqual(a19Combined.holdSummary, a19BaselineOnly.holdSummary);
});

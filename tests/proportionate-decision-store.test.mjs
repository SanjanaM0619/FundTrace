import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { detect } from '../src/detect.js';
import { createBankStore } from '../src/bankStore.js';
import {
  buildProportionateNotice,
  computeProportionateInvestigation
} from '../src/integration/proportionateAdapter.js';
import {
  ADVISORY_DECISION_CATEGORY,
  PROPORTIONATE_DECISION_SCHEMA_VERSION,
  PROPORTIONATE_DECISION_STORAGE_KEY,
  VALID_DECISION_ACTIONS,
  createProportionateDecisionStore,
  validateDecisionRecord
} from '../src/integration/proportionateDecisionStore.js';

const baseData = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url), 'utf8'));

function createMemoryStorage(initialEntries = {}) {
  const map = new Map(Object.entries(initialEntries));
  let setItemCount = 0;
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      setItemCount += 1;
      map.set(key, String(value));
    },
    removeItem: (key) => map.delete(key),
    getSetItemCallCount: () => setItemCount,
    keys: () => Array.from(map.keys()),
    snapshot: () => Object.fromEntries(map.entries())
  };
}

test('Case 1 & 2: saves a valid decision and retrieves it with advisory metadata and schema version', () => {
  const storage = createMemoryStorage();
  const store = createProportionateDecisionStore({
    storage,
    clock: () => Date.UTC(2026, 11, 12, 5, 0, 0)
  });

  const saved = store.saveDecision({
    accountId: 'A05',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 185000,
    provable: 120000,
    balance: 200000,
    evidenceTxIds: ['T001', 'T002'],
    reason: 'Hold confirmed per multi-hop LIBR envelope.'
  });

  assert.equal(saved.ok, true);
  assert.equal(saved.persisted, true);
  assert.equal(saved.code, 'OK');
  assert.equal(saved.error, null);
  assert.equal(saved.decision.schemaVersion, PROPORTIONATE_DECISION_SCHEMA_VERSION);
  assert.equal(saved.decision.category, ADVISORY_DECISION_CATEGORY);
  assert.equal(saved.decision.advisoryOnly, true);
  assert.equal(saved.decision.enforcesFreeze, false);
  assert.equal(saved.decision.accountId, 'A05');
  assert.equal(saved.decision.decisionKind, 'PROPORTIONATE_HOLD_CONFIRMED');
  assert.equal(saved.decision.hold, 185000);
  assert.equal(saved.decision.provable, 120000);
  assert.equal(saved.decision.contested, 65000);
  assert.equal(saved.decision.free, 15000);
  assert.equal(saved.decision.actor, 'INVESTIGATOR');
  assert.match(saved.decision.decisionId, /^PDEC-\d{4}$/);

  const customActorSave = store.saveDecision({
    accountId: 'A05',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 185000,
    provable: 120000,
    balance: 200000,
    evidenceTxIds: ['T001'],
    actor: 'ANALYST-42'
  });
  assert.equal(customActorSave.ok, true);
  assert.equal(customActorSave.decision.actor, 'ANALYST-42');

  const all = store.getAllDecisions();
  assert.equal(all.length, 2);
  assert.deepEqual(all[0], saved.decision);
  assert.deepEqual(all[1], customActorSave.decision);
});

test('Case 3: retrieves decisions filtered by accountId and handles empty accounts gracefully', () => {
  const storage = createMemoryStorage();
  const store = createProportionateDecisionStore({ storage });

  store.saveDecision({
    accountId: 'A05',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 5000,
    provable: 5000,
    balance: 10000,
    evidenceTxIds: ['T001']
  });
  store.saveDecision({
    accountId: 'A19',
    decisionKind: 'LOWER_HOLD_TO_PROVABLE',
    hold: 2500,
    provable: 2500,
    balance: 10000,
    evidenceTxIds: ['T002'],
    reason: 'Downstream overlap lowered to worst-case provable.'
  });

  const a05 = store.getDecisionsForAccount('A05');
  const a19 = store.getDecisionsForAccount('A19');
  const missing = store.getDecisionsForAccount('A99');
  const invalid = store.getDecisionsForAccount('   ');

  assert.equal(a05.length, 1);
  assert.equal(a05[0].accountId, 'A05');
  assert.equal(a19.length, 1);
  assert.equal(a19[0].accountId, 'A19');
  assert.deepEqual(missing, []);
  assert.deepEqual(invalid, []);
});

test('Case 4 & 5: preserves multiple decisions for same account in chronological order without overwriting', () => {
  const storage = createMemoryStorage();
  const fixedClock = () => Date.UTC(2026, 11, 12, 6, 0, 0);
  const store = createProportionateDecisionStore({ storage, clock: fixedClock });

  const r1 = store.saveDecision({
    accountId: 'A07',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 40000,
    provable: 10000,
    balance: 50000,
    evidenceTxIds: ['T010'],
    reason: 'Initial confirmation.'
  });
  const r2 = store.saveDecision({
    accountId: 'A07',
    decisionKind: 'LOWER_HOLD_TO_PROVABLE',
    hold: 10000,
    provable: 10000,
    balance: 50000,
    evidenceTxIds: ['T010', 'T011'],
    reason: 'Updated after reviewing commingled clean salary deposit.'
  });
  const r3 = store.saveDecision({
    accountId: 'A07',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 40000,
    provable: 10000,
    balance: 50000,
    evidenceTxIds: ['T010'],
    createdAt: '2026-12-12T05:30:00.000Z',
    reason: 'Earlier backfilled review note.'
  });

  assert.equal(r1.ok && r2.ok && r3.ok, true);
  assert.notEqual(r1.decision.decisionId, r2.decision.decisionId);
  assert.ok(Date.parse(r2.decision.createdAt) > Date.parse(r1.decision.createdAt));

  const history = store.getDecisionsForAccount('A07');
  assert.equal(history.length, 3);
  assert.deepEqual(
    history.map((d) => d.decisionId),
    [r3.decision.decisionId, r1.decision.decisionId, r2.decision.decisionId]
  );
  assert.equal(history[1].hold, 40000);
  assert.equal(history[2].hold, 10000);
});

test('Case 6: preserves evidence transaction IDs uniquely without altering order', () => {
  const storage = createMemoryStorage();
  const store = createProportionateDecisionStore({ storage });

  const res = store.saveDecision({
    accountId: 'A14',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 12000,
    provable: 8000,
    balance: 15000,
    evidenceTxIds: ['T022', 'T023', 'T022', ' T024 ']
  });

  assert.equal(res.ok, true);
  assert.deepEqual(res.decision.evidenceTxIds, ['T022', 'T023', 'T024']);
  assert.deepEqual(store.getDecisionsForAccount('A14')[0].evidenceTxIds, ['T022', 'T023', 'T024']);
});

test('Case 7: rejects invalid decision records safely with clear validation errors', () => {
  const storage = createMemoryStorage();
  const store = createProportionateDecisionStore({ storage });

  const invalidCases = [
    null,
    [],
    {
      accountId: '',
      decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
      hold: 100,
      provable: 50,
      evidenceTxIds: ['T001']
    },
    {
      accountId: 'A01',
      decisionKind: 'FREEZE_FOREVER',
      hold: 100,
      provable: 50,
      evidenceTxIds: ['T001']
    },
    {
      accountId: 'A01',
      decisionKind: 'LOWER_HOLD_TO_PROVABLE',
      hold: 50,
      provable: 50,
      evidenceTxIds: ['T001'],
      reason: '   '
    },
    {
      accountId: 'A01',
      decisionKind: 'ADVISORY_FULL_HOLD_OVERRIDE',
      hold: 500,
      provable: 50,
      balance: 500,
      evidenceTxIds: ['T001']
    },
    {
      accountId: 'A01',
      decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
      hold: 40,
      provable: 50,
      evidenceTxIds: ['T001']
    },
    {
      accountId: 'A01',
      decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
      hold: 600,
      provable: 50,
      balance: 500,
      evidenceTxIds: ['T001']
    },
    {
      accountId: 'A01',
      decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
      hold: 100,
      provable: 50,
      evidenceTxIds: ['T001', '']
    },
    {
      accountId: 'A01',
      decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
      hold: 100,
      provable: 50,
      evidenceTxIds: ['T001'],
      createdAt: 'not-a-timestamp'
    },
    {
      accountId: 'A01',
      decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
      hold: 100,
      provable: 50,
      evidenceTxIds: ['T001'],
      advisoryOnly: false
    }
  ];

  for (const payload of invalidCases) {
    const check = validateDecisionRecord(payload);
    assert.equal(check.valid, false);
    assert.ok(check.errors.length > 0);

    const result = store.saveDecision(payload);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'VALIDATION_ERROR');
    assert.equal(result.decision, null);
  }

  assert.equal(store.getAllDecisions().length, 0);
});

test('Case 8: protects raw corrupted, invalid-schema, and partial storage payloads from overwrite', () => {
  const emptyStore = createProportionateDecisionStore({ storage: createMemoryStorage() });
  assert.deepEqual(emptyStore.getAllDecisions(), []);
  assert.equal(emptyStore.getStorageStatus().recoveryRequired, false);

  const rawCorruptJson = '{not valid json';
  const corruptJsonStorage = createMemoryStorage({
    [PROPORTIONATE_DECISION_STORAGE_KEY]: rawCorruptJson,
    unrelated_key: 'keep-intact'
  });
  const corruptStore = createProportionateDecisionStore({ storage: corruptJsonStorage });
  assert.deepEqual(corruptStore.getAllDecisions(), []);
  assert.equal(corruptStore.getStorageStatus().lastError?.code, 'CORRUPT_STORAGE_JSON');
  assert.equal(corruptStore.getStorageStatus().recoveryRequired, true);

  const corruptSave = corruptStore.saveDecision({
    accountId: 'A05',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 1000,
    provable: 500,
    balance: 2000,
    evidenceTxIds: ['T001']
  });
  assert.equal(corruptSave.ok, false);
  assert.equal(corruptSave.persisted, false);
  assert.equal(corruptSave.code, 'STORAGE_RECOVERY_REQUIRED');
  assert.equal(corruptJsonStorage.getSetItemCallCount(), 0);
  assert.equal(corruptJsonStorage.getItem(PROPORTIONATE_DECISION_STORAGE_KEY), rawCorruptJson);
  assert.equal(corruptJsonStorage.getItem('unrelated_key'), 'keep-intact');

  const rawBadSchema = JSON.stringify({ schemaVersion: 99, decisions: [] });
  const badSchemaStorage = createMemoryStorage({
    [PROPORTIONATE_DECISION_STORAGE_KEY]: rawBadSchema
  });
  const badSchemaStore = createProportionateDecisionStore({ storage: badSchemaStorage });
  assert.deepEqual(badSchemaStore.getAllDecisions(), []);
  assert.equal(badSchemaStore.getStorageStatus().lastError?.code, 'INVALID_STORAGE_SCHEMA');
  assert.equal(badSchemaStore.getStorageStatus().recoveryRequired, true);

  const badSchemaSave = badSchemaStore.saveDecision({
    accountId: 'A05',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 1000,
    provable: 500,
    balance: 2000,
    evidenceTxIds: ['T001']
  });
  assert.equal(badSchemaSave.ok, false);
  assert.equal(badSchemaSave.code, 'STORAGE_RECOVERY_REQUIRED');
  assert.equal(badSchemaStorage.getSetItemCallCount(), 0);
  assert.equal(badSchemaStorage.getItem(PROPORTIONATE_DECISION_STORAGE_KEY), rawBadSchema);

  const rawPartial = JSON.stringify({
    schemaVersion: PROPORTIONATE_DECISION_SCHEMA_VERSION,
    decisions: [
      { bad: 'entry' },
      {
        decisionId: 'PDEC-0001',
        seq: 1,
        accountId: 'A05',
        decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
        hold: 1000,
        provable: 500,
        balance: 2000,
        evidenceTxIds: ['T001'],
        createdAt: '2026-12-12T04:00:00.000Z'
      }
    ]
  });
  const partialStorage = createMemoryStorage({
    [PROPORTIONATE_DECISION_STORAGE_KEY]: rawPartial
  });
  const partialStore = createProportionateDecisionStore({ storage: partialStorage });
  assert.equal(partialStore.getAllDecisions().length, 1);
  assert.equal(partialStore.getAllDecisions()[0].decisionId, 'PDEC-0001');
  assert.equal(partialStore.getStorageStatus().lastError?.code, 'PARTIAL_CORRUPT_RECORDS_SKIPPED');
  assert.equal(partialStore.getStorageStatus().recoveryRequired, true);

  // Attempting to save must refuse overwrite and keep rawPartial intact
  const partialSave = partialStore.saveDecision({
    accountId: 'A05',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 2000,
    provable: 1000,
    balance: 5000,
    evidenceTxIds: ['T002']
  });
  assert.equal(partialSave.ok, false);
  assert.equal(partialSave.code, 'STORAGE_RECOVERY_REQUIRED');
  assert.equal(partialStorage.getSetItemCallCount(), 0);
  assert.equal(partialStorage.getItem(PROPORTIONATE_DECISION_STORAGE_KEY), rawPartial);
  assert.equal(partialStore.getAllDecisions().length, 1);
});

test('Case 9: handles unavailable (null), read-error, and write-error storage safely without unsafe overwrites', () => {
  const memoryFallbackStore = createProportionateDecisionStore({ storage: null });
  assert.equal(memoryFallbackStore.getStorageStatus().storageAvailable, false);

  const savedInMem = memoryFallbackStore.saveDecision({
    accountId: 'A03',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 3000,
    provable: 1000,
    balance: 5000,
    evidenceTxIds: ['T005']
  });
  assert.equal(savedInMem.ok, true);
  assert.equal(savedInMem.persisted, false);
  assert.equal(savedInMem.code, 'STORAGE_UNAVAILABLE');
  assert.equal(memoryFallbackStore.getAllDecisions().length, 1);

  let writeCallsOnReadFail = 0;
  const readFailingStorage = {
    getItem: () => {
      throw new Error('SecurityError: storage blocked');
    },
    setItem: () => {
      writeCallsOnReadFail += 1;
      throw new Error('Should not attempt write after read failure');
    }
  };
  const readFailStore = createProportionateDecisionStore({ storage: readFailingStorage });
  assert.deepEqual(readFailStore.getAllDecisions(), []);
  assert.equal(readFailStore.getStorageStatus().lastError?.code, 'STORAGE_READ_ERROR');
  assert.equal(readFailStore.getStorageStatus().recoveryRequired, true);

  const blockedSave = readFailStore.saveDecision({
    accountId: 'A03',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 3000,
    provable: 1000,
    balance: 5000,
    evidenceTxIds: ['T005']
  });
  assert.equal(blockedSave.ok, false);
  assert.equal(blockedSave.persisted, false);
  assert.equal(blockedSave.code, 'STORAGE_RECOVERY_REQUIRED');
  assert.equal(writeCallsOnReadFail, 0);
  assert.equal(readFailStore.getAllDecisions().length, 0);

  const writeFailingStorage = {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError: storage full');
    }
  };
  const writeFailStore = createProportionateDecisionStore({ storage: writeFailingStorage });
  const writeFail = writeFailStore.saveDecision({
    accountId: 'A03',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 3000,
    provable: 1000,
    balance: 5000,
    evidenceTxIds: ['T005']
  });
  assert.equal(writeFail.ok, false);
  assert.equal(writeFail.persisted, false);
  assert.equal(writeFail.code, 'STORAGE_WRITE_ERROR');
  assert.match(writeFail.error, /QuotaExceededError/);
  assert.equal(writeFailStore.getAllDecisions().length, 0);
});

test('Case 10: returned records and mutated inputs cannot alter stored decision history', () => {
  const storage = createMemoryStorage();
  const store = createProportionateDecisionStore({ storage });

  const inputPayload = {
    accountId: 'A05',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 5000,
    provable: 2000,
    balance: 10000,
    evidenceTxIds: ['T001', 'T002'],
    notice: { summary: 'Original summary' }
  };

  const saved = store.saveDecision(inputPayload);
  inputPayload.evidenceTxIds.push('T999');
  inputPayload.notice.summary = 'MUTATED_INPUT';
  saved.decision.hold = 0;
  saved.decision.evidenceTxIds.push('T888');

  const all = store.getAllDecisions();
  all[0].accountId = 'HACKED';
  all[0].generatedNotice.summary = 'MUTATED_RETURNED';

  const byAccount = store.getDecisionsForAccount('A05');
  assert.equal(byAccount.length, 1);
  assert.equal(byAccount[0].hold, 5000);
  assert.deepEqual(byAccount[0].evidenceTxIds, ['T001', 'T002']);
  assert.equal(byAccount[0].generatedNotice.summary, 'Original summary');
});

test('Case 11: persists decisions across store reinitialization (simulated page reload)', () => {
  const sharedStorage = createMemoryStorage();

  const storeBeforeRefresh = createProportionateDecisionStore({ storage: sharedStorage });
  const d1 = storeBeforeRefresh.saveDecision({
    accountId: 'A05',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 25000,
    provable: 15000,
    balance: 30000,
    evidenceTxIds: ['T001', 'T003']
  });

  const storeAfterRefresh = createProportionateDecisionStore({ storage: sharedStorage });
  const reloaded = storeAfterRefresh.getDecisionsForAccount('A05');
  assert.equal(reloaded.length, 1);
  assert.deepEqual(reloaded[0], d1.decision);

  const d2 = storeAfterRefresh.saveDecision({
    accountId: 'A05',
    decisionKind: 'LOWER_HOLD_TO_PROVABLE',
    hold: 15000,
    provable: 15000,
    balance: 30000,
    evidenceTxIds: ['T001', 'T003'],
    reason: 'Post-refresh investigative review.'
  });
  assert.equal(d2.ok, true);
  assert.notEqual(d2.decision.decisionId, d1.decision.decisionId);
  assert.equal(storeAfterRefresh.getDecisionsForAccount('A05').length, 2);
});

test('Case 12: unrelated localStorage keys remain intact and untouched', () => {
  const storage = createMemoryStorage({
    f4_fund_trail_bank_store_v2: '{"sentinel":"bank-store-intact"}',
    unrelated_ui_pref: 'dark-mode'
  });

  const store = createProportionateDecisionStore({ storage });
  store.saveDecision({
    accountId: 'A02',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 1000,
    provable: 500,
    balance: 5000,
    evidenceTxIds: ['T001']
  });

  assert.equal(storage.getItem('f4_fund_trail_bank_store_v2'), '{"sentinel":"bank-store-intact"}');
  assert.equal(storage.getItem('unrelated_ui_pref'), 'dark-mode');
  assert.ok(storage.getItem(PROPORTIONATE_DECISION_STORAGE_KEY));
});

test('Case 13: saving advisory decisions never triggers or modifies freeze state or transfers', () => {
  const sharedStorage = createMemoryStorage();
  const bStore = createBankStore({
    storage: sharedStorage,
    storageKey: 'f4_fund_trail_bank_store_v2',
    enableBroadcast: false
  });
  const dStore = createProportionateDecisionStore({ storage: sharedStorage });

  const beforeState = bStore.getState();

  for (const action of VALID_DECISION_ACTIONS) {
    const a01Balance = beforeState.accounts.find((a) => a.id === 'A01').balance;
    const targetHold =
      action === 'ADVISORY_FULL_HOLD_OVERRIDE'
        ? a01Balance
        : action === 'LOWER_HOLD_TO_PROVABLE'
          ? 500
          : 1000;
    const res = dStore.saveDecision({
      accountId: 'A01',
      decisionKind: action,
      hold: targetHold,
      recommendedHold: 1000,
      provable: 500,
      balance: a01Balance,
      evidenceTxIds: ['T001'],
      reason: 'Advisory compliance check only.'
    });
    assert.equal(res.ok, true);
    assert.equal(res.decision.advisoryOnly, true);
    assert.equal(res.decision.enforcesFreeze, false);
  }

  const afterState = bStore.getState();
  assert.deepEqual(afterState.frozenAccounts, beforeState.frozenAccounts);
  assert.deepEqual(afterState.simulatedHolds, beforeState.simulatedHolds);
  assert.deepEqual(afterState.notices, beforeState.notices);
  assert.deepEqual(afterState.transactions, beforeState.transactions);
  assert.equal(
    afterState.accounts.find((a) => a.id === 'A01').status,
    beforeState.accounts.find((a) => a.id === 'A01').status
  );

  // Regular transfer from A01 remains unaffected by advisory proportionate records
  const transferRes = bStore.submitTransfer({
    from: 'A01',
    to: 'A02',
    amount: 500,
    channel: 'UPI'
  });
  assert.equal(transferRes.ok, true);
});

test('Case 14: integrates cleanly with Phase 1A proportionateAdapter outputs on data.json', () => {
  const storage = createMemoryStorage();
  const store = createProportionateDecisionStore({ storage });

  const detection = detect(baseData);
  const investigation = computeProportionateInvestigation({
    accountId: 'A05',
    transactions: baseData.transactions,
    findings: detection.findings,
    accounts: baseData.accounts
  });

  const notice = buildProportionateNotice({
    accountMeta: investigation.accountMeta,
    holdSummary: {
      ...investigation.holdSummary,
      hold: investigation.holdSummary.provable,
      free: Math.max(0, investigation.holdSummary.balance - investigation.holdSummary.provable)
    },
    involvedTxIds: investigation.seedTxIds
  });

  const saved = store.saveDecision({
    accountId: investigation.accountId,
    decisionKind: 'LOWER_HOLD_TO_PROVABLE',
    hold: investigation.holdSummary.provable,
    investigation,
    reason: 'Contested funds released after salary provenance check.',
    actor: 'INV-DEMO-01',
    notice
  });

  assert.equal(saved.ok, true);
  assert.equal(saved.decision.accountId, 'A05');
  assert.equal(saved.decision.provable, investigation.holdSummary.provable);
  assert.equal(saved.decision.recommendedHold, investigation.holdSummary.hold);
  assert.equal(saved.decision.hold, investigation.holdSummary.provable);
  assert.deepEqual(saved.decision.evidenceTxIds, investigation.seedTxIds);
  assert.equal(saved.decision.investigationSnapshot.holdSummary.hold, investigation.holdSummary.hold);
  assert.match(saved.decision.generatedNotice, /SIMULATED/i);

  // Mismatched accountId vs investigation.accountId must be rejected
  const mismatch = store.saveDecision({
    accountId: 'A06',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    investigation
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, 'VALIDATION_ERROR');
});

test('Regression 1: LOWER_HOLD_TO_PROVABLE requires exact equality with provable and rejects higher/lower holds', () => {
  const store = createProportionateDecisionStore({ storage: createMemoryStorage() });

  const exactOk = store.saveDecision({
    accountId: 'A05',
    decisionKind: 'LOWER_HOLD_TO_PROVABLE',
    hold: 1200.554,
    provable: 1200.551,
    recommendedHold: 5000,
    balance: 10000,
    evidenceTxIds: ['T001'],
    reason: 'Both round to 1200.55 under standard currency precision.'
  });
  assert.equal(exactOk.ok, true);
  assert.equal(exactOk.decision.hold, 1200.55);
  assert.equal(exactOk.decision.provable, 1200.55);
  assert.equal(exactOk.decision.contested, 0);

  const tooHigh = store.saveDecision({
    accountId: 'A05',
    decisionKind: 'LOWER_HOLD_TO_PROVABLE',
    hold: 2500,
    provable: 1200,
    recommendedHold: 5000,
    balance: 10000,
    evidenceTxIds: ['T001'],
    reason: 'Partial intermediate hold should be rejected.'
  });
  assert.equal(tooHigh.ok, false);
  assert.equal(tooHigh.code, 'VALIDATION_ERROR');

  const tooLow = store.saveDecision({
    accountId: 'A05',
    decisionKind: 'LOWER_HOLD_TO_PROVABLE',
    hold: 900,
    provable: 1200,
    recommendedHold: 5000,
    balance: 10000,
    evidenceTxIds: ['T001'],
    reason: 'Below provable hold should be rejected.'
  });
  assert.equal(tooLow.ok, false);
  assert.equal(tooLow.code, 'VALIDATION_ERROR');
});

test('Regression 2: enforces strict financial consistency and rejects inconsistent contested/free/recommendedHold values', () => {
  const store = createProportionateDecisionStore({ storage: createMemoryStorage() });

  const valid = store.saveDecision({
    accountId: 'A07',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 6000,
    recommendedHold: 6000,
    provable: 2500,
    contested: 3500,
    free: 4000,
    balance: 10000,
    evidenceTxIds: ['T010']
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.decision.contested, 3500);
  assert.equal(valid.decision.free, 4000);

  const badContested = store.saveDecision({
    accountId: 'A07',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 6000,
    provable: 2500,
    contested: 3000,
    balance: 10000,
    evidenceTxIds: ['T010']
  });
  assert.equal(badContested.ok, false);

  const badFree = store.saveDecision({
    accountId: 'A07',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 6000,
    provable: 2500,
    free: 9000,
    balance: 10000,
    evidenceTxIds: ['T010']
  });
  assert.equal(badFree.ok, false);

  const badConfirmVsRec = store.saveDecision({
    accountId: 'A07',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 5000,
    recommendedHold: 6000,
    provable: 2500,
    balance: 10000,
    evidenceTxIds: ['T010']
  });
  assert.equal(badConfirmVsRec.ok, false);

  const badFullOverride = store.saveDecision({
    accountId: 'A07',
    decisionKind: 'ADVISORY_FULL_HOLD_OVERRIDE',
    hold: 8000,
    recommendedHold: 6000,
    provable: 2500,
    balance: 10000,
    evidenceTxIds: ['T010'],
    reason: 'Must equal full positive balance.'
  });
  assert.equal(badFullOverride.ok, false);
});

test('Regression 3: preserves A26 negative-balance handling cleanly', () => {
  const detection = detect(baseData);
  const a26Inv = computeProportionateInvestigation({
    accountId: 'A26',
    transactions: baseData.transactions,
    findings: detection.findings,
    accounts: baseData.accounts
  });

  const store = createProportionateDecisionStore({ storage: createMemoryStorage() });
  const savedA26 = store.saveDecision({
    accountId: 'A26',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    investigation: a26Inv
  });

  assert.equal(savedA26.ok, true);
  assert.ok(a26Inv.holdSummary.hold <= Math.max(0, a26Inv.holdSummary.balance));
  assert.equal(savedA26.decision.contested, Math.max(0, savedA26.decision.hold - savedA26.decision.provable));
  assert.equal(
    savedA26.decision.free,
    Math.max(0, Math.max(0, savedA26.decision.balance) - savedA26.decision.hold)
  );

  // Explicit negative balance edge case (strict deficit: positive equity is 0)
  const strictDeficitOk = store.saveDecision({
    accountId: 'A26',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 0,
    provable: 0,
    contested: 0,
    free: 0,
    balance: -30000,
    evidenceTxIds: ['T043']
  });
  assert.equal(strictDeficitOk.ok, true);
  assert.equal(strictDeficitOk.decision.balance, -30000);
  assert.equal(strictDeficitOk.decision.free, 0);

  const deficitHoldInvalid = store.saveDecision({
    accountId: 'A26',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 500,
    provable: 0,
    balance: -30000,
    evidenceTxIds: ['T043']
  });
  assert.equal(deficitHoldInvalid.ok, false);
});

test('Regression 4: tightens ISO-8601 timestamp validation and malformed account/investigation identity checks', () => {
  const store = createProportionateDecisionStore({ storage: createMemoryStorage() });

  const invalidTimestamps = [
    '2026-12-12',
    'Dec 12, 2026',
    '12/12/2026',
    '2026-02-30T00:00:00Z',
    '2026-13-01T00:00:00Z',
    ' 2026-12-12T05:30:00.000Z '
  ];
  for (const createdAt of invalidTimestamps) {
    const res = store.saveDecision({
      accountId: 'A05',
      decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
      hold: 1000,
      provable: 500,
      balance: 2000,
      evidenceTxIds: ['T001'],
      createdAt
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'VALIDATION_ERROR');
  }

  const offsetIso = store.saveDecision({
    accountId: 'A05',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 1000,
    provable: 500,
    balance: 2000,
    evidenceTxIds: ['T001'],
    createdAt: '2026-12-12T11:00:00+05:30'
  });
  assert.equal(offsetIso.ok, true);
  assert.equal(offsetIso.decision.createdAt, '2026-12-12T05:30:00.000Z');

  // Malformed accountId or investigation identity must be rejected cleanly
  for (const badAccountId of [' A05 ', 'A 05', 123, null]) {
    assert.equal(
      validateDecisionRecord({
        accountId: badAccountId,
        decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
        hold: 1000,
        provable: 500,
        balance: 2000,
        evidenceTxIds: ['T001']
      }).valid,
      false
    );
  }

  for (const badInvAccountId of [123, null, '', '   ', ' A05 ', 'A99']) {
    assert.equal(
      validateDecisionRecord({
        accountId: 'A05',
        decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
        hold: 1000,
        provable: 500,
        balance: 2000,
        evidenceTxIds: ['T001'],
        investigation: {
          accountId: badInvAccountId
        }
      }).valid,
      false
    );
  }

  assert.equal(
    validateDecisionRecord({
      accountId: 'A05',
      decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
      hold: 1000,
      provable: 500,
      balance: 2000,
      evidenceTxIds: ['T001'],
      investigation: {
        accountId: 'A05',
        accountMeta: { accountId: 'A99' }
      }
    }).valid,
    false
  );
});

test('Regression 5: external post-init storage corruption is detected before write and raw storage stays untouched', () => {
  const storage = createMemoryStorage();
  const store = createProportionateDecisionStore({ storage });

  const initialSave = store.saveDecision({
    accountId: 'A05',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 1000,
    provable: 500,
    balance: 2000,
    evidenceTxIds: ['T001']
  });
  assert.equal(initialSave.ok, true);

  const externallyCorrupted = '{"schemaVersion":1,"decisions":[{"corrupt":true}';
  storage.setItem(PROPORTIONATE_DECISION_STORAGE_KEY, externallyCorrupted);
  const callsBeforeBlockedSave = storage.getSetItemCallCount();

  const blockedSave = store.saveDecision({
    accountId: 'A05',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 2000,
    provable: 1000,
    balance: 5000,
    evidenceTxIds: ['T002']
  });
  assert.equal(blockedSave.ok, false);
  assert.equal(blockedSave.code, 'STORAGE_RECOVERY_REQUIRED');
  assert.equal(storage.getSetItemCallCount(), callsBeforeBlockedSave);
  assert.equal(storage.getItem(PROPORTIONATE_DECISION_STORAGE_KEY), externallyCorrupted);
  assert.equal(store.getStorageStatus().recoveryRequired, true);
});

test('Regression 6: handles unavailable, write-only (no getItem), and read-only (no setItem) storage adapters safely', () => {
  // 1. Storage entirely unavailable (null and empty adapter object) preserves memory-only behavior
  for (const unavailableAdapter of [null, {}]) {
    const store = createProportionateDecisionStore({ storage: unavailableAdapter });
    assert.equal(store.getStorageStatus().storageAvailable, false);
    assert.equal(store.getStorageStatus().recoveryRequired, false);

    const res = store.saveDecision({
      accountId: 'A05',
      decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
      hold: 1000,
      provable: 500,
      balance: 2000,
      evidenceTxIds: ['T001']
    });
    assert.equal(res.ok, true);
    assert.equal(res.persisted, false);
    assert.equal(res.code, 'STORAGE_UNAVAILABLE');
    assert.equal(store.getAllDecisions().length, 1);
  }

  // 2. Storage with setItem but no getItem blocks persistent writes and never calls setItem
  let writeOnlySetCalls = 0;
  const writeOnlyStorage = {
    setItem: () => {
      writeOnlySetCalls += 1;
    }
  };
  const writeOnlyStore = createProportionateDecisionStore({ storage: writeOnlyStorage });
  assert.equal(writeOnlyStore.getStorageStatus().storageAvailable, false);
  assert.equal(writeOnlyStore.getStorageStatus().recoveryRequired, true);
  assert.equal(writeOnlyStore.getStorageStatus().lastError?.code, 'STORAGE_READ_UNAVAILABLE');

  const blockedWriteOnly = writeOnlyStore.saveDecision({
    accountId: 'A05',
    decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
    hold: 1000,
    provable: 500,
    balance: 2000,
    evidenceTxIds: ['T001']
  });
  assert.equal(blockedWriteOnly.ok, false);
  assert.equal(blockedWriteOnly.persisted, false);
  assert.equal(blockedWriteOnly.code, 'STORAGE_RECOVERY_REQUIRED');
  assert.equal(writeOnlySetCalls, 0);
  assert.equal(writeOnlyStore.getAllDecisions().length, 0);

  // 3. Storage with getItem but no setItem loads valid records and preserves non-persistent in-memory saves
  const existingPayload = JSON.stringify({
    schemaVersion: PROPORTIONATE_DECISION_SCHEMA_VERSION,
    decisions: [
      {
        decisionId: 'PDEC-0001',
        seq: 1,
        accountId: 'A05',
        decisionKind: 'PROPORTIONATE_HOLD_CONFIRMED',
        hold: 1000,
        provable: 500,
        balance: 2000,
        evidenceTxIds: ['T001'],
        createdAt: '2026-12-12T04:00:00.000Z'
      }
    ]
  });
  const readOnlyStorage = {
    getItem: (k) => (k === PROPORTIONATE_DECISION_STORAGE_KEY ? existingPayload : null)
  };
  const readOnlyStore = createProportionateDecisionStore({ storage: readOnlyStorage });
  assert.equal(readOnlyStore.getStorageStatus().storageAvailable, false);
  assert.equal(readOnlyStore.getStorageStatus().recoveryRequired, false);
  assert.equal(readOnlyStore.getAllDecisions().length, 1);

  const memSave = readOnlyStore.saveDecision({
    accountId: 'A05',
    decisionKind: 'LOWER_HOLD_TO_PROVABLE',
    hold: 500,
    provable: 500,
    recommendedHold: 1000,
    balance: 2000,
    evidenceTxIds: ['T001'],
    reason: 'In-memory advisory update without setItem.'
  });
  assert.equal(memSave.ok, true);
  assert.equal(memSave.persisted, false);
  assert.equal(memSave.code, 'STORAGE_UNAVAILABLE');
  assert.equal(readOnlyStore.getAllDecisions().length, 2);
});

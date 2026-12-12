import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { detect, groupCases } from '../src/detect.js';
import { buildTimeGraph } from '../src/timegraph.js';
import { envelope } from '../src/attribution.js';
import { createBankStore } from '../src/bankStore.js';
import {
  DEFAULT_PAYDEMO_BACKEND_URL,
  PAYDEMO_SCHEMA_VERSION,
  PAYDEMO_STORAGE_KEY,
  createPayDemoConnector,
  createPayDemoStore,
  filterTransactionsBySource,
  mapPayDemoUserToAccount,
  mergeDatasetWithPayDemo,
  normalizePayDemoTransaction,
  runSourceAwareDetection,
  toPayDemoAccountId,
  toPayDemoTxId,
  validatePayDemoBaseUrl
} from '../src/integration/paydemoAdapter.js';

const baseData = JSON.parse(fs.readFileSync(new URL('../src/data/data.json', import.meta.url), 'utf8'));

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  let setCalls = 0;
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      setCalls += 1;
      map.set(k, String(v));
    },
    removeItem: (k) => map.delete(k),
    getSetItemCallCount: () => setCalls,
    snapshot: () => Object.fromEntries(map.entries())
  };
}

function makeRawPayDemoTxn(overrides = {}) {
  return {
    txnId: 'TXNM1001ABCD',
    utr: '123456789012',
    timestamp: '2026-12-12T06:00:00.000Z',
    amount: 250.5,
    amountPaise: 25050,
    currency: 'INR',
    note: 'Coffee shop <script>alert(1)</script>',
    fromUpi: 'ravi@canara',
    fromName: 'Ravi Kumar',
    fromAccountNo: '50100234567890',
    fromBank: 'Canara Bank',
    toUpi: 'quickcash@canara',
    toName: 'QuickCash Traders',
    toAccountNo: '50100909090901',
    toBank: 'Canara Bank',
    status: 'SUCCESS',
    channel: 'UPI',
    deviceId: 'DEV-AND-4f2a1c',
    ipAddress: '49.36.120.20',
    balanceAfterSender: 49749.5,
    balanceAfterReceiver: 250.5,
    source: 'app',
    ...overrides
  };
}

function createFakeEnv({ health, users, exportTxs, sinceHandler }) {
  const fetchCalls = [];
  const sockets = [];
  const timers = new Map();
  let nextTimerId = 1;

  const fetchImpl = async (url, init = {}) => {
    fetchCalls.push({ url, method: init.method || 'GET' });
    const parsed = new URL(url);
    if (parsed.pathname === '/api/health') {
      return { ok: true, status: 200, json: async () => health() };
    }
    if (parsed.pathname === '/api/users') {
      return { ok: true, status: 200, json: async () => ({ ok: true, users: users() }) };
    }
    if (parsed.pathname === '/api/transactions/export') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, transactions: exportTxs() })
      };
    }
    if (parsed.pathname === '/api/transactions') {
      const since = parsed.searchParams.get('since');
      const list = sinceHandler ? sinceHandler(since) : [];
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, transactions: list })
      };
    }
    return { ok: false, status: 404, json: async () => ({ ok: false }) };
  };

  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      this.closed = false;
      this.onopen = null;
      this.onerror = null;
      sockets.push(this);
    }
    addEventListener(name, fn) {
      const arr = this.listeners.get(name) || [];
      arr.push(fn);
      this.listeners.set(name, arr);
    }
    emit(name, dataObjOrRaw) {
      if (this.closed) return;
      const rawData = typeof dataObjOrRaw === 'string' ? dataObjOrRaw : JSON.stringify(dataObjOrRaw);
      const evt = { data: rawData };
      for (const fn of this.listeners.get(name) || []) {
        fn(evt);
      }
      if (name === 'open' && typeof this.onopen === 'function') this.onopen(evt);
    }
    triggerError() {
      if (this.closed) return;
      if (typeof this.onerror === 'function') this.onerror(new Error('network drop'));
    }
    close() {
      this.closed = true;
    }
  }

  const setTimeoutImpl = (fn, ms) => {
    const id = nextTimerId++;
    timers.set(id, { type: 'timeout', fn, ms });
    return id;
  };
  const clearTimeoutImpl = (id) => timers.delete(id);
  const setIntervalImpl = (fn, ms) => {
    const id = nextTimerId++;
    timers.set(id, { type: 'interval', fn, ms });
    return id;
  };
  const clearIntervalImpl = (id) => timers.delete(id);

  const flushTimeouts = () => {
    const pending = [...timers.entries()].filter(([, t]) => t.type === 'timeout');
    for (const [id, t] of pending) {
      timers.delete(id);
      t.fn();
    }
  };

  return {
    fetchImpl,
    EventSourceImpl: FakeEventSource,
    fetchCalls,
    sockets,
    timers,
    setTimeoutImpl,
    clearTimeoutImpl,
    setIntervalImpl,
    clearIntervalImpl,
    flushTimeouts
  };
}

test('Cases 1-6: normalizes SUCCESS integer-paise txs, routes FAILED/PENDING to telemetry, rejects invalid payloads', () => {
  // #1 + #4 + #8: SUCCESS with integer paise & XSS stripping
  const okRes = normalizePayDemoTransaction(makeRawPayDemoTxn({ amountPaise: 25050, amount: 250.5 }));
  assert.equal(okRes.ok, true);
  assert.equal(okRes.eligibility, 'SETTLED');
  assert.equal(okRes.tx.status, 'settled');
  assert.equal(okRes.tx.id, 'PD-TXNM1001ABCD');
  assert.equal(okRes.tx.from, 'PD-ravi@canara');
  assert.equal(okRes.tx.to, 'PD-quickcash@canara');
  assert.equal(okRes.tx.amount, 250.5);
  assert.equal(okRes.tx.amountPaise, 25050);
  assert.equal(okRes.tx.externalSource, 'PAYDEMO');
  assert.equal(okRes.tx.isSimulated, true);
  assert.doesNotMatch(okRes.tx.note, /[<>]/);

  // #2: FAILED -> telemetry only
  const failedRes = normalizePayDemoTransaction(makeRawPayDemoTxn({ txnId: 'TXNFAIL1', status: 'FAILED' }));
  assert.equal(failedRes.ok, true);
  assert.equal(failedRes.eligibility, 'TELEMETRY');
  assert.equal(failedRes.tx.status, 'rejected');

  // #3: PENDING -> telemetry only
  const pendingRes = normalizePayDemoTransaction(makeRawPayDemoTxn({ txnId: 'TXNPEND1', status: 'PENDING' }));
  assert.equal(pendingRes.ok, true);
  assert.equal(pendingRes.eligibility, 'TELEMETRY');
  assert.equal(pendingRes.tx.status, 'pending');

  // #5 + #6: Invalid paise, amounts, statuses, timestamps, UPIs, self-transfers
  const invalidPayloads = [
    null,
    'bad',
    makeRawPayDemoTxn({ txnId: '' }),
    makeRawPayDemoTxn({ amountPaise: 0, amount: 0 }),
    makeRawPayDemoTxn({ amountPaise: -500, amount: -5 }),
    makeRawPayDemoTxn({ amountPaise: 12.5, amount: 0.125 }),
    makeRawPayDemoTxn({ amountPaise: undefined, amount: 50 }),
    makeRawPayDemoTxn({ amountPaise: 1000, amount: 50 }),
    makeRawPayDemoTxn({ status: 'CHARGEBACK' }),
    makeRawPayDemoTxn({ fromUpi: 'ravi@canara', toUpi: 'RAVI@CANARA' }),
    makeRawPayDemoTxn({ fromUpi: 'bad upi' }),
    makeRawPayDemoTxn({ timestamp: 'not-a-timestamp' })
  ];
  for (const bad of invalidPayloads) {
    assert.equal(normalizePayDemoTransaction(bad).ok, false);
  }
});

test('Case 7 & 8: validates URLs, namespaces PD-<upi> without fabricating 100000 income or merging with A01-A28', () => {
  assert.equal(validatePayDemoBaseUrl('http://localhost:4000/').url, 'http://localhost:4000');
  assert.equal(validatePayDemoBaseUrl('http://192.168.1.42:4000').url, 'http://192.168.1.42:4000');
  assert.equal(validatePayDemoBaseUrl('ftp://localhost:4000').valid, false);
  assert.equal(validatePayDemoBaseUrl('http://user:pass@localhost:4000').valid, false);
  assert.equal(validatePayDemoBaseUrl('http://localhost:4000?foo=1').valid, false);
  assert.equal(validatePayDemoBaseUrl('').valid, false);

  assert.equal(toPayDemoAccountId(' Ravi@Canara '), 'PD-ravi@canara');
  assert.equal(toPayDemoTxId('TXN001'), 'PD-TXN001');

  const mapped = mapPayDemoUserToAccount({
    id: 'USR001',
    name: 'Ravi Kumar',
    upi: 'ravi@canara',
    bank: 'Canara Bank',
    accountNo: '50100234567890',
    createdAt: '2026-12-01T00:00:00.000Z',
    isMule: false,
    blocked: false
  });
  assert.equal(mapped.id, 'PD-ravi@canara');
  assert.equal(mapped.declaredMonthlyIncome, null);
  assert.equal(mapped.kycTier, 'UNKNOWN');
  assert.equal(mapped.externalSource, 'PAYDEMO');

  // Verify A01 ("Ravi Kumar") is never merged with PD-ravi@canara
  const merged = mergeDatasetWithPayDemo({
    baselineAccounts: baseData.accounts,
    baselineTransactions: baseData.transactions,
    paydemoAccounts: [mapped],
    paydemoTransactions: []
  });
  assert.equal(merged.accounts.length, 29);
  const baseA01Income = baseData.accounts.find((a) => a.id === 'A01').declaredMonthlyIncome;
  assert.equal(merged.accounts.find((a) => a.id === 'A01').declaredMonthlyIncome, baseA01Income);
  assert.equal(merged.accounts.find((a) => a.id === 'PD-ravi@canara').declaredMonthlyIncome, null);
});

test('Cases 9-15 & 24: REST bootstrap, SSE live ingestion, reconnect backfill, malformed events, and inbound-only HTTP', async () => {
  let currentExport = [
    makeRawPayDemoTxn({ txnId: 'TXN_NEW', timestamp: '2026-12-12T06:02:00.000Z', amountPaise: 50000, amount: 500 }),
    makeRawPayDemoTxn({ txnId: 'TXN_OLD', timestamp: '2026-12-12T06:01:00.000Z', amountPaise: 10000, amount: 100 }),
    makeRawPayDemoTxn({ txnId: 'TXN_FAIL', timestamp: '2026-12-12T06:01:30.000Z', status: 'FAILED', amountPaise: 20000, amount: 200 })
  ];
  let missedDuringOutage = [
    makeRawPayDemoTxn({ txnId: 'TXN_MISSED', timestamp: '2026-12-12T06:03:00.000Z', amountPaise: 75000, amount: 750 }),
    // Overlapping duplicate already seen via REST bootstrap
    makeRawPayDemoTxn({ txnId: 'TXN_NEW', timestamp: '2026-12-12T06:02:00.000Z', amountPaise: 50000, amount: 500 })
  ];

  const env = createFakeEnv({
    health: () => ({ ok: true, transactions: currentExport.length }),
    users: () => [
      { id: 'USR001', name: 'Ravi Kumar', upi: 'ravi@canara', bank: 'Canara Bank', createdAt: '2026-12-01T00:00:00.000Z' },
      { id: 'USR013', name: 'QuickCash Traders', upi: 'quickcash@canara', bank: 'Canara Bank', isMule: true, createdAt: '2026-12-01T00:00:00.000Z' }
    ],
    exportTxs: () => currentExport,
    sinceHandler: () => missedDuringOutage
  });

  const storage = createMemoryStorage();
  const store = createPayDemoStore({ storage });
  const connector = createPayDemoConnector({
    store,
    fetchImpl: env.fetchImpl,
    EventSourceImpl: env.EventSourceImpl,
    setTimeoutImpl: env.setTimeoutImpl,
    clearTimeoutImpl: env.clearTimeoutImpl,
    setIntervalImpl: env.setIntervalImpl,
    clearIntervalImpl: env.clearIntervalImpl,
    clock: () => Date.UTC(2026, 11, 12, 6, 5, 0),
    backfillIntervalMs: 0
  });

  // #20: Disabled by default with zero network calls
  assert.equal(connector.getState().enabled, false);
  assert.equal(connector.getState().connectionStatus, 'DISCONNECTED');
  assert.equal(env.fetchCalls.length, 0);

  // Explicit connect triggers REST bootstrap
  const res = await connector.connect('http://192.168.1.50:4000/');
  assert.equal(res.ok, true);
  assert.equal(env.sockets.length, 1);

  let st = connector.getState();
  // TXN_OLD and TXN_NEW admitted (sorted chronologically), TXN_FAIL routed to telemetry
  assert.equal(st.settledCount, 2);
  assert.equal(st.settledTransactions[0].id, 'PD-TXN_OLD');
  assert.equal(st.settledTransactions[1].id, 'PD-TXN_NEW');
  assert.equal(st.telemetryCount, 1);
  assert.equal(st.failedTelemetryCount, 1);

  // Hello event sets CONNECTED without duplicate ingest
  const sock1 = env.sockets[0];
  sock1.emit('hello', { message: 'connected', time: '2026-12-12T06:02:01.000Z', transactions: 3 });
  assert.equal(connector.getState().connectionStatus, 'CONNECTED');

  // #10 + #11: Live SSE event + duplicate SSE event
  const liveTxn = makeRawPayDemoTxn({ txnId: 'TXN_SSE_1', timestamp: '2026-12-12T06:02:10.000Z', amountPaise: 33300, amount: 333 });
  sock1.emit('transaction', liveTxn);
  sock1.emit('transaction', liveTxn);
  assert.equal(connector.getState().settledCount, 3);

  // #15: Malformed JSON SSE event safely ignored
  sock1.emit('transaction', '{broken-json');
  sock1.emit('transaction', makeRawPayDemoTxn({ txnId: 'TXN_BAD_AMT', amountPaise: -1, amount: -0.01 }));
  st = connector.getState();
  assert.equal(st.settledCount, 3);
  assert.equal(st.malformedEventsCount, 2);

  // #13 + #14: Drop connection -> reconnect -> backfill recovers TXN_MISSED without duplicating TXN_NEW
  sock1.triggerError();
  assert.equal(connector.getState().connectionStatus, 'RECONNECTING');
  assert.equal(connector.getState().settledCount, 3);

  env.flushTimeouts();
  assert.equal(env.sockets.length, 2);
  const sock2 = env.sockets[1];
  sock2.emit('hello', { message: 'reconnected', time: '2026-12-12T06:03:05.000Z', transactions: 5 });

  // Wait microtasks for runSinceBackfill promise
  await new Promise((r) => setTimeout(r, 10));
  st = connector.getState();
  assert.equal(st.connectionStatus, 'CONNECTED');
  assert.equal(st.settledCount, 4);
  assert.ok(st.settledTransactions.some((t) => t.id === 'PD-TXN_MISSED'));

  // #24: Strictly inbound GET only; never calls /api/fraud/alert or POST
  for (const call of env.fetchCalls) {
    assert.equal(call.method, 'GET');
    assert.equal(call.url.includes('/fraud/alert'), false);
    assert.equal(call.url.includes('/admin/'), false);
  }

  connector.disconnect();
});

test('Cases 16-19: persists across reloads, protects corrupt storage, disconnect preserves data & blocks future imports', async () => {
  const storage = createMemoryStorage({
    f4_fund_trail_bank_store_v2: '{"sentinel":"bankstore-safe"}',
    fundtrace_proportionate_decisions_v1: '{"sentinel":"p2-safe"}'
  });

  const env = createFakeEnv({
    health: () => ({ ok: true, transactions: 1 }),
    users: () => [{ id: 'USR001', name: 'Ravi', upi: 'ravi@canara', bank: 'Canara Bank' }],
    exportTxs: () => [makeRawPayDemoTxn({ txnId: 'TXN_PERSIST', amountPaise: 42000, amount: 420 })]
  });

  const store1 = createPayDemoStore({ storage });
  const conn1 = createPayDemoConnector({
    store: store1,
    fetchImpl: env.fetchImpl,
    EventSourceImpl: env.EventSourceImpl,
    setTimeoutImpl: env.setTimeoutImpl,
    clearTimeoutImpl: env.clearTimeoutImpl,
    setIntervalImpl: env.setIntervalImpl,
    clearIntervalImpl: env.clearIntervalImpl,
    backfillIntervalMs: 0
  });

  await conn1.connect(DEFAULT_PAYDEMO_BACKEND_URL);
  const sock = env.sockets[0];
  sock.emit('hello', { transactions: 1 });

  // #18 + #19: Disconnect preserves records, stops socket, ignores later events
  conn1.disconnect();
  assert.equal(conn1.getState().connectionStatus, 'DISCONNECTED');
  assert.equal(conn1.getState().settledCount, 1);
  assert.equal(sock.closed, true);
  sock.emit('transaction', makeRawPayDemoTxn({ txnId: 'TXN_AFTER_DISCONNECT' }));
  assert.equal(conn1.getState().settledCount, 1);

  // #16: Reload on fresh store retains persisted records and deduplicates retries
  const store2 = createPayDemoStore({ storage });
  assert.equal(store2.getState().settledCount, 1);
  const dupAttempt = store2.ingestBatch({
    transactions: [makeRawPayDemoTxn({ txnId: 'TXN_PERSIST', amountPaise: 42000, amount: 420 })]
  });
  assert.equal(dupAttempt.ok, true);
  assert.equal(dupAttempt.duplicatesSkipped, 1);
  assert.equal(store2.getState().settledCount, 1);

  // Unrelated storage keys preserved
  assert.equal(storage.getItem('f4_fund_trail_bank_store_v2'), '{"sentinel":"bankstore-safe"}');
  assert.equal(storage.getItem('fundtrace_proportionate_decisions_v1'), '{"sentinel":"p2-safe"}');

  // #17: Corrupt storage is never overwritten
  const rawCorrupt = '{bad-paydemo-json';
  const corruptStorage = createMemoryStorage({ [PAYDEMO_STORAGE_KEY]: rawCorrupt });
  const corruptStore = createPayDemoStore({ storage: corruptStorage });
  assert.equal(corruptStore.getState().recoveryRequired, true);
  const blocked = corruptStore.ingestBatch({
    transactions: [makeRawPayDemoTxn({ txnId: 'TXN_BLOCKED' })]
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'STORAGE_RECOVERY_REQUIRED');
  assert.equal(corruptStorage.getItem(PAYDEMO_STORAGE_KEY), rawCorrupt);
  assert.equal(corruptStorage.getSetItemCallCount(), 0);

  // Write-only storage without getItem blocks writes safely
  let writeOnlyCalls = 0;
  const writeOnlyStore = createPayDemoStore({
    storage: { setItem: () => { writeOnlyCalls += 1; } }
  });
  assert.equal(writeOnlyStore.getState().recoveryRequired, true);
  const woRes = writeOnlyStore.ingestBatch({
    transactions: [makeRawPayDemoTxn({ txnId: 'TXN_WO' })]
  });
  assert.equal(woRes.ok, false);
  assert.equal(woRes.code, 'STORAGE_RECOVERY_REQUIRED');
  assert.equal(writeOnlyCalls, 0);
});

test('Cases 21-24: baseline A01-A28 detection invariant, source filtering works, PD-* works in TimeGraph/envelope, no auto-freeze', () => {
  const baselineBefore = detect(baseData);

  const storage = createMemoryStorage();
  const bStore = createBankStore({
    storage,
    storageKey: 'f4_fund_trail_bank_store_v2',
    enableBroadcast: false
  });
  const pdStore = createPayDemoStore({ storage });

  // Ingest both low-value (must NOT trigger false KYC mismatch!) and a ₹100k cycle on PD-*
  pdStore.ingestBatch({
    users: [
      { id: 'USR001', name: 'Ravi', upi: 'ravi@canara', bank: 'Canara Bank' },
      { id: 'USR002', name: 'Anita', upi: 'anita@sbi', bank: 'State Bank' },
      { id: 'USR003', name: 'Priya', upi: 'priya@hdfc', bank: 'HDFC Bank' }
    ],
    transactions: [
      makeRawPayDemoTxn({
        txnId: 'TXN_SMALL',
        fromUpi: 'ravi@canara',
        toUpi: 'anita@sbi',
        amountPaise: 100, // ₹1
        amount: 1,
        timestamp: '2026-12-12T06:00:00.000Z'
      }),
      makeRawPayDemoTxn({
        txnId: 'TXN_CYC_1',
        fromUpi: 'anita@sbi',
        toUpi: 'priya@hdfc',
        amountPaise: 10000000, // ₹1,00,000
        amount: 100000,
        timestamp: '2026-12-12T06:10:00.000Z'
      }),
      makeRawPayDemoTxn({
        txnId: 'TXN_CYC_2',
        fromUpi: 'priya@hdfc',
        toUpi: 'ravi@canara',
        amountPaise: 10000000,
        amount: 100000,
        timestamp: '2026-12-12T06:15:00.000Z'
      }),
      makeRawPayDemoTxn({
        txnId: 'TXN_CYC_3',
        fromUpi: 'ravi@canara',
        toUpi: 'anita@sbi',
        amountPaise: 10000000,
        amount: 100000,
        timestamp: '2026-12-12T06:20:00.000Z'
      })
    ]
  });

  const pdState = pdStore.getState();
  const bankBefore = bStore.getState();

  // #21: Baseline detection results inside runSourceAwareDetection remain identical
  const combinedDetection = runSourceAwareDetection({
    baselineAccounts: bankBefore.accounts,
    baselineTransactions: bankBefore.transactions,
    paydemoAccounts: pdState.accounts,
    paydemoTransactions: pdState.settledTransactions
  });

  const baselineCases = combinedDetection.findings.filter((f) => f.externalSource === null);
  const paydemoCases = combinedDetection.findings.filter((f) => f.externalSource === 'PAYDEMO');

  const expectedBaselineCases = groupCases(baselineBefore).length;
  assert.equal(baselineCases.length, expectedBaselineCases);
  assert.equal(baselineBefore.trailIds.size, 31);
  assert.equal(baselineBefore.flags.length, 16);
  assert.ok(paydemoCases.length >= 1);
  assert.ok(paydemoCases[0].caseId.startsWith('PD-'));
  // Null declaredMonthlyIncome must NEVER fire KYC mismatch on PayDemo accounts
  assert.equal(
    paydemoCases.some((f) => f.reasons.includes('KYC mismatch')),
    false
  );

  // #22: Source filter
  const merged = mergeDatasetWithPayDemo({
    baselineAccounts: bankBefore.accounts,
    baselineTransactions: bankBefore.transactions,
    paydemoAccounts: pdState.accounts,
    paydemoTransactions: pdState.settledTransactions
  });
  const baseIds = new Set(baseData.transactions.map((t) => t.id));
  assert.equal(filterTransactionsBySource(merged.transactions, 'all', baseIds).length, 134);
  assert.equal(filterTransactionsBySource(merged.transactions, 'baseline', baseIds).length, 130);
  assert.equal(filterTransactionsBySource(merged.transactions, 'paydemo', baseIds).length, 4);

  // #23: TimeGraph & Attribution compatibility on PD-* trail
  const tg = buildTimeGraph(pdState.settledTransactions, paydemoCases[0].trailIds);
  assert.ok(tg.edges.some((e) => e.kind === 'transfer' && e.txId === 'PD-TXN_CYC_1'));
  const pdLedger = paydemoCases[0].ledger['PD-anita@sbi'];
  const envResult = envelope(
    pdLedger,
    paydemoCases[0].globalTrailIds,
    'PD-anita@sbi',
    Date.parse('2026-12-12T06:30:00.000Z')
  );
  assert.ok(envResult.max >= 0);

  // #24: Zero automatic freeze or transfer changes on bankStore
  const bankAfter = bStore.getState();
  assert.deepEqual(bankAfter.frozenAccounts, bankBefore.frozenAccounts);
  assert.deepEqual(bankAfter.simulatedHolds, bankBefore.simulatedHolds);
  assert.equal(bankAfter.transactions.length, 130);
  assert.equal(bankAfter.accounts.length, 28);
});

# F4 Dashboard & Interface — Integration Contracts

This document defines the adapter contracts between **Person 4 (F4 Dashboard & Interface)** and the external engines owned by **Persons 1, 2, and 3**, aligned with `FUNCTION_CONTRACTS.md` and the confirmed Person 2 exports (`src/freeze.js`, `src/interbank.js`, `src/timegraph.js`).

---

## 1. `bankStore` Contract (`src/bankStore.js`)

- `getState()` → `{ accounts, transactions, simulatedTime, notices, auditLog, thresholdConfig, caseStatuses, lastTransferResult, totalSystemMoney }`
- `submitTransfer({ from, to, amount, channel })` → `{ ok, tx, reason }`
- `subscribe(fn)` → unsubscribe function

---

## 2. Detection & ML Scores Contract (`src/integration/detectionAdapter.js`)

- `registerDetectionEngine(fn)`: `fn(accounts, transactions, config) => Array<DetectionFinding>`
- `registerScoreProvider(fn)`: `fn(accounts, transactions) => Record<accountId, number>` (`scores.json` — one score in `[0, 1]` per account ID)

---

## 3. Freeze Simulator, Minimum Freeze Set, TimeGraph & Envelope (`src/integration/attributionAdapter.js`)

### Person 2 — `src/freeze.js`
- `registerFreezeSimulator(fn)` wraps **`freezeAt(transactions, trailIds, frozen)`**:
  - `transactions`: normalized with `id` (`tx.id ?? tx.txId`), `from`, `to`, `amount`, `timestamp`, `channel`, `status`
  - `trailIds`: `Set<string>` or `Array<string>`
  - `frozen`: `{ [accountId]: epochMs }` (finite epoch-millisecond numbers)
  - Returns: `{ saved, inFlight, wronglyBlocked }` (`inFlight` is currently `0`)
- `registerMinFreezeEngine(fn)` wraps **`minFreezeSet(transactions, trailIds, nowMs, initialStock?)`**:
  - `nowMs`: finite epoch-millisecond number
  - Returns: `{ accounts, cutValue, unsupported, reason }`

### Shared — `src/timegraph.js`
- `registerTimeGraphEngine(fn)` wraps **`buildTimeGraph(transactions, trailIds)`**:
  - Returns: `{ nodes, edges }`

### Person 1 — Attribution Envelope (`src/attribution.js`)
- `registerEnvelopeEngine(fn)` wraps **`envelope(ledger, trailIds, accountId, atMs)`**:
  - `atMs`: finite epoch-millisecond number
  - Returns: `{ min, max, balance, bands, witnessMin, witnessMax, policies }`
  - Adapter normalizes `bands` into `{ provable: min, contested: max - min, unlinked: Math.max(balance, 0) - max }` while preserving `rawBands`, `witnessMin`, `witnessMax`, and `policies`.

---

## 4. Inter-Bank Notice Engine (`src/integration/noticeAdapter.js`)

### Person 2 — `src/interbank.js`
- `registerNoticeEngine(fn)` wraps **`buildInterbankNotices(options)`** (not `buildBankNotices`):
  - `options`: `{ accounts, transactions, trailIds, holds, frozen, nowMs, caseId }`
  - Returns: `{ caseId, issuedAt, totalExposure, totalRecommendedHold, notices }`
  - Notice item fields: `noticeId`, `accountId`, `accountName`, `branch`, `bankId`, `bankName`, `action`, `priority`, `amount`, `holdAmount`, `mixed`, `reviewRequired`, `channels`, `txIds`, `counterparties`, `frozenAtMs`, `issuedAt`, `summary`
  - **Note:** `buildInterbankNotices` does not emit `fromBank`, `toBank`, `provable`, or `contested`; `normalizeNotice()` preserves those only as `null` unless supplied.

---

## 5. Priority Scoring Formula (`src/integration/priorityAdapter.js`)

```
Priority = Risk Likelihood × Amount at Risk × Urgency
```
- **Risk Likelihood**: `0.55 * ruleRisk + 0.45 * mlScore`
- **Amount at Risk**: `provable + 0.5 * contested`
- **Urgency**: `0.15 + 0.85 * exp(-elapsedMinutes / 45)`

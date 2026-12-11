# F4 Dashboard & Interface — Integration Contracts

This document defines the stable data structures and adapter contracts between **Person 4 (F4 Dashboard & Interface)** and the external engines owned by **Persons 1, 2, and 3**.

> **Boundary Note:** Person 4 does not implement fraud detection rules, ML anomaly scoring, attribution/freeze graph algorithms, or inter-bank notice generation. During standalone development, mock data in `sample_data/` conforming to these contracts is used. At final integration, real engine functions are injected via the `register*Engine()` hooks in `src/integration/`.

---

## 1. `bankStore` Contract (`src/bankStore.js`)

### `getState()`
Returns the current simulated banking & case state:
```js
{
  accounts,          // Array<Account>
  transactions,      // Array<Transaction>
  simulatedTime,     // ISO-8601 string
  notices,           // Array<BankNotice>
  auditLog,          // Array<AuditEntry>
  lastTransferResult // Object | null
}
```
Required primary fields: `{ accounts, transactions }`.

### `submitTransfer({ from, to, amount, channel })`
Validates and executes a simulated transfer:
- `amount > 0`
- `from` exists in `accounts`
- `to` exists in `accounts`
- `from !== to`
- `sender.balance >= amount`
- `channel` in `['UPI', 'IMPS', 'NEFT', 'RTGS']`

Returns:
```js
{ ok: boolean, tx: Transaction | null, reason?: string }
```

### `subscribe(fn)`
Registers a listener called on every state mutation (`fn(state)`). Returns an unsubscribe function `() => void`.

---

## 2. Detection & ML Scores Contract (`src/integration/detectionAdapter.js`)

### `detection_results.json` / Detection Engine Output
`registerDetectionEngine(fn)` expects `fn(accounts, transactions, config) => Array<DetectionFinding>`:
```js
{
  caseId: string,
  accountId: string,
  ruleRisk: number,          // [0, 1]
  status: string,            // 'OPEN' | 'IN_REVIEW' | 'ESCALATED' | 'SIMULATED_HOLD_PLACED' | 'CLOSED'
  detectedAt: string,        // ISO-8601
  lastHopTimestamp: string,  // ISO-8601
  reasons: Array<string>,    // e.g. ['CYCLE_LOOP', 'STRUCTURING_SMURFING', 'DORMANT_SPIKE', 'KYC_MISMATCH', 'PASS_THROUGH_RATIO', 'HOP_SPEED']
  reasonDetails: Array<{ ruleId, label, severity, detail, observedTxIds }>,
  evidenceTxIds: Array<string>,
  relatedAccountIds: Array<string>,
  graphEdges: Array<{ id, source, target, txId, amount, channel, timestamp }>,
  modelOutputs: { ruleEngineScore: number, mlAnomalyScore: number, note?: string },
  assumptions: Array<string>,
  uncertainty: Array<string>
}
```

### `scores.json` (Person 3)
One anomaly score between `0` and `1` per account ID:
```json
{
  "ACC-1001": 0.34,
  "ACC-1002": 0.91
}
```

### Threshold Config Binding (`CONFIG`)
```js
{
  structuringAmountMax: 50000,
  structuringCountMin: 2,
  passThroughRatioMin: 0.75,
  hopSpeedMaxMinutes: 15,
  dormantSpikeMultiplier: 4.0,
  cycleMaxHops: 4,
  kycMismatchMinAmount: 40000
}
```

---

## 3. Attribution & Minimum Freeze Set Contract (`src/integration/attributionAdapter.js`)

`registerAttributionEngine(fn)` expects `fn(caseId, accounts, transactions)` returning:

### Attribution Envelope
```js
{
  min: number,
  max: number,
  balance: number,
  bands: {
    provable: number,
    contested: number,
    unlinked: number
  },
  witnessMin: Array<string>, // Transaction IDs witnessing the conservative lower bound
  witnessMax: Array<string>, // Transaction IDs witnessing the upper bound
  policies: Array<string>    // Attribution policy labels
}
```

### Minimum Freeze Set
```js
{
  accounts: Array<string>,
  cutValue: number
}
```

---

## 4. Inter-Bank Notice Contract (`src/integration/noticeAdapter.js`)

`registerNoticeEngine(fn)` wraps Person 2's `buildBankNotices` output:
```js
{
  noticeId: string,
  caseId: string,
  fromBank: string,
  toBank: string,
  toAccount: string,
  txIds: Array<string>,
  timestamps?: Array<string>,
  amountSent: number,
  provable: number,
  contested: number,
  reasons: Array<string>,
  status: string,            // 'SENT' | 'ACKNOWLEDGED' | 'INFO_REQUESTED' | 'SIMULATED_HOLD'
  parentNoticeId: string | null
}
```

---

## 5. Priority Scoring Formula (`src/integration/priorityAdapter.js`)

```
Priority = Risk Likelihood × Amount at Risk × Urgency
```
- **Risk Likelihood**: `w_rule * ruleRisk + w_ml * mlScore` (`w_rule = 0.55`, `w_ml = 0.45`)
- **Amount at Risk**: `provable + 0.5 * contested`
- **Urgency (Stoppable-Money Curve)**: `minFloor + (1 - minFloor) * exp(-elapsedMinutes / halfLifeMinutes)` (`minFloor = 0.15`, `halfLifeMinutes = 45`)

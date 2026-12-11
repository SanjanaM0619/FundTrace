# Data Shapes Audit (`Fund Trace`)

Audited files: `scripts/gen.mjs`, `src/detect.js`, `src/replay.js`, `src/App.jsx` (read-only), and `src/data/data.json`.

---

## 1. Account Object (`data.json -> accounts[]`)

Each account in `src/data/data.json` (28 accounts, `A01`–`A28`) has:

| Field | Type | Example | Notes |
| --- | --- | --- | --- |
| `id` | `string` | `"A01"` | Zero-padded (`A01`..`A28` in baseline) |
| `name` | `string` | `"Ravi Kumar"` | Synthetic display name |
| `branch` | `string` | `"Hosanagara"` | One of `Mysuru Main`, `Bantwal`, `Mangaluru Central`, `Hosanagara`, `Shivamogga` |
| `declaredMonthlyIncome` | `number` | `400000` | INR; default `100000` when not overridden in `inc` |
| `balance` | `number` | `650000` | Current balance in INR (opening balance is derived in `ledgerFor`) |
| `lastActiveDate` | `string` | `"2026-11-20"` | `YYYY-MM-DD`; `"2026-04-20"` for dormant `A11`, otherwise last tx date (or `"2026-01-01"` if none) |
| `status` | `string` | `"active"` | `"active"` or `"dormant"` (`A11` only in baseline) |

---

## 2. Transaction Object (`data.json -> transactions[]`)

Each transaction in `src/data/data.json` (130 transactions, `T001`–`T130`) has:

| Field | Type | Example | Notes |
| --- | --- | --- | --- |
| `id` | `string` | `"T001"` | Assigned after timestamp sort (`T001`..`T130`) |
| `from` | `string` | `"A12"` | Sender account ID |
| `to` | `string` | `"A28"` | Receiver account ID |
| `amount` | `number` | `3400` | Transfer amount in INR |
| `timestamp` | `string` | `"2026-10-22T19:10:00.000Z"` | ISO-8601 UTC timestamp |
| `channel` | `string` | `"UPI"` | One of `UPI`, `NEFT`, `IMPS`, `RTGS` |

---

## 3. `detect({ accounts, transactions })` Return Value

`detect()` returns:

```js
{
  flags,     // Flag[]
  trail,     // Transaction[] — transactions belonging to rules 1–4
  trailIds,  // Set<string> — IDs of transactions in `trail`
  risk,      // Record<accountId, { score: number, level: 'high' | 'med' | 'low' }>
  byAcc,     // Record<accountId, Flag[]>
  holds,     // HoldRow[] — sorted descending by fraudLinked
  hop,       // Record<txId, number | null> — minutes to receiver's next outbound tx within 24h
  pass,      // Record<accountId, { recv: number, sent: number, ratio: number }>
  ledger,    // Record<accountId, { opening: number, events: LedgerEvent[] }>
  tx         // Transaction[] — sorted copy of input transactions
}
```

### Flag Object (`flags[]`)

| Field | Type | Description |
| --- | --- | --- |
| `id` | `number` | Sequential index `0..flags.length-1` |
| `rule` | `string` | Exact rule name (see Section 5) |
| `accounts` | `string[]` | Primary flagged account IDs |
| `related` | `string[]` | Related account IDs (receive +20 weight in `risk`; included in case union-find) |
| `txIds` | `string[]` | Transaction IDs supporting the flag (empty `[]` for Pass-through ratio and Hop speed) |
| `w` | `number` | Per-flag risk weight used for per-account `risk` (`40`, `35`, `35`, `30`, `15`, `10`) |
| `nums` | `object` | Rule-specific numeric/summary breakdown |
| `why` | `string` | Human-readable explanation string |

Note: `detect()` does **not** return `cases` directly; `groupCases(R, cfg)` is called separately.

### Case Object (`groupCases({ flags, tx, hop, holds }, cfg)`)

`groupCases()` groups flags from the 4 case-creating rules using union-find over accounts, transactions, and flags, then attaches non-case supporting flags whose accounts are all inside the case:

| Field | Type | Description |
| --- | --- | --- |
| `id` | `string` | `"CASE-01"`, `"CASE-02"`, ... sorted by `score` desc, then `accounts[0]` |
| `flags` | `Flag[]` | Case-creating flags in this case |
| `flagIds` | `number[]` | IDs of `flags` |
| `supportIds` | `number[]` | IDs of supporting flags (`Pass-through ratio`, `Hop speed`) whose `accounts` are all in the case |
| `allFlagIds` | `number[]` | `[...flagIds, ...supportIds]` |
| `accounts` | `string[]` | Sorted unique account IDs across flags, `related`, and flag `txIds` endpoints |
| `txIds` | `string[]` | Unique transaction IDs across case-creating `flags` |
| `types` | `string[]` | Unique rule keys from `['cycle', 'structuring', 'dormant', 'kyc']` |
| `breakdown` | `Array<{ label: string, pts: number }>` | Score components |
| `rawScore` | `number` | Uncapped sum of `breakdown` points |
| `score` | `number` | `Math.min(100, rawScore)` |
| `fraudLinked` | `number` | Sum of `hold.fraudLinked` over `holds` in `accounts` |

---

## 4. `CONFIG` Object & Rule Thresholds (`src/detect.js`)

Exported `CONFIG`:

```js
export const CONFIG = {
  MIXED_INTERLEAVE_LIMIT: 2,
  MIXED_RATIO: 0.8,
  MIXED_B_FROM: 'lastFraudCredit',
  WEIGHTS: { cycle: 30, structuring: 25, dormant: 20, kyc: 15 },
  HOP_MAX_BONUS: 10,
  HOP_FAST_MIN: 60,
};
```

Internal rule constants in `src/detect.js`:
- `H = 36e5` (1 hour in ms), `D = 864e5` (24 hours in ms)
- `LIMIT = 50000`, `NEAR = 0.8 * LIMIT` (`40000`)
- Cycle rule: `amount >= 100000`, `path.length` 3..6, closed within `24h` (`D`)
- Structuring rule: `>= 5` outbound transfers in `[40000, 50000)` within `24h` (`D`)
- Dormant spike rule: `gap > 180` days since `lastActiveDate`, 24h inflow `>= 200000`
- KYC mismatch rule: trailing 30-day (`30 * D`) inflow `> 3 * declaredMonthlyIncome`
- Pass-through ratio rule: total inflow `>= 200000` and `sent / received >= 0.9`
- Hop speed rule: inbound `amount >= 100000` with next outbound transfer from receiver within `24h` having `minutes < 30`

---

## 5. Exact Rule Names (`src/detect.js`)

| # | Exact `flag.rule` string | `w` (per-account risk) | Case role (`CASE_RULE`) | Case `CONFIG.WEIGHTS` | Baseline count (`data.json`) |
| --- | --- | --- | --- | --- | --- |
| 1 | `'Cycle detection'` | `40` | `'cycle'` | `30` | 1 flag (`A01–A04`) |
| 2 | `'Structuring (smurfing)'` | `35` | `'structuring'` | `25` | 1 flag (`A05`, related `A07–A10`) |
| 3 | `'Dormant spike'` | `35` | `'dormant'` | `20` | 1 flag (`A11`, related `A13`) |
| 4 | `'KYC mismatch'` | `30` | `'kyc'` | `15` | 2 flags (`A07`, `A14`) |
| 5 | `'Pass-through ratio'` | `15` | Supporting only | — | 6 flags (`A01–A05`, `A11`) |
| 6 | `'Hop speed'` | `10` | Supporting only | — | 5 flags (`A02–A05`, `A11`) |

---

## 6. Differences vs. Expected `"28 accounts, 123 transactions, six rules ..."`

1. **Transaction count is 130, not 123**: `scripts/gen.mjs` contains `PLANT 5` (lines 30–39), which appends 7 hardcoded transactions (`A21->A07`, `A07->A19`, three from `A08`, `A10->A19`, `A20->A10`) to model mixed/separable accounts and shared-account case grouping (`123 + 7 = 130`).
2. **Account count**: Matches (`28` accounts, `A01`–`A28`).
3. **Rule split & naming**: All 6 rules exist, with exact names `'Cycle detection'`, `'Structuring (smurfing)'`, `'Dormant spike'`, `'KYC mismatch'`, `'Pass-through ratio'`, and `'Hop speed'`. Only the first 4 contribute transactions to `trailIds` and create cases in `groupCases()`; the last 2 are supporting flags with `txIds: []`.
4. **Two risk scoring systems**: Per-account `risk` uses `flag.w` (`40, 35, 35, 30, 15, 10`, plus `20` for `related`), while per-case `score` uses `CONFIG.WEIGHTS` (`{ cycle: 30, structuring: 25, dormant: 20, kyc: 15 }`) plus a hop bonus up to `10` when fastest hop `< 60` min.
5. **Additional derived features in `detect.js`**: `ledgerFor`, `checkSeparable`, `computeHold`, `headlineTotals`, `reconcileHolds`, `remainingAt`, `stoppableAt`, `groupCases`, and `narrate`.
6. **Transaction sorting audit findings**:
   - `src/detect.js` line 22 (`[...transactions].sort((a,b)=>ts(a)-ts(b))`) and line 51 (`[...(out[a.id]||[]),...(inn[a.id]||[])].sort((x,y)=>ts(x)-ts(y))`) sorted by timestamp only without tie-breaking by `id`.
   - `src/detect.js` line 97 (`ledgerFor`) sorted by `p.t - q.t || q.d - p.d` (credits before debits on equal timestamps) without tie-breaking same-direction ties by `id`.
   - `scripts/gen.mjs` line 40 (`tx.sort((a,b)=>a.timestamp<b.timestamp?-1:1)`) returned `1` instead of `0` on equal timestamps.
   - `src/replay.js` has no `.sort()` calls (assumes pre-sorted `steps`).


# Fund Trail Investigator - Function Contracts

These function contracts are agreed interfaces for the project.
All team members must follow these shapes while implementing
their assigned modules.

General conventions across engine modules:
- `trailIds` inputs accept `Set<string>` or `string[]` (normalized internally via `Set`).
- Transaction `status`: missing `tx.status` (e.g. in `src/data/data.json`) is treated as `'settled'`. Only `'settled'` transactions participate in graph/ledger/simulation calculations; self-transfers (`from === to`) are excluded.
- Timestamps (`atMs`, `nowMs`, `frozen[accountId]`) are epoch milliseconds (`number`). Monetary amounts are INR (`number`).
- Equal-timestamp ordering: tie-breaking by `tx.id` ascending is a deterministic computational convention, not proof of real-world transaction order.
- Existing production detection rules in `src/detect.js` remain unchanged.

---

## 1. Shared Time Graph

Module: `src/timegraph.js`

Function:
`buildTimeGraph(transactions, trailIds)`

Inputs:
- `transactions`: `Array<Transaction>` (empty/null safely treated as `[]`)
- `trailIds`: `Set<string> | string[]`

Behavior:
- Normalizes `trailIds` to a `Set<string>`, excludes self-transfers (`from === to`) and non-settled transactions (`tx.status !== undefined && tx.status !== 'settled'`).
- Sorts valid transactions deterministically by `t = Date.parse(tx.timestamp)` ascending, tie-breaking by `tx.id` ascending (computational convention only; simultaneous transfers at equal `t` are treated as concurrent).
- Creates one shared vertex per `(accountId, t)`. Because same-timestamp round trips can create cycles inside a timestamp bucket, the graph is **not** claimed to be a strict DAG. (If strict DAG ordering is needed later, event-order nodes with an explicit ordering rule may be introduced.)
- Links consecutive active timestamps `t -> tNext` of the same account via `'carry'` edges.

Returns:
- `nodes`: `Array<TimeNode>`
  ```ts
  {
    id: string,           // `${accountId}@${t}`
    accountId: string,
    t: number,            // epoch ms
    inflow: number,       // total inbound INR at (accountId, t)
    outflow: number,      // total outbound INR at (accountId, t)
    fraudInflow: number,  // trail inbound INR at (accountId, t)
    fraudOutflow: number  // trail outbound INR at (accountId, t)
  }
  ```
- `edges`: `Array<TimeEdge>` (`kind: 'transfer' | 'carry'`)
  - Transfer edge (`kind: 'transfer'`, one per valid transaction):
    ```ts
    {
      id: string,         // tx.id
      kind: 'transfer',
      txId: string,       // tx.id
      source: string,     // `${tx.from}@${t}`
      target: string,     // `${tx.to}@${t}`
      from: string,       // tx.from
      to: string,         // tx.to
      t: number,          // epoch ms
      amount: number,     // INR
      capacity: number,   // tx.amount
      channel: string,
      fraud: boolean
    }
    ```
  - Carry edge (`kind: 'carry'`, linking consecutive timestamps `t -> tNext` of the same account):
    ```ts
    {
      id: string,         // `carry:${accountId}:${t}->${tNext}`
      kind: 'carry',
      txId: null,
      source: string,     // `${accountId}@${t}`
      target: string,     // `${accountId}@${tNext}`
      from: string,       // accountId
      to: string,         // accountId
      t: number,          // epoch ms
      tNext: number,      // epoch ms
      amount: null,
      capacity: number,   // Infinity (unbounded structural retention capacity)
      fraud: false
    }
    ```

Carry-edge & debit-freeze flow semantics:
- Carry edges represent internal balance retention within an account (`capacity: Infinity` structurally; carried fraud stock `>= 0` during simulation).
- Under a debit-only freeze on `accountId` at `freezeMs`, outgoing transfer edges (`t >= freezeMs`) have `effectiveCapacity = 0`, while incoming transfer edges and carry edges remain open.

Error / edge handling:
- Invalid timestamps (`Number.isNaN(Date.parse(tx.timestamp))`) or non-positive/non-finite amounts throw a descriptive `Error` or are rejected explicitly by validation tests.

Test expectations:
- Excludes self-transfers and non-settled transactions; preserves multi-edge pairs (`from -> to` at different `t`) without collapsing; builds exact `transfer` and `carry` edges; handles empty `transactions` cleanly.

---

## 2. Attribution Envelope

Module: `src/attribution.js`

Function:
`envelope(ledger, trailIds, accountId, atMs)`

Inputs:
- `ledger`: Full `R.ledger` map (`{ [accountId]: { opening, events } }`), also safely accepting a direct single-account `{ opening, events }` object.
- `trailIds`: `Set<string> | string[]` (overrides `e.fraud` when provided, allowing case-scoped evaluation).
- `accountId`: `string`
- `atMs`: `number` (epoch ms; inclusive cutoff `e.t <= atMs`).

Behavior & Negative-Balance Handling:
- Evaluates chronological events up to `e.t <= atMs` (preserving `ledgerFor` ordering: `t` ascending, credits before debits on equal `t`).
- Opening balance is treated as **legitimate** (`legitPool = Math.max(0, opening)`, `fraudPool = 0`), never automatically fraud.
- Tracks true signed `runningBalance` starting from `opening`. Retained fraud stock must never be negative.
- **Deficit coverage rule:** When `opening < 0` or `runningBalance < 0`, incoming credits (`e.d > 0`) must cover any negative-balance deficit before attributable pools increase:
  - `prevBal = runningBalance; runningBalance += e.amt`
  - `added = Math.max(0, runningBalance) - Math.max(0, prevBal)`
  - Attribute `added` (`<= e.amt`) to `fraudPool` (if `fraud`) or `legitPool` (if non-fraud), ensuring `0 <= fraudPool + legitPool <= Math.max(runningBalance, 0)`.
- Evaluates five accounting/taint policies (clamping pools within `[0, Math.max(runningBalance, 0)]` after each event):
  - `fraudFirst` (`min`): debits consume fraud funds first.
  - `libr` (`max`, Lowest Intermediate Balance Rule): debits consume legitimate funds first; retained fraud drops only when `runningBalance < libr`, and later non-fraud credits never replenish prior fraud depletion.
  - `fifo`: queue order (oldest credited lots spent first).
  - `lifo`: stack order (newest credited lots spent first).
  - `proRata`: proportional deduction (`fraudPool / totalPool` at each debit).
- Policy ordering bounds (`min <= {fifo, lifo, proRata} <= max`) must be verified by unit tests across scenarios rather than assumed.

Returns:
- `min`: `number` (`=== policies.fraudFirst`, `>= 0`)
- `max`: `number` (`=== policies.libr`, `<= Math.max(balance, 0)`)
- `balance`: `number` (true signed running balance at `atMs`)
- `bands`: `Array<{ t: number, balance: number, min: number, max: number }>` (event-by-event progression for `e.t <= atMs`)
- `witnessMin`: `{ policy: 'fraudFirst', amount: number, steps: Array<{ t: number, txId: string, amt: number, d: 1 | -1, fraud: boolean, balance: number, value: number }> }`
- `witnessMax`: `{ policy: 'libr', amount: number, steps: Array<{ t: number, txId: string, amt: number, d: 1 | -1, fraud: boolean, balance: number, value: number }> }`
- `policies`: `{ fifo: number, lifo: number, proRata: number, libr: number, fraudFirst: number }`

Error / edge handling:
- Missing `accountId` in `ledger` or no events `<= atMs` returns zeroed fields (`min: 0, max: 0, balance: opening ?? 0, bands: []`, zeroed `policies`, empty `steps`).

Test expectations:
- Unit tests verify `min <= {fifo, lifo, proRata} <= max`, non-replenishment under `libr`, negative opening balances (e.g. `A26` and fraud-after-deficit cases), and exact `witnessMin`/`witnessMax` step conservation.

---

## 3. Freeze Simulator

Module: `src/freeze.js`

Function:
`freezeAt(transactions, trailIds, frozen)`

Inputs:
- `transactions`: `Array<Transaction>` (excludes self-transfers and non-settled transactions)
- `trailIds`: `Set<string> | string[]`
- `frozen`: `Record<string, number>` mapping account ID to freeze time in epoch milliseconds (`number`).

Behavior:
- Applies debit-only freezes: an outgoing transaction `tx` is blocked iff `tx.from` is in `frozen` and `Date.parse(tx.timestamp) >= frozen[tx.from]`.
- Incoming transfers to frozen accounts remain allowed.
- No cascading blocked-volume calculation is performed in this version.
- `inFlight` remains `0` unless an explicit channel settlement-lag model and required settlement metadata exist.

Returns:
- `saved`: `number` (gross directly intercepted outbound fraud-trail INR volume)
- `inFlight`: `number` (`0` under instantaneous settlement)
- `wronglyBlocked`: `number` (gross directly intercepted outbound non-trail INR volume)

Error / edge handling:
- Empty `frozen` returns `{ saved: 0, inFlight: 0, wronglyBlocked: 0 }`. Invalid non-numeric freeze times throw or are rejected by validation.

Test expectations:
- Direct debit-only blocking at boundary `t === frozen[accountId]` (blocked) vs. `t < frozen[accountId]` (not blocked), incoming transfers unaffected, `inFlight === 0`.

---

## 4. Minimum Freeze Set

Module: `src/freeze.js`

Function:
`minFreezeSet(transactions, trailIds, nowMs)`

Inputs:
- `transactions`: `Array<Transaction>` (normalized: settled only, no self-transfers, sorted by `t` asc then `tx.id` asc)
- `trailIds`: `Set<string> | string[]`
- `nowMs`: `number` (simulated investigation time in epoch ms, never wall-clock time).

### A. Historical Stock Calculation (`t < nowMs`)
Process historical timestamp buckets `B_t` (`t < nowMs`) chronologically starting from `stock_in[u] = 0` for all `u` (or scenario-supplied `initialStock[u] ?? 0` when testing pre-seeded historical balances; retained stock is never negative):
1. Decompose `B_t` into Strongly Connected Components (SCCs) in topological order:
   - **Trivial SCC (`|C| = 1`, acyclic):**
     - Available supply at `u`: `avail = stock_in[u] + externalIn[u]`.
     - Process outgoing trail edges from `u` in deterministic `tx.id` ascending order:
       - `funded(e) = Math.min(e.amount, avail)`
       - `avail -= funded(e)`
       - Deliver **only `funded(e)`** to `e.to` (`externalIn` if `e.to ∈ B_t`, else `stock_after[e.to]`). Unfunded amounts (`e.amount - funded(e)`) must never become downstream fraud stock.
     - `stock_after[u] = avail` (`>= 0`).
     - Conservation: `stock_after[u] + sum(funded(e)) === stock_in[u] + externalIn[u]`.
   - **Simultaneous SCC (`|C| >= 2`) — Total Supply Definition:**
     - Define total supply entering `C` as the sum of previously retained stock and new external inflows in `B_t`:
       $$E_{\text{in}} = \sum_{u \in C} (\text{stock}_{\text{in}}[u] + \text{externalIn}[u])$$
   - **Zero-funded simultaneous SCC (`|C| >= 2` with $E_{\text{in}} = 0$):**
     - Internal cycles never create money: `stock_after[u] = 0` for every `u ∈ C`.
     - Historical exit transfers (`u ∈ C, v ∉ C`) are **not** treated as funded (`fundedExit[e] = 0`, delivering `0` fraud stock to `v`).
   - **Externally or previously funded simultaneous SCC (`|C| >= 2` with $E_{\text{in}} > 0$):**
     - A previously funded SCC (`stock_in[u] > 0`) is **not** treated as zero-funded even when `externalIn[u] === 0` in `B_t`.
     - Run the deterministic SCC allocation procedure with node supplies `ext[u] = stock_in[u] + externalIn[u]` (sources `s ∈ C` with `ext[s] > 0` in ascending `accountId` order; edges `edges_C` sorted by `tx.id` asc; global `remCap[e] = e.amount`; per-source `usedEdges` set):
       - **Internal circulating flow (`fundedInternal[e]` for `e.to ∈ C`):** decrements `amt` at `u` by `push = min(amt, remCap[e])` before propagating to `e.to`; circulating funds may traverse multiple internal edges without being counted multiple times as retained stock.
       - **External exit flow (`fundedExit[e]` for `e.to ∉ C`):** decrements `amt` at `u` by `push` and delivers **only `fundedExit[e]`** to `e.to`.
       - **Retained stock (`pool[u]` for `u ∈ C`):** only the unforwarded remainder `amt > 0` stopping at `u` adds to `pool[u]`; `stock_after[u] = pool[u]`.
     - **Conservation invariant:**
       $$\sum_{u \in C} \text{pool}[u] \;+\; \sum_{e \text{ exiting } C} \text{fundedExit}[e] \;=\; E_{\text{in}} \;=\; \sum_{u \in C} (\text{stock}_{\text{in}}[u] + \text{externalIn}[u])$$
- The resulting `stock0[u]` at `nowMs` (`>= 0`) is the fixed initial stock used for **every** candidate freeze set.

### B. Definition of Unbacked Amount (`unbacked(e)`) & Independent Candidate Evaluation (`t >= nowMs`)
- **What `unbacked(e)` represents:** The portion of an unblocked future trail transfer `e = (u -> v, amt)` **not** backed by tracked upstream/historical fraud stock (`actualStock[u]`) and **not** starved by an upstream freeze in `S` (`blockedSupply[u]`). It does **not** represent available fraud stock; unused transfer capacity is never treated as available fraud money.
- **Independent candidate evaluation (no baseline funding values reused):**
  For any candidate freeze set `S` at `nowMs`, initialize `actualStock[u] = stock0[u]` and `blockedSupply[u] = 0` for all `u`, then walk future timestamp buckets `B_t` (`t >= nowMs`) chronologically:
  - **If `u ∈ S` (frozen):**
    - Outgoing transfer `e` is blocked (`actualFlow(e) = 0`), incoming transfers to `u` remain allowed (`actualStock[u]` or `blockedSupply[u]` accumulates on carry edges).
    - `blockedSupply[v] += amt` (downstream edge capacity starved by freezing `u`).
  - **If `u ∉ S` (unfrozen) in an acyclic bucket / trivial SCC:**
    - `actualFlow(e) = Math.min(amt, actualStock[u])`; if `actualFlow(e) > 0`, real unblocked fraud stock moved (`S` is **invalid**).
    - `starved(e) = Math.min(amt - actualFlow(e), blockedSupply[u])` (consumed once: `blockedSupply[u] -= starved(e)`, `blockedSupply[v] += starved(e)` — preventing the same starved funds from being counted repeatedly across multiple transfers).
    - `unbacked(e) = amt - actualFlow(e) - starved(e)`. If `unbacked(e) > 0`, `S` failed to block or starve an unbacked transfer (`S` is **invalid**).
  - **Simultaneous SCC (`|C| >= 2`) inside future bucket `B_t`:**
    - If `E_in(actualStock) === 0` and `E_in(blockedSupply) === 0` (zero-funded simultaneous cycle): internal cycle cannot self-fund; every unblocked edge inside `C` has `unbacked(e) = amt > 0` (`S` is **invalid** unless all outbound senders in `C` are in `S`).
    - If a complex simultaneous SCC at `t >= nowMs` cannot be resolved unambiguously without relying on arbitrary `tx.id` tie-breaking (e.g. multiple external entries, internal branches, or unequal capacities where alternative valid orderings change which candidate sets pass), return an explicit **unsupported/ambiguous** result instead of guessing.
- **Validity condition:** `S` is valid iff `actualFlow(e) === 0` and `unbacked(e) === 0` for all eligible future trail transfers (`t >= nowMs`).

### C. Objective, Tie-Breaking & `cutValue`
- **Objective:** Minimize `accounts.length` over all valid freeze sets `S`.
- **Tie-breaking:** (1) minimum `accounts.length`, (2) lowest `wronglyBlocked` (non-trail outbound INR from `S` at `t >= nowMs`), (3) lexicographical `accounts` order.
- **`cutValue` definition:** Total future trail INR prevented across `t >= nowMs`:
  $$\text{cutValue} = \sum_{e \in E_{\text{future}}} (e.\text{amount} - \text{actualFlow}(e))$$
  *(Note: For every valid freeze set `S`, `actualFlow(e) === 0` everywhere, so `cutValue` intentionally equals the total future trail volume for all valid sets and is **not** used to rank valid sets against one another.)*

Returns:
```ts
{
  accounts: string[],    // sorted account IDs to freeze at nowMs ([] if unsupported)
  cutValue: number,      // total future trail INR intercepted (0 if unsupported)
  unsupported: boolean,  // true when an ambiguous simultaneous SCC prevents reliable resolution
  reason: string | null  // explanation when unsupported === true
}
```

Test expectations:
- Zero-stock account with an outgoing trail transfer (`A` has `stock = 0`, `A -> B = 100` => `B` receives `0` historical fraud stock).
- Insufficient stock for multiple outgoing transfers (`A` has `stock = 50`, `T1: A -> B = 40`, `T2: A -> C = 30` => `B` receives `40`, `C` receives `10`, `A` ends with `0`).
- Previously retained stock entering an SCC with zero new external inflow (`stock_in > 0`, `externalIn === 0` => `E_in > 0`, SCC is treated as funded by `stock_in`).
- Conservation (`sum(pool) + sum(fundedExit) === E_in`) and no-self-funding on historical and future SCCs (including zero-funded `A->B 100, B->A 60` => `stock0 = 0`); multi-entry/branching SCC; cascade without double-counting `blockedSupply`; `unbacked` detection (`A->B 100, B->C 150` => `{A}` invalid, `{A, B}` valid); ambiguous SCC returning `unsupported: true`.

---

## 5. Simulated Bank Store

Module: `src/bankStore.js`

Object: `bankStore`
- Initializes state from a deep clone of `src/data/data.json` (treating missing `tx.status` as `'settled'`).
- Supports an injectable clock (`() => number`) for deterministic timestamps and `reset(initialState?)` for test isolation.

Function:
`bankStore.getState()`

Returns:
- Defensive snapshot `{ accounts: Array<Account>, transactions: Array<Transaction> }` (`transactions` contains settled transactions only; mutating the returned snapshot does not alter internal store state).

Function:
`bankStore.submitTransfer({ from, to, amount, channel })`

Behavior:
- Validates sender/receiver existence, `from !== to`, finite `amount > 0`, valid `channel` (`'UPI' | 'NEFT' | 'IMPS' | 'RTGS'`), sender `status !== 'frozen'`, and `fromAccount.balance >= amount`.
- Accepted transfers: assigned collision-safe sequential `id` (e.g. `T131`, `T132`, ...), strictly monotonic ISO-8601 UTC `timestamp` (`Math.max(clockMs, lastTxMs + 1)`), and `status: 'settled'`; updates `accounts` balances and `lastActiveDate`, appends `tx` to `state.transactions`, notifies subscribers, and returns `{ ok: true, tx, reason: null }`.
- Rejected transfers: do **not** mutate `accounts` or append to `state.transactions`, and return `{ ok: false, tx: null, reason }`.

Function:
`bankStore.subscribe(fn)`

Behavior:
- Notifies `fn(bankStore.getState())` on every accepted state change and `reset()`, returning an `unsubscribe()` function.

Function:
`bankStore.reset(initialState?)`

Behavior:
- Restores deep-cloned `src/data/data.json` (or `initialState`), resets ID sequence and clock state, and notifies subscribers.

Test expectations:
- Snapshot isolation (`getState()` mutation safety), monotonic timestamps under fixed clock, collision-safe IDs, rejected transfer non-mutation, `subscribe`/`unsubscribe`, `reset()`.

---

## 6. ML Anomaly Scores

File:
`src/data/scores.json`

Requirement:
- Stores one anomaly score between `0` and `1` per account ID as a flat JSON map:
  ```json
  {
    "A01": 0.92,
    "A02": 0.87
  }
  ```

Test expectations:
- Valid JSON, every score is a finite number in `[0, 1]`, keys match account IDs.

---

## 7. Fraud Gym

Module: `src/gym.js`

Function:
`runGym(scenario)`

Inputs:
- `scenario`: `{ id?: string, name?: string, accounts: Array<Account>, transactions: Array<Transaction>, scores?: Record<string, number>, threshold?: number, expectedAccounts?: string[], expectedTrailIds?: string[] }`

Behavior:
- Evaluates `scenario` against unmodified production `detect()` rules (`src/detect.js`) and ML scores (`scenario.scores ?? defaultScores` from `src/data/scores.json`, using `threshold = scenario.threshold ?? 0.5`).
- `hit` calculation:
  - When `expectedAccounts` (non-empty) and/or `expectedTrailIds` (non-empty) are provided:
    - `detectedByRules.hit`: `true` iff all `expectedAccounts` are in `detectedByRules.flaggedAccounts` and (if `expectedTrailIds` given) all `expectedTrailIds` are in `detectedByRules.trailIds`.
    - `detectedByModel.hit`: `true` iff `expectedAccounts` (or endpoints of `expectedTrailIds` if `expectedAccounts` omitted) are all in `detectedByModel.flaggedAccounts`.
  - When neither expected list is provided: `hit = flaggedAccounts.length > 0`.

Returns:
- `detectedByRules`: `{ flaggedAccounts: string[], trailIds: string[], flagCount: number, hit: boolean }`
- `detectedByModel`: `{ flaggedAccounts: string[], scores: Record<string, number>, hit: boolean }`
- `notes`: `string[]`

Error / edge handling:
- Missing/invalid `accounts` or `transactions` throws an explicit `Error`; empty transaction lists return empty flags/scores with `hit: false` and diagnostic `notes`.

Test expectations:
- Verifies production `detect()` output parity, threshold filtering (`score >= threshold`), `hit` accuracy with and without ground-truth expectations, and deterministic `notes`.

---

## 8. F7 Inter-Bank Notice Engine

Module: `src/interbank.js`

Function:
`buildInterbankNotices({ accounts, transactions, trailIds, holds, frozen, nowMs, caseId })`

Inputs:
- `accounts`: `Array<Account>` (required; existing fields `{ id, name, branch, balance, status }`, plus optional `{ bankId?, bankName? }` if supplied by an enriched dataset)
- `transactions`: `Array<Transaction>` (required; normalized per general conventions: settled-only, `from !== to`, sorted by `t` asc then `tx.id` asc)
- `trailIds`: `Set<string> | string[]` (required; normalized to `Set<string>`)
- `holds` *(optional)*: `Array<HoldRow>` from `detect().holds` (`{ id, fraudLinked, hold, legit, mixed }`)
- `frozen` *(optional)*: `Record<string, number>` mapping account ID to freeze time in epoch milliseconds (`number`)
- `nowMs` *(optional)*: `number` (simulated investigation time in epoch ms; never wall-clock `Date.now()`)
- `caseId` *(optional)*: `string | null` (e.g. `'CASE-01'` to scope notice IDs and metadata)

Clarified Deterministic Rules:
1. **Bank & recipient identity (no invented bank identities):**
   - Existing `src/data/data.json` accounts have `branch` and no `bankId`/`bankName`. Notices must **never** fabricate bank names or IDs.
   - Each notice records `accountId`, `accountName` (`account.name`), `branch` (`account.branch ?? null`), `bankId` (`account.bankId ?? null`), and `bankName` (`account.bankName ?? null`).
2. **Hold calculation from `detect().holds`:**
   - Look up `h = holdsById.get(accountId)` when `holds` is provided:
     - If `h` exists and `h.mixed === true`: `mixed = true`, `reviewRequired = true`, `holdAmount = null` (never reports `0` as a precise hold).
     - If `h` exists and `h.mixed === false`: `mixed = false`, `reviewRequired = false`, `holdAmount = Math.max(0, Math.min(h.hold ?? 0, account.balance))` (capped at `account.balance`).
     - If `holds` is omitted or `accountId` is absent from `holds`: `mixed = false`, `reviewRequired = true`, `holdAmount = null` (does not invent separability/hold math outside `detect.js`).
3. **Mutually exclusive `action` rules** (evaluated top-to-bottom; `isFrozen` is `true` iff `frozen && accountId in frozen && frozen[accountId] <= effectiveNowMs`, in which case `frozenAtMs = frozen[accountId]`, else `null`):
   - `'ACCOUNT_LEVEL_REVIEW'`: `mixed === true || holdAmount === null`
   - `'FREEZE_AND_HOLD'`: `mixed === false && holdAmount !== null && isFrozen && holdAmount > 0`
   - `'HOLD_REQUEST'`: `mixed === false && holdAmount !== null && !isFrozen && holdAmount > 0`
   - `'ALERT_ONLY'`: `mixed === false && holdAmount === 0` (no remaining balance to hold, whether frozen or not)
4. **Deterministic calculations (`issuedAt`, `amount`, `totalExposure`, `noticeId`, `priority`):**
   - **`issuedAt`:**
     - If `nowMs` is provided: `effectiveNowMs = nowMs`, `issuedAt = new Date(nowMs).toISOString()`.
     - Else if valid settled non-self transactions exist: `effectiveNowMs = max(Date.parse(tx.timestamp))`, `issuedAt = new Date(effectiveNowMs).toISOString()`.
     - Else (`transactions` empty and `nowMs` omitted): `effectiveNowMs = null`, **`issuedAt = null`** (never `Date.now()`).
   - **Per-account `amount`:** Sum of `tx.amount` over valid trail transactions (`trailSet.has(tx.id)`) with `tx.to === accountId` and `t <= effectiveNowMs`. Notices are generated only for accounts with `amount > 0` (missing account metadata in `accounts` throws `Error`).
   - **`totalExposure`:** Exact sum of `notice.amount` across all generated `notices` (`0` when `notices` is empty).
   - **`totalRecommendedHold`:** Exact sum of `notice.holdAmount` across notices with `notice.holdAmount !== null` (`0` when none).
   - **`noticeId`:** Deterministic string `` `NTC-${caseId ?? 'ALL'}-${accountId}` ``.
   - **`priority`** (`'high' | 'med' | 'low'`, evaluated top-to-bottom):
     - `'high'`: `action === 'FREEZE_AND_HOLD' || amount >= 500000 || (reviewRequired && amount >= 200000)`
     - `'med'`: `action === 'HOLD_REQUEST' || action === 'ACCOUNT_LEVEL_REVIEW' || amount >= 100000`
     - `'low'`: all remaining notices (`'ALERT_ONLY'` with `amount < 100000`)
   - **Sorting:** `priority` (`high` > `med` > `low`), then descending `amount`, then ascending `accountId`.

Validation rules:
- Throws a descriptive `Error` if `accounts` or `transactions` is not an array, if `trailIds` is not a `Set` or `Array`, if `nowMs` (when provided) is not finite, if any `frozen[id]` timestamp is not a finite number, or if a matching trail transaction references a destination `to` missing from `accounts`.
- Every generated notice must satisfy: `amount > 0`, `txIds.length > 0`, `(mixed === true || holdAmount === null) => action === 'ACCOUNT_LEVEL_REVIEW'`, and `holdAmount !== null => 0 <= holdAmount <= account.balance`.
- Empty `trailIds` or zero matching trail transactions returns `{ caseId: caseId ?? null, issuedAt, totalExposure: 0, totalRecommendedHold: 0, notices: [] }`.

Returns:
```ts
{
  caseId: string | null,
  issuedAt: string | null,      // ISO-8601 UTC from simulated nowMs/latest tx, or null when empty & omitted
  totalExposure: number,        // sum of notice trail amounts (INR)
  totalRecommendedHold: number, // sum of non-null holdAmount values (INR)
  notices: Array<{
    noticeId: string,           // deterministic: `NTC-${caseId ?? 'ALL'}-${accountId}`
    accountId: string,
    accountName: string,
    branch: string | null,
    bankId: string | null,      // null unless supplied on account record
    bankName: string | null,    // null unless supplied on account record
    action: 'FREEZE_AND_HOLD' | 'HOLD_REQUEST' | 'ACCOUNT_LEVEL_REVIEW' | 'ALERT_ONLY',
    priority: 'high' | 'med' | 'low',
    amount: number,             // inbound fraud-trail INR into accountId
    holdAmount: number | null,  // separable hold INR, or null if mixed/unavailable
    mixed: boolean,
    reviewRequired: boolean,
    channels: string[],         // sorted unique channels on trail txs into accountId
    txIds: string[],            // sorted trail tx IDs backing this notice
    counterparties: string[],   // sorted unique sender account IDs
    frozenAtMs: number | null,
    issuedAt: string,
    summary: string
  }>
}
```

Test expectations:
- Deterministic output (`noticeId`, `issuedAt`, `priority`, notice ordering) from simulated `nowMs`, plus `issuedAt === null` when `transactions` is empty and `nowMs` is omitted.
- Bank identity preservation (`bankId: null, bankName: null` unless explicitly present on `account`, using `branch` without inventing bank names).
- Separable vs. mixed vs. missing-`holds` handling (`mixed: true` and missing `holds` yield `holdAmount: null`, `reviewRequired: true`, `action: 'ACCOUNT_LEVEL_REVIEW'`).
- All four mutually exclusive `action` branches (`ACCOUNT_LEVEL_REVIEW`, `FREEZE_AND_HOLD`, `HOLD_REQUEST`, `ALERT_ONLY`) and balance cap (`0 <= holdAmount <= account.balance`).
- Empty `trailIds` returns zeroed totals and `notices: []`; malformed `accounts`, `transactions`, `nowMs`, `frozen`, or unknown destination account throws `Error`.

---

## 9. Counterfactuals (Person 3)

Module: `src/counterfactual.js`

Function:
`counterfactuals(alert, dataset)`

Inputs:
- `alert`: Flag object returned by `detect()`
- `dataset`: `{ accounts: Array<Account>, transactions: Array<Transaction> }` (uses settled non-self transactions sorted by `timestamp` then `id`)

Behavior:
- Generates single-input perturbations (`Structuring`, `Hop speed`, `KYC mismatch`, `Dormant spike`, `Cycle detection`, `Pass-through ratio`), validates basic transaction fields on all records (`validateDatasetChange`) while applying chronological, conservation, opening-balance, and overdraft invariants to settled non-self transactions, safely guards empty settled transaction sets before calling `detect()`, and filters out unrealistic candidates.

Returns:
- `Array<{ alertId: number | string, change: string, stillFires: boolean, explanation: string, modifiedDataset?: { accounts: Array<Account>, transactions: Array<Transaction> } }>`

---

## 10. Live ML Evaluation & Evidence Separation (Person 3)

Module: `src/ml.js`

Functions:
- `scoreDataset(dataset, model)`
- `evaluateMlWithEvidence(dataset, model, threshold?, options?)`

Behavior (`scoreDataset`):
- Validates `dataset.accounts` (non-empty array), `model` (`validateModel`: object with non-empty `model.trees` array of valid tree objects, finite `c_max_samples > 0`, and finite `raw_min`/`raw_max`), and settled non-self transactions (`status === undefined || status === 'settled'`, `from !== to`).
- Returns `{}` without fabricating zero or misleading scores from zeroed feature vectors when `accounts` is missing/empty, `model` is missing or invalid, or no valid settled non-self transactions exist.
- Omits any individual account whose computed score is invalid or non-finite (`null`, `NaN`, `±Infinity`) rather than substituting `0`.

Behavior (`evaluateMlWithEvidence`):
- Filters settled non-self transactions (`status === undefined || status === 'settled'`, `from !== to`) and checks for non-empty `accounts` and valid transactions before calling `detect()` or `scoreDataset()`.
- **Empty accounts or empty settled transaction set:** returns `{ available: false, reason, threshold, mlAlerts: [], scoresByAccount: {}, missingScoreAccounts, ruleFlaggedAccounts: [], ruleTrailIds: [] }` without fabricating zero scores.
- **Missing or invalid model** (missing `model`, missing/empty/non-array `model.trees`, malformed tree arrays, or invalid bounds, when no `options.mlScores` override is given): still runs deterministic `detect()` so `ruleFlaggedAccounts` and `ruleTrailIds` remain accurate and separate from ML, while returning `{ available: false, reason, threshold, mlAlerts: [], scoresByAccount: {}, missingScoreAccounts, ruleFlaggedAccounts, ruleTrailIds }`.
- **Missing or non-finite individual account scores** (missing entry, `undefined`, `NaN`, `±Infinity`, or outside `[0, 1]`): never uses a silent `?? 0` fallback. Excludes affected accounts from `scoresByAccount` and `mlAlerts`, records them sorted in `missingScoreAccounts`, and sets a descriptive `reason`. Returns `available: false` if no valid account scores remain (otherwise `available: true` for valid accounts while explicitly surfacing `missingScoreAccounts` and `reason`).
- **Valid model, valid transactions, and complete scores:** returns `{ available: true, reason: null, threshold, mlAlerts, scoresByAccount, missingScoreAccounts: [], ruleFlaggedAccounts, ruleTrailIds }`, linking ML-flagged accounts to rule-detected transaction evidence while keeping ML-only alerts (`mlOnly: true`) distinct from deterministic rule alerts.

---

Important:
- All team members must follow the agreed function shapes.
- Update this document whenever a function shape changes.
- Every engine function must have tests before it is merged.

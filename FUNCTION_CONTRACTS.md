
# Fund Trail Investigator - Function Contracts

These function contracts are agreed interfaces for the project.
All team members must follow these shapes while implementing
their assigned modules.

General conventions across engine modules:
- `trailIds` inputs accept `Set<string>` or `string[]` (normalized internally via `Set`).
- Transaction `status`: missing `tx.status` (e.g. in `src/data/data.json`) is treated as `'settled'`. Only `'settled'` transactions participate in graph/ledger/simulation calculations; self-transfers (`from === to`) are excluded.
- Timestamps (`atMs`, `nowMs`, `frozen[accountId]`) are epoch milliseconds (`number`).
- Existing production detection rules in `src/detect.js` remain unchanged.

---

## 1. Shared Time Graph

Module: `src/timegraph.js`

Function:
`buildTimeGraph(transactions, trailIds)`

Behavior:
- Normalizes `trailIds` to a `Set<string>`, excludes self-transfers (`from === to`) and non-settled transactions.
- Sorts events deterministically by `t = Date.parse(tx.timestamp)` ascending, tie-breaking by `tx.id` ascending.
- Creates one shared vertex per `(accountId, t)`. Same-timestamp transfers are treated as simultaneous; the graph is not claimed to be strictly acyclic when same-timestamp round trips occur. (If strict DAG ordering becomes necessary later, event-order nodes with an explicit ordering rule can be introduced.)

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
- Carry edges represent internal balance retention within an account (`capacity: Infinity` structurally; active carried fraud stock `carryFlow >= 0` during flow evaluation).
- Under a debit-only freeze on `accountId` at `freezeMs`, outgoing transfer edges (`t >= freezeMs`) have `effectiveCapacity = 0`, while incoming transfer edges and carry edges remain open.

---

## 2. Attribution Envelope

Module: `src/attribution.js`

Function:
`envelope(ledger, trailIds, accountId, atMs)`

Behavior:
- Accepts `ledger` as the full `R.ledger` map (`{ [accountId]: { opening, events } }`) and safely supports a single-account `{ opening, events }` object if provided directly.
- Evaluates chronological events up to and including `atMs` (`e.t <= atMs`), using `trailIds` (when provided) to determine fraud-trail membership.
- Treats `opening` funds as non-fraud-attributed (`legit`), accounting for negative opening balances and clamping attributable pools at `Math.max(balance, 0)`.
- Evaluates five accounting/taint policies:
  - `fraudFirst` (lower bound `min`): debits consume fraud funds first.
  - `libr` (Lowest Intermediate Balance Rule, upper bound `max`): debits consume legitimate funds first; retained fraud drops only when `runningBalance < libr`, and later non-fraud credits never replenish prior fraud depletion.
  - `fifo`: queue order (oldest credits spent first).
  - `lifo`: stack order (newest credits spent first).
  - `proRata`: proportional deduction (`fraudPool / totalPool` at each debit).
- Bounds for `fifo`, `lifo`, and `proRata` relative to `[min, max]` must be verified by unit tests rather than assumed.

Returns:
- `min`: `number` (`=== policies.fraudFirst`, `>= 0`)
- `max`: `number` (`=== policies.libr`, `<= Math.max(balance, 0)`)
- `balance`: `number` (running account balance at `atMs`)
- `bands`: `Array<{ t: number, balance: number, min: number, max: number }>` (event-by-event progression for `e.t <= atMs`)
- `witnessMin`: `{ policy: 'fraudFirst', amount: number, steps: Array<{ t: number, txId: string, amt: number, d: 1 | -1, fraud: boolean, balance: number, value: number }> }`
- `witnessMax`: `{ policy: 'libr', amount: number, steps: Array<{ t: number, txId: string, amt: number, d: 1 | -1, fraud: boolean, balance: number, value: number }> }`
- `policies`: `{ fifo: number, lifo: number, proRata: number, libr: number, fraudFirst: number }`

---

## 3. Freeze Simulator

Module: `src/freeze.js`

Function:
`freezeAt(transactions, trailIds, frozen)`

Behavior:
- `frozen` maps account ID to freeze time in epoch milliseconds (`Record<string, number>`).
- Applies debit-only freezes: a transaction is blocked if `tx.from` is in `frozen` and `t >= frozen[tx.from]`.
- No cascading blocked-volume calculation is performed in this version.
- `inFlight` remains `0` unless an explicit channel settlement-lag model and required settlement information exist.

Returns:
- `saved`: `number` (gross directly intercepted outbound fraud-trail INR volume)
- `inFlight`: `number` (`0` under instantaneous settlement)
- `wronglyBlocked`: `number` (gross directly intercepted outbound non-trail INR volume)

Note:
`frozen` maps account ID to freeze time (epoch ms).

---

## 4. Minimum Freeze Set

Module: `src/freeze.js` (or `src/mincut.js`)

Function:
`minFreezeSet(transactions, trailIds, nowMs)`

Behavior:
- Uses simulated investigation time `nowMs` (epoch ms), never wall-clock time.
- Pre-window fraud stock per account (`t < nowMs`):
  `stock0(u) = max(0, sum(trailIn < nowMs) - sum(trailOut < nowMs))`.
- Baseline pass (`S = empty`) for `t >= nowMs` establishes external/root fraud injections on each future trail edge `e = (u -> v, amt)`:
  `inject(e) = max(0, amt - baseStock[u])`, then `baseStock[u] = max(0, baseStock[u] - amt)` and `baseStock[v] += amt`.
- For any candidate freeze set `S` at `nowMs`:
  - If `u` is in `S`: outbound edge `e` is blocked (`flow(e) = 0`) and `stock[u]` stays carried forward.
  - If `u` is not in `S`: `flow(e) = min(amt, stock[u] + inject(e))`, `stock[u] = max(0, stock[u] + inject(e) - amt)`, and `stock[v] += flow(e)`.
- Validity constraint: `S` is valid iff `flow(e) === 0` for every eligible future trail transfer (`t >= nowMs`).
- Objective (Option B): Minimize `accounts.length` among valid freeze sets `S`; break ties by minimizing `wronglyBlocked` (non-trail outbound INR from `S` at `t >= nowMs`), then lexicographically by account ID.

Returns:
- `accounts`: `string[]` (sorted account IDs to freeze at `nowMs`)
- `cutValue`: `number` (total future fraud-trail INR intercepted at `t >= nowMs`, i.e. `sum(amt(e) - flow(e))`)

---

## 5. Simulated Bank Store

Module: `src/bankStore.js`

Object: `bankStore`
- Initializes state from a deep clone of `src/data/data.json` (treating missing `tx.status` as `'settled'`).
- Supports an injectable clock for deterministic timestamps and `reset()` for test isolation.

Function:
`bankStore.getState()`

Returns:
- `accounts`: `Array<Account>`
- `transactions`: `Array<Transaction>` (settled transactions only)

Function:
`bankStore.submitTransfer({ from, to, amount, channel })`

Behavior:
- Validates sender/receiver existence, `from !== to`, finite `amount > 0`, valid `channel`, sender `status !== 'frozen'`, and `fromAccount.balance >= amount`.
- Accepted transfers: assigned collision-safe sequential `id`, strictly monotonic ISO-8601 UTC `timestamp` (`Math.max(clockMs, lastTxMs + 1)`), and `status: 'settled'`; updates `accounts` balances and `lastActiveDate`, appends `tx` to `state.transactions`, and notifies subscribers.
- Rejected transfers: do not mutate `accounts` or append to `state.transactions`.

Returns:
- `ok`: `boolean`
- `tx`: `Transaction | null` (`null` when `ok === false`)
- `reason`: `string | null` (`null` when `ok === true`)

Function:
`bankStore.subscribe(fn)`

Behaviour:
Notifies `fn(state)` on every state change and returns an `unsubscribe()` function.

---

## 6. ML Anomaly Scores

File:
`src/data/scores.json`

Requirement:
Stores one anomaly score between `0` and `1` per account ID as a flat JSON map:
```json
{
  "A01": 0.92,
  "A02": 0.87
}
```

---

## 7. Fraud Gym

Module: `src/gym.js`

Function:
`runGym(scenario)`

Input:
- `scenario`: `{ id?: string, name?: string, accounts: Array<Account>, transactions: Array<Transaction>, scores?: Record<string, number>, expectedAccounts?: string[], expectedTrailIds?: string[] }`

Behavior:
- Evaluates `scenario` against existing `detect()` rules (without altering production detection rules) and ML scores.

Returns:
- `detectedByRules`: `{ flaggedAccounts: string[], trailIds: string[], flagCount: number, hit: boolean }`
- `detectedByModel`: `{ flaggedAccounts: string[], scores: Record<string, number>, hit: boolean }`
- `notes`: `string[]`

---

Important:
- All team members must follow the agreed function shapes.
- Update this document whenever a function shape changes.
- Every engine function must have tests before it is merged.

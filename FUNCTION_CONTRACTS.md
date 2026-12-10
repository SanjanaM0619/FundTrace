
# Fund Trail Investigator - Function Contracts

These function contracts are agreed interfaces for the project.
All team members must follow these shapes while implementing
their assigned modules.

## 1. Shared Time Graph

Function:
buildTimeGraph(transactions, trailIds)

Returns:
- nodes
- edges

## 2. Attribution Envelope

Function:
envelope(ledger, trailIds, accountId, atMs)

Returns:
- min
- max
- balance
- bands
- witnessMin
- witnessMax
- policies

## 3. Freeze Simulator

Function:
freezeAt(transactions, trailIds, frozen)

Returns:
- saved
- inFlight
- wronglyBlocked

Note:
frozen maps account ID to freeze time.

## 4. Minimum Freeze Set

Function:
minFreezeSet(transactions, trailIds, nowMs)

Returns:
- accounts
- cutValue

## 5. Simulated Bank Store

Function:
bankStore.getState()

Returns:
- accounts
- transactions

Function:
submitTransfer({from, to, amount, channel})

Returns:
- ok
- tx
- reason

Function:
subscribe(fn)

Behaviour:
Notifies on every change.

## 6. ML Anomaly Scores

File:
src/data/scores.json

Requirement:
Stores one anomaly score between 0 and 1 per account ID, plus a top-level `_note` string (`"ML score as of initial data (synthetic data)"`).

## 7. Fraud Gym

Function:
runGym(scenario)

Returns:
- detectedByRules
- detectedByModel
- notes

## 8. Counterfactuals

Function:
counterfactuals(alert, dataset)

Returns:
Array of `{ alertId, change, stillFires, explanation }`.

---

Important:
- All team members must follow the agreed function shapes.
- Update this document whenever a function shape changes.
- Every engine function must have tests before it is merged.

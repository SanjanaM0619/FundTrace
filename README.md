# F4 – Dashboard and Interface (Fund Trail Investigator)

An independently runnable frontend project implementing **Person 4's** responsibilities for the Fund Trail Investigator system:

- **F0 – Simulated Bank Dashboard**: Account selector, balance & sent/received history, transfer validation, scripted demo transfers, simulated clock, reset control, and two-window synchronization via `BroadcastChannel` + `localStorage`.
- **Priority Investigation Queue**: Ranked by `Priority = Risk Likelihood × Amount at Risk × Urgency` with transparent weights/assumptions and comparison against raw risk-score ordering.
- **F5 – Evidence View & Investigation Report**: Interactive Cytoscape.js money-trail graph with evidence highlighting, Provable/Contested/Unlinked attribution bands, min/max witness transactions, strict separation of observed facts from model outputs/assumptions/uncertainty, and deterministic Markdown/print report generation (`report.js`).
- **F7 – Bank Inbox**: Displays inter-bank notices (`buildBankNotices` contract), supports acting-bank selection, Acknowledge / Request More Information / Place Simulated Hold actions, follow-up notice threading, and new-notice notifications.
- **S1 – Hash-Chained Audit Log (`audit.js`)**: SHA-256 chained log of actions with integrity verification detecting modified, missing, or reordered entries.
- **S2 – Lien Request Packet (`packet.js`)**: Print-friendly simulated lien packet and CSV export.
- **S3 – CSV Upload & Threshold Sliders (`upload.js`)**: PapaParse CSV validation/import preview plus sliders bound to detection `CONFIG`.
- **S4 – Typology Labels & Masked IDs**: Consistent typology badges (`Cycle Loop`, `Structuring / Smurfing`, `Dormant Spike`, `KYC Mismatch`, `Pass-Through Ratio`, `Hop Speed`) and masked account identifiers across all views.

## Setup & Run

```bash
npm install
npm run dev
```

## Build & Test

```bash
npm test
npm run build
```

## Integration Contracts

All external engine adapter contracts (`detectionAdapter.js`, `attributionAdapter.js`, `noticeAdapter.js`, `priorityAdapter.js`) and `bankStore.js` shapes are documented in [`INTEGRATION_CONTRACTS.md`](./INTEGRATION_CONTRACTS.md).

# Stream-Level Realized Cash-Flow Statements

## Amount Semantics

- All realized movement amounts are computed strictly from canonical, non-reverted indexed ledger events (`DEPOSIT`, `WITHDRAWAL`, `REFUND`, `FEE`) at or before `checkpointLedgerSequence`.
- Amounts are expressed in exact integer base units alongside `assetCode` and `decimals`.
- Every movement line includes ledger provenance: `network`, `transactionHash`, `ledgerSequence`, and `occurredAt` (UTC).

## Why Unrealized Accrual Is Excluded

Stream accrual and claimable balances are time-dependent projections, not settled on-chain transfers. Mixing unrealized accrual into realized cash flow would break ledger auditability and cause period totals to drift between reads. Projected values are therefore isolated under `projections` with `excludedFromRealizedTotals: true`.

## Pagination & Freshness

- Statements support bounded UTC time windows (`from`, `to`) and opaque base64url cursor pagination ordered deterministically by `(ledgerSequence, eventId)`.
- `freshness` reports the exact `checkpointLedgerSequence` and `checkpointCapturedAt` used to build the statement.

# Journal Reconciliation (Accounting)

## Purpose
`POST /v1/accounting/reconciliations/journal` reconciles posted journal totals against the canonical indexed ledger boundary for a fixed snapshot.

This is an audit control. It does **not** compare live API reads to exports (live reads can cross ledger boundaries). It also does **not** treat client submission as on-chain settlement.

## Scope and Boundary
- Scope inputs: `network`, `contractId`, `checkpointLedgerSequence` (and optional `streamId`).
- Boundary: `LedgerCheckpoint.ledgerSequence` is the fixed snapshot cutoff.
- Only `StreamEvent` rows with `ledgerSequence <= checkpointLedgerSequence` are included.
- Amounts are exact base-unit integer strings (`i128`/ledger units). No float conversion.

## Totals
Reported separately:
- `postedTotals.principal` (`CREATED`, `TOPPED_UP`)
- `postedTotals.fees` (`FEE_COLLECTED`)
- `postedTotals.refunds` (`CANCELLED` / refund event types)
- `ledgerTotals.*` (same categories, computed from canonical boundary events)
- `unexplainedVarianceTotal` (base units)

## Variance Types
- `duplicate_source_event`: same `transactionHash` + `eventType` seen more than once at/below boundary. Duplicate is not double-counted.
- `missing_event`: checkpoint `eventsCount` does not match canonical event count at boundary.
- `reverted_checkpoint`: checkpoint is marked reverted; result is variance-detected (fail closed).
- `ledger_count_mismatch`: checkpoint/event-count boundary mismatch.
- `unexplained`: reverted source event excluded from totals or any posted-vs-ledger delta.

## Persistence
Each run is stored in `JournalReconciliation` with:
- scope + source checkpoint (`ledgerHash`, sequence)
- posted/ledger totals (base units)
- variance count and deterministic `resultHash`
- full `resultJson` for reproducible audit evidence

Re-running the same scope/boundary produces the same deterministic hash when inputs are unchanged.

## Operator Procedure
1. Select the checkpoint ledger sequence to reconcile (must be a canonical, non-reverted checkpoint for a clean control).
2. Call:
   ```bash
   curl -sS -X POST "$API/v1/accounting/reconciliations/journal" \
     -H "Authorization: Bearer $TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"network":"testnet","contractId":"C...","checkpointLedgerSequence":123456}'
   ```
3. Confirm response `sourceCheckpoint` matches the intended ledger/hash.
4. If `status` is `matched`, archive the JSON response as control evidence.
5. If `status` is `variance_detected`, follow response handling below.

## Thresholds
- `matched` / `unexplainedVarianceTotal == "0"`: no action.
- Any duplicate/missing/reverted variance: **block close/export** for the affected scope until resolved.
- Non-zero unexplained variance: treat as high-severity accounting incident; do not manually “balance” totals.

## Operator Response
- **Duplicate source event**: inspect indexer ingestion/idempotency for the tx hash + event type; fix ingestion, reindex/replay as approved, rerun reconciliation.
- **Missing event / count mismatch**: verify indexer completeness for the boundary range; backfill missing ledgers, rerun.
- **Reverted checkpoint**: do not use as canonical boundary. Use last non-reverted checkpoint and follow indexer reorg recovery runbook.
- **Unexplained delta**: preserve evidence (`resultJson`, checkpoint hash, event IDs), escalate to backend+finance reviewers before any export/close.

## Evidence to Attach
- Reconciliation request/response JSON (includes `deterministicHash`).
- Checkpoint ledger sequence/hash.
- Focused test output for reconciliation fixtures.
- Migration/API compatibility notes.

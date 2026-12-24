# Accounting Suspense Workflow for Unclassified Chain Events

## Operator Triage Steps

1. Query `GET /v1/accounting/suspense?status=unclassified` to review events routed to suspense (`unknown_event_type` or `malformed_amount`).
2. Inspect the preserved `provenance` (`network`, `contractId`, `transactionHash`, `ledgerSequence`, `rawEventType`, `schemaVersion`) and immutable `rawPayload`.
3. Once finance and engineering confirm the accounting treatment, submit `POST /v1/accounting/suspense/:suspenseId/reclassify` with `targetCategory`, `amountBaseUnits`, `reviewerId`, and `mappingDecisionNote`.

## Impact on Settled Reports

- Unclassified suspense entries are **excluded** from settled totals (`principal`, `withdrawal`, `refund`, `fee`).
- Reclassification creates an auditable `CompensatingPosting` linked to the original `suspenseId` and `sourceEventId` without rewriting or deleting source events.

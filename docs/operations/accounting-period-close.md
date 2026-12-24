# Accounting Period-Close Snapshots

## Close Procedure

- Submit `POST /v1/accounting/periods/:periodId/close` with a named ledger `checkpoint` (`ledgerSequence`, `ledgerHash`), canonical `events`, and `closedBy`.
- Only non-reverted events at or before `checkpoint.ledgerSequence` are included.

## Reopen & Late-Event Adjustment

- Reopening a closed period requires an explicit `reopenReason` and `closedBy`.
- Reopening creates a new snapshot version (`version + 1`) with `supersedesSnapshotId` pointing to the prior snapshot.
- All prior snapshots remain immutable and queryable via `GET /v1/accounting/periods/:periodId/snapshots` for independent version comparison and retention.

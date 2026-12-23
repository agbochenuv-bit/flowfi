# Treasury Liability Aging Buckets

## Liability Inclusion Rules

- **Included**: `active` and `paused` streams with non-zero `remainingLiabilityBaseUnits` at or before each network's snapshot `checkpointLedgerSequence`.
- **Excluded**: `completed`, `cancelled`, and fork-reverted streams.
- **Deduplication**: Each stream is counted at most once per `(network, streamId)`.

## Age-Bucket Semantics

Buckets are versioned (default `v1`: `0-30d`, `30-60d`, `60-90d`, `90d+`) and must be contiguous and non-overlapping. Stream age is computed deterministically from `(asOfTimestamp - createdAt)`.

## Freshness & Multi-Network Aggregation

Each `(network, assetCode)` group reports its `checkpointLedgerSequence`, `checkpointCapturedAt`, `checkpointAgeSeconds`, and `isStale` flag (when checkpoint age exceeds `staleThresholdSeconds`). All totals remain in exact base units.

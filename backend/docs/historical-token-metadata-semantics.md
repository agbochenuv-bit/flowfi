# Historical token metadata semantics

Token display metadata (decimals, issuer, verification status, source and
freshness) explains how an exact base-unit amount is rendered. It is not the
amount itself. Ledger amounts stay in exact base units until the documented
display/export boundary implemented by
`src/services/historical-valuation.service.ts`.

## Observation records

Every display or fiat conversion that is retained for accounting use records a
`TokenMetadataObservation` with:

- `symbol`, `network` — scope of the observation.
- `issuer` — token issuer/contract identity, or `null` when it was not observed.
- `decimals` — integer 0–18, or `null` when it was not observed. Missing
  decimals are explicit; no default is silently substituted in an accounting
  record.
- `verificationStatus` — `verified`, `unverified` or `unknown`.
- `source`, `trustLevel`, `stale`, `staleReason` — provenance and freshness of
  the value at observation time.
- `observedAt` — ISO-8601 time the metadata was observed.
- `id` — deterministic SHA-256 of the canonical observation fields.

Observations are immutable. A later refresh creates a new observation rather
than editing the one attached to an earlier conversion.

## Conversion boundary

`HistoricalValuationLedger.recordConversion` accepts a period, a token amount
in exact base units, an observation and an optional price observation. It
returns a `ValuationConversionRecord` containing:

- the authoritative `amountBaseUnits`;
- `displayAmount` derived with the observed decimals, or `null` when decimals
  were missing;
- `fiatValue` derived with exact integer arithmetic and the observed price, or
  `null` when decimals or price were missing;
- `observationId`, `observedAt` and the full observation provenance;
- optional `priceObservation` with its own source and observation time.

Values are derived once and retained. Recomputing a prior period with current
metadata never overwrites the stored conversion.

The transaction export mapper calls `recordConversion` at the display boundary
for each emitted row. The exported columns keep their existing schema; provenance
and flags are retained in the ledger so a later metadata refresh cannot silently
change a previously exported period.

## Change detection and flags

For a period that already has a conversion, a new observation is compared with
the recorded one:

| Changed observation field | Flag code |
| --- | --- |
| `decimals` | `DECIMALS_CHANGED` or `DECIMALS_MISSING` |
| `issuer` | `ISSUER_CHANGED` or `ISSUER_MISSING` |
| `verificationStatus` | `VERIFICATION_CHANGED` |
| `source`, `trustLevel` or `staleReason` | `PROVENANCE_CHANGED` |
| `stale` becomes true | `METADATA_STALE` |

First-time conversions with missing decimals, a missing issuer or stale
metadata also receive the corresponding flag. Flags are non-destructive: the
original conversion, its derived values and its base units remain authoritative
for the period. A request to record a different base-unit amount for the same
period is rejected with `base_units_changed_for_historical_period`.

Each flag records the current and previous observation ids, the period, the
base-unit amount and the reason. Flag ids are deterministic so repeated scans
do not duplicate flags.

## Operator resolution workflow

1. Review the flagged period in the accounting flag list, including both
   observation ids and the original conversion.
2. Confirm the correct issuer, decimals and verification status against an
   authoritative source (issuer TOML, on-chain contract or curated registry).
3. Decide whether the original statement was correct:
   - If it was correct, waive the flag with an explanatory note and approver.
   - If it was wrong, leave the original conversion intact and issue a corrected
     statement for the period; do not mutate the historical record in place.
4. Call `HistoricalValuationLedger.resolveFlag` with `status`, `approvedBy` and
   `note`. Resolution adds an audit trail only. It never changes
   `amountBaseUnits`, `displayAmount`, `fiatValue` or the observation id.

Unresolved flags must be reviewed before a statement covering the period is
finalized. `resolutionStatus` is `flagged`, `resolved` or `waived`.

## Compatibility and rollout

- Migration `20261222120000_token_metadata_history` is an expand-only step:
  it creates new tables and indexes and does not alter or remove existing
  objects. The schema compatibility gate passes (only the repository's existing
  non-concurrent-index warnings are reported).
- Existing `/v1/tokens` responses are unchanged. This feature adds no required
  request field and no breaking response field.
- The service uses an injectable `HistoricalValuationStore`. Production can
  supply a Prisma-backed implementation for the three new models; tests and
  staged rollouts use the in-memory implementation. A later contract step may
  switch stores without changing conversion or flag semantics.
- Application rollback is safe: older code ignores the new tables, and the
  new code falls back to an empty flag list until the migration is applied.

## Representative reconciliation evidence

Using `backend/tests/fixtures/token-metadata-history.fixture.json`:

| Snapshot | Observation time | Decimals | Base units | Display | Fiat (USD) | Outcome |
| --- | --- | --- | --- | --- | --- | --- |
| Initial | 2026-12-01T00:00:00Z | 7 | 1234567890 | 123.4567890 | 154.320986250000000000 | Recorded |
| Decimals changed to 6 | 2026-12-15T00:00:00Z | 6 | 1234567890 | 123.4567890 | 154.320986250000000000 | `DECIMALS_CHANGED`; original retained |
| Metadata stale | 2026-12-16T00:00:00Z | 7 | 1234567890 | 123.4567890 | 154.320986250000000000 | `METADATA_STALE`; original retained |
| Decimals missing | 2026-12-17T00:00:00Z | null | 1234567890 | null | null | `DECIMALS_MISSING`; no guessed scale |
| Verification changed | 2026-12-18T00:00:00Z | 7 | 1234567890 | 123.4567890 | 154.320986250000000000 | `VERIFICATION_CHANGED`; original retained |

The on-chain amount is `1234567890` base units in every snapshot. Change
detection reports `amountBaseUnitsUnchanged: true` and a differing base-unit
amount for the same period is rejected.

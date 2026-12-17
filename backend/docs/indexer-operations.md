# Indexer Operations Guide

## Late and Out-of-Order Event Handling Policy

Events may be indexed after their ledger time falls into an accounting period that has already been closed. To preserve reproducibility of closed period reports, the indexer must **never** insert such events into the closed period.

### Policy

1. **Detection** — When an event is indexed, compare its ledger time against the accounting period calendar. If the ledger time belongs to a closed period, the event is classified as a *late event*.
2. **Pending adjustment** — Instead of mutating the closed report, create a pending adjustment record that references the original event (provenance) and the policy applied (`late_event_pending_adjustment`).
3. **Attribution** — The adjustment is attributed to the next open accounting period by default. If an authorized reopen of the closed period is performed, the adjustment is attributed to that reopened period instead. The original period close remains immutable in both cases.
4. **Provenance & policy exposure** — Each adjustment record exposes the source event identifier, ledger time, original period, target period, and the policy used for the treatment so downstream reconciliation and auditors can trace the decision.
5. **Exact base units** — Ledger amounts are stored and reconciled in exact base units. Conversion to display/export units happens only at a documented display/export boundary. A client submission is never treated as equivalent to on-chain settlement.

### Ordering within one ledger

Events sharing the same ledger are ordered deterministically by ledger sequence and event identifier. Replays of already-indexed events are idempotent and must not create duplicate adjustments.

## Operator Checklist

- [ ] Confirm the accounting period calendar is loaded before indexing.
- [ ] Verify late events produce pending adjustment records rather than edits to closed reports.
- [ ] Confirm each adjustment exposes provenance (source event, ledger time) and the policy applied.
- [ ] Confirm adjustments are attributed to the next open period unless an authorized reopen was explicitly recorded.
- [ ] Verify the original period close record is unchanged after late-event processing.
- [ ] Replay a sample of events and confirm no duplicate adjustments are created.
- [ ] Confirm amounts remain in exact base units through reconciliation; only convert at the display/export boundary.
- [ ] Confirm client submissions are not recorded as on-chain settlement.

## Migration / API Compatibility Notes

- Schema changes for pending adjustment records should be rolled out in compatible steps: add nullable columns/tables first, backfill, then enforce constraints.
- Existing closed period reports remain readable and unchanged; late-event adjustments are additive records.

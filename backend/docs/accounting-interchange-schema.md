# Accounting Interchange Schema — Source-Event Lineage

Issue #403 extends the accounting interchange format so every exported journal
line carries a direct, queryable path to the original chain event and the rule
that transformed it into a ledger entry. Provenance in the export header alone
is not sufficient: individual adjustments and reversals must remain traceable
after a batch is finalized.

## Per-line lineage fields

Every journal line includes the following fields. They are always emitted
together; a line with any missing field is never exported.

| Field | Type | Meaning |
| --- | --- | --- |
| `eventId` | string | Immutable identifier of the indexed chain event. |
| `transactionHash` | string | Hash of the successful transaction that emitted the event, lowercase hex. |
| `ledgerSequence` | integer | Ledger in which the event was closed (non-negative safe integer). |
| `network` | string | Network the event was indexed from. |
| `mappingRuleVersion` | string | Version of the rule that mapped the event to this line. |

The line also carries a deterministic `id` derived from exactly these five
values. `amountBaseUnits` remains an exact signed integer string in base
units; no floating point, rounding, or display conversion happens at this
boundary.

### Reversal fields

A reversing entry keeps its own complete lineage and additionally carries:

| Field | Type | Meaning |
| --- | --- | --- |
| `reversal.kind` | `"reversing-entry"` | Marks the line as a voiding entry. |
| `reversal.reversesEventId` | string | Immutable source-event id of the original line. |
| `reversal.reversesLineId` | string | Deterministic id of the original line. |

The original line is never mutated or removed. This makes the reversal
explicit while preserving the original line's stable identity.

## Stability guarantees

- **Identical re-exports are byte-stable for lineage.** Re-running an export
  with the same source events, network, and mapping-rule version produces the
  same line ids, lineage fields, reversal links, batch id, and batch digest.
  Wall-clock export timestamps are informational and excluded from all ids and
  digests.
- **Replays preserve ids.** A replayed or selectively re-exported line keeps
  its deterministic id; no duplicate line is created.
- **Lineage is immutable once exported.** A mapping-rule change produces a new
  `mappingRuleVersion` and therefore new line ids; it never rewrites the
  provenance of a previously exported line.
- **Reversals are additive.** Linking a reversing entry does not change the
  lineage or id of the line it reverses.
- **Ambiguity is indistinguishable from absence from a consumer's point of
  view:** neither is ever exported.

## Fail-closed behavior

An export is atomic with respect to resolution. Before any line is persisted,
the service resolves every source event by its immutable id:

- `SOURCE_EVENT_MISSING` — the event id cannot be resolved. No line is
  emitted for it, and the batch is rejected.
- `SOURCE_EVENT_AMBIGUOUS` — the id resolves to conflicting provenance or
  appears twice in one batch. The service refuses to choose an arbitrary
  event and rejects the batch.
- `SOURCE_EVENT_LINEAGE_INCOMPLETE` — one of the five lineage fields is
  missing or invalid. No placeholder or inferred value is substituted.
- `INVALID_BASE_UNITS` — the amount is not an exact integer string. The line
  is rejected rather than coerced.

A client submission is never equivalent to on-chain settlement; only fully
resolved, finalized lines are exposed to consumers.

## Query path

Consumers can resolve a line back to its event by its stable id through
`AccountingJournalLineageService.getLineage(lineId)`, or query persisted rows
in the additive `AccountingJournalLineage` table by `journalLineId`,
`eventId`, or `(transactionHash, ledgerSequence)`.

## Compatibility and rollout

- The schema change is an **additive expand step**: a new table with unique and
  lookup indexes is created; no existing table, column, or export field is
  altered or removed.
- Lineage fields on existing export line objects are additive. Consumers that
  ignore unknown fields keep working unchanged.
- Existing statements without per-line lineage remain valid historical
  artifacts; only newly generated lines are required to carry lineage.
- A later contractive step (removing header-only provenance) is intentionally
  out of scope for this rollout.

## Evidence

The golden lifecycle fixture at `tests/fixtures/source-event-lineage.fixture.json`
enumerates each lifecycle event, its expected deterministic line id, and the
expected reversal link. `tests/source-event-lineage.test.ts` asserts lineage
for every fixture line, stable re-exports, explicit reversals, the query path,
and fail-closed rejection of missing, ambiguous, and incomplete source events.

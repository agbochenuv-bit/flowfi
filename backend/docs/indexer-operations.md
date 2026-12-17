# Indexer Operations

## Deterministic Event-to-State Reconstruction Audit

Stream rows are projections of canonical `StreamEvent` history. To prove a
projection can be rebuilt from events and to locate the first divergence, the
indexer exposes a deterministic reconstruction audit.

### What the audit does

- Selects a single stream and a pinned checkpoint (event sequence / ledger
  position).
- Replays the ordered canonical `StreamEvent` rows up to that checkpoint using
  the same contract rules as the projection (pause, dispute, refund, top-up,
  completion).
- Compares each reconstructed field against the persisted stream projection and
  returns field-level differences, reporting the **first divergence** in event
  order.
- Preserves exact chain provenance (event id, ledger, transaction hash, log
  index) for every replayed event so results are reproducible.

### Read-only by default

The audit never mutates persisted state. It runs read-only unless an explicit,
separately authorized repair action is requested. Repair is an audited action:
it records who requested it, the checkpoint used, and the field-level diff that
justified the change.

### Cost limits and bounded work

- Replay is bounded to a single stream and a pinned checkpoint; it does not scan
  the full event log.
- A maximum event window is enforced per audit run. If the requested checkpoint
  exceeds the bound, the audit fails closed rather than returning a partial
  result.
- Results are only reported as canonical when the full bounded window was
  replayed successfully. Best-effort or truncated replays are never presented as
  canonical.

### Interpreting results

- **No differences**: the persisted projection matches the reconstructed state
  at the checkpoint.
- **Differences reported**: the first divergence identifies the earliest event
  where reconstruction and persisted state disagree; later differences are
  downstream effects.
- **Incomplete / failed**: the audit could not complete within bounds or hit a
  missing/inconsistent event; treat as non-canonical and investigate before any
  repair.

### Safe repair workflow

1. Run the audit read-only at the target checkpoint and capture the diff and
   provenance.
2. Confirm the first divergence against the canonical event history.
3. Only after review, trigger the explicit audited repair action, which records
   the actor, checkpoint, and diff.
4. Re-run the audit to confirm the projection now matches reconstruction.

### Authorization

Audit and repair respect existing authorization boundaries; repair requires an
admin-level audited action and is never triggered implicitly by an audit run.

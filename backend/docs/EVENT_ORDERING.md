# Stream Event Ordering & Export Completeness

This document describes how the accounting export validates that a stream's
event history is complete before a batch is finalized, and how operators
should triage sequence gaps.

## Canonical lifecycle model

A stream's financial lifecycle is defined by the contract event model. For a
stream to be considered *complete*, the following events must be present and
ordered correctly:

1. **Creation** — the stream was created (initial funding).
2. **Funding / top-ups** — every funding event that increased the stream
   balance.
3. **Withdrawals** — every withdrawal event that decreased the stream
   balance.
4. **Terminal event** — exactly one terminal event (cancel, complete, or
   equivalent) that closes the stream.

Each event carries a monotonically increasing sequence number per stream.
Completeness is proven by verifying that the observed sequence numbers form a
contiguous range from the creation event through the terminal event, with no
unexplained gaps.

## Gap classification

When validating a batch, sequence anomalies are classified separately so that
operators can distinguish real data loss from expected conditions:

- **Unsupported schema** — the event payload does not match a known contract
  event schema. This is *not* a sequence gap; it indicates an indexer/contract
  version mismatch and should be triaged against the deployed contract ABI.
- **Late indexing** — a sequence number is missing but the indexer cursor has
  not yet advanced past the expected block range. This is ordinary lag and is
  resolved by waiting for the indexer to catch up; it must not be treated as a
  permanent gap.
- **Unexplained gap** — a sequence number is missing while the indexer cursor
  has advanced beyond the block range where that event should have appeared.
  This indicates a partial history and must block finalization.

## Finalization rules

- A batch **must not be finalized** if any stream in the batch has an
  unexplained gap in its financial sequence.
- Finalization may proceed only when every stream's sequence is proven complete
  (contiguous from creation through terminal event), or when an **auditable
  exception** is recorded. An exception must capture the stream id, the missing
  sequence range, the operator identity, a justification, and a timestamp.
- Duplicated terminal events are treated as an anomaly: a stream must have
  exactly one terminal event. A second terminal event blocks finalization and
  requires an auditable exception.

## Amount handling

Ledger amounts are kept in exact base units throughout indexing, validation,
and persistence. Conversion to a display/export representation happens only at
the documented export boundary. A client submission is never treated as
equivalent to on-chain settlement; only confirmed on-chain events contribute to
sequence completeness and balances.

## Triage steps for sequence gaps

1. Confirm the gap classification (unsupported schema vs. late indexing vs.
   unexplained gap) using the validation report attached to the batch.
2. For **unsupported schema**, verify the indexer's contract ABI matches the
deployed contract version and re-index if needed.
3. For **late indexing**, wait for the indexer cursor to advance past the
   expected block range and re-run validation.
4. For **unexplained gaps**, inspect the source chain for the missing sequence
   range (creation, top-up, withdrawal, or terminal event). If the event exists
   on-chain, re-index the affected block range. If it does not exist, record an
   auditable exception with the evidence before finalizing.
5. For **duplicated terminal events**, identify the duplicate source and
   reconcile before finalizing; record an auditable exception if the duplicate
   cannot be removed.

## Test fixtures

Validation should be covered by fixtures for:

- missing creation event,
- missing top-up event,
- missing withdrawal event,
- duplicated terminal event,
- delayed sequence completion (late indexing that resolves).

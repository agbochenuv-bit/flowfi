# Payroll Settlement Reconciliation Guide

This guide describes how FlowFi reconciles planned organization payroll obligations against confirmed on-chain stream transactions pinned to a deterministic ledger checkpoint.

## Settlement States

| State | Meaning | Included in `confirmedBaseUnits`? |
| --- | --- | --- |
| `confirmed` | Exactly one non-reverted on-chain transaction matched the obligation at or before the checkpoint ledger sequence. | Yes |
| `missing` | No on-chain transaction was observed at or before the checkpoint (even if a client submitted a transaction hash). | No |
| `failed` | An on-chain transaction was observed with `status: failed`. | No |
| `pending` | An on-chain transaction was observed with `status: pending` and is not yet finalized. | No |
| `duplicate` | More than one confirmed on-chain transaction matched the same obligation; excess amount is reported in `duplicateExcessBaseUnits`. | Primary only; excess tracked separately |

## Base-Unit & Checkpoint Guarantees

- All monetary amounts are computed and returned in exact integer base units (`BigInt` serialized as strings).
- Client submission (`submittedTxHash`) is never treated as settlement confirmation.
- Reports are pinned to `checkpoint.ledgerSequence` and `checkpoint.ledgerHash` so late-indexed transactions do not silently alter historical reports.

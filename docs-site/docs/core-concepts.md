---
title: Core concepts
---

# Core concepts

## Streams

A **stream** is an escrowed payment that unlocks over time. The contract
records sender, recipient, token, deposited amount, withdrawn amount, and an
unlock curve. Three curves ship today:

| Curve | Releases | Typical use |
|---|---|---|
| `Linear` | `rate_per_second` continuously | Salaries, subscriptions |
| `StepTranches` | lump sums at absolute timestamps | Grants with payout dates |
| `HybridCliffLinear` | cliff lump sum + linear tail | Vesting with a lock-up |

## Claimable vs withdrawn

`claimable = unlocked(schedule, now) − withdrawn`. Withdrawal transfers the
claimable amount and never reverts funds that already accrued. Pausing freezes
accrual at `paused_at`.

## Token identity and verification

Asset symbols and names are display hints, not unique identifiers. Review the
network and canonical contract/issuer address before selecting an asset.
Metadata status is distinct from identity: unknown, stale, and quarantined
metadata must remain visible, and a quarantined asset cannot be selected.
Changing the selected network or contract requires a renewed review. Source and
refresh timestamps explain where the displayed metadata came from; they do not
change on-chain amounts or establish settlement.

## Recovering from transaction errors

Use machine-readable error codes for next steps: reconnect or switch networks
when wallet context is invalid, add funds or approve allowance when required,
and refresh/review the stream after a stale-state response. Retry is offered
only for known failures whose outcome is definitive. If submission status is
unknown or an error code is not recognized, check the transaction reference and
reconcile with the network before starting another write; an uncertain result
must never trigger an automatic duplicate transaction.

## Conditional streams (#1482)

`create_conditional_stream` escrows funds against `ConditionalMilestone`
tranches whose `UnlockCondition` is a time gate, an oracle price target, or a
signed oracle attestation. Nothing unlocks by time alone: a condition must be
verified via `verify_and_unlock_milestone`, which promotes the tranche into
the normal step-unlock flow.

## Protocol guards

- **Fee circuit breaker** — `set_protocol_pause` (admin + guardian) halts
  stream creation and withdrawal protocol-wide.
- **Emergency guardian** — a second key that can pause if the admin key is
  compromised.
- **Storage TTLs** — persistent entries are bumped on access so live streams
  never expire; see [storage & TTLs](/contracts/storage-ttl).

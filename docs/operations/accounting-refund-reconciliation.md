# Stream Refund & Cancellation Reconciliation

## Accounting Treatment

Each stream lifecycle component is reconciled independently in exact base units:
- `deposited`: Original principal deposited into the stream.
- `withdrawn`: Accrued beneficiary claims actually withdrawn on-chain.
- `refunded`: Sender funds returned on cancellation or dispute resolution.
- `fees`: Protocol fees collected.

## Balance Equation

`deposited === withdrawn + refunded + fees`

Any non-zero `variance` or unlinked `REFUNDED` event (missing preceding `CANCELLED` / `DISPUTE_APPROVED` / `DISPUTE_REJECTED` event) marks the reconciliation as `variance_detected` with explicit warnings.

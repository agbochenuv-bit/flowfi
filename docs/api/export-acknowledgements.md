# Export Consumer Acknowledgements & Delivery Reconciliation

## Transport vs. Accounting Acceptance

An HTTP `2xx` response from a webhook endpoint or a completed file download confirms **transport-level delivery** only. It does not guarantee that the downstream ERP or accounting system parsed, validated, and posted the batch.

FlowFi separates these two concerns:
1. **Delivery Attempts**: Track transport-level sends (`webhook`, `file_download`, `s3_push`) and HTTP status codes.
2. **Consumer Acknowledgements**: Track explicit accounting acceptance (`acknowledged`) or rejection (`rejected`) tied to a finalized `batchId` and its exact `contentDigest`.

## Acknowledgement Protocol

- Endpoint: `POST /v1/exports/batches/:batchId/acknowledgements`
- Required fields: `consumerId`, `contentDigest`, `decision` (`acknowledged` | `rejected`), plus `rejectionReason` when rejecting.
- **Idempotency**: Re-submitting the same `(batchId, consumerId, contentDigest, decision)` returns `200 OK` with `idempotentReplay: true`.
- **Integrity**: Acknowledgements for unfinalized batches or mismatched `contentDigest` values fail with `409 Conflict`.
- **Reconciliation View**: `GET /v1/exports/reconciliations/deliveries` lists `outstanding`, `rejected`, and `acknowledged` states per consumer.

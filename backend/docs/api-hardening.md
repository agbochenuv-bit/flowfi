# API Hardening

This document describes the externally observable behavior, migration path, rollout strategy, and operational impact of six API hardening features:

1. Versioned error envelope and stable machine-readable error codes
2. Principal-aware rate limits for expensive operations
3. Stable cursor pagination for stream and event history
4. Idempotency keys for retryable stream commands
5. Reusable webhook signature verification (SDK helper)
6. Explicit API freshness budgets for financial read endpoints

All features are additive and preserve existing public interfaces unless explicitly noted. Where behavior changes, a versioned compatibility plan is provided.

---

## 1. Versioned Error Envelope and Stable Codes

### Externally Observable Behavior

All REST error responses now use a single documented envelope:

```json
{
  "error": {
    "code": "STREAM_NOT_FOUND",
    "message": "The requested stream does not exist.",
    "requestId": "req_01HZX8...",
    "details": [
      { "field": "streamId", "issue": "not_found" }
    ]
  }
}
```

- `code` — a stable, machine-readable identifier. Codes are part of the public contract and will not change meaning within a major API version. New codes may be added at any time; clients must treat unknown codes as a generic failure.
- `message` — a safe, human-readable description. Internal exception text, stack traces, database errors, and upstream provider messages are **never** included.
- `requestId` — a correlation ID that matches the `X-Request-Id` response header and server logs. Clients should log this value and include it in support requests.
- `details` — present for validation failures. A consistent array of `{ field, issue }` objects. Absent for non-validation errors.

### Stable Code Families

| Family | Example codes |
| --- | --- |
| Validation | `VALIDATION_FAILED`, `INVALID_CURSOR`, `IDEMPOTENCY_KEY_REUSED` |
| Authentication / authorization | `UNAUTHENTICATED`, `FORBIDDEN` |
| Not found | `STREAM_NOT_FOUND`, `EVENT_NOT_FOUND` |
| Rate limiting | `RATE_LIMITED` |
| Conflict | `CONFLICT`, `IDEMPOTENCY_IN_PROGRESS` |
| Freshness | `FRESHNESS_BUDGET_EXCEEDED` |
| Internal | `INTERNAL_ERROR` |

`INTERNAL_ERROR` is the only code returned for unexpected server-side failures. The associated `message` is always a fixed, generic string.

### Migration and Rollout

- The envelope is introduced under the API version header. Clients that do not send a version header receive the legacy error shape during the deprecation window.
- The legacy shape is deprecated and will be removed at the next major version. Clients should migrate to reading `error.code` rather than parsing `message`.
- Validation error `details` replace the previous ad-hoc field error format; both are emitted during the transition window.

### Operational Impact

- Error responses are logged with the same `requestId`, enabling end-to-end correlation.
- Internal exception text is redacted at the serialization boundary; contract tests assert that no internal text leaks for representative errors across all route families.

---

## 2. Principal-Aware Rate Limits

### Externally Observable Behavior

Rate limits are applied per principal (authenticated account) where available, falling back to client IP for anonymous callers. Expensive operations have dedicated per-route budgets:

| Operation family | Scope | Budget (example) |
| --- | --- | --- |
| Account mutations | per account | 30 / minute |
| Exports | per account | 5 / minute |
| Analytics queries | per account | 60 / minute |
| Replay | per account | 10 / minute |
| Webhook management | per account | 20 / minute |
| Anonymous (any route) | per IP | 60 / minute |

When a limit is exceeded, the API returns HTTP `429` with the standard error envelope:

```json
{
  "error": {
    "code": "RATE_LIMITED",
    "message": "Too many requests. Please retry later.",
    "requestId": "req_01HZX8..."
  }
}
```

The response includes:

- `Retry-After` — seconds until the caller may retry.
- `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` — standard informational headers.

### Proxy Trust Behavior

Forwarding headers (`X-Forwarded-For`, `Forwarded`) are honored **only** when the request originates from a configured trusted proxy. Untrusted callers cannot influence their rate-limit identity by spoofing these headers; such requests are attributed to the connecting peer address.

### Safe Fallback

If the rate-limit store (Redis) is unavailable, the API fails **open** for read operations and applies a conservative in-process fallback budget for expensive write operations, so that a store outage does not cause a full denial of service. Fallback activation is logged and surfaced via operational metrics.

### Migration and Rollout

- IP-only limits remain in effect for anonymous callers; authenticated callers gain principal-scoped budgets. No client change is required.
- Budgets are configurable per deployment and may be tuned without a version bump.

### Operational Impact

- Counters are shared across instances via Redis, so limits are enforced globally rather than per instance.
- Spoofed forwarding headers from untrusted sources are ignored and counted against the peer address.
- Redis outages trigger the documented fallback; dashboards alert on fallback activation.

---

## 3. Stable Cursor Pagination

### Externally Observable Behavior

High-volume stream and event history endpoints support opaque cursor pagination:

```
GET /streams?limit=50&cursor=<opaque>
```

Responses include:

```json
{
  "items": [ ... ],
  "nextCursor": "<opaque>",
  "hasMore": true
}
```

- `cursor` is opaque and must be passed back verbatim. Clients must not parse or construct cursors.
- `limit` is bounded; out-of-range values are clamped or rejected with `VALIDATION_FAILED`.

### Ordering Guarantees

- Results are ordered deterministically by `(createdAt, id)` — timestamp first, then a unique tiebreaker — so that rows with equal timestamps are never reordered between pages.
- Across page boundaries, no row is skipped or duplicated, including under concurrent inserts. Newly inserted rows that sort after the cursor position appear on subsequent pages; rows inserted before the cursor position are not retroactively included.

### Signed, Query-Bound Cursors

Cursors are tamper-evident and bound to the query that produced them. Each cursor is an opaque token whose payload is authenticated with an HMAC-SHA256 signature using a server-held secret (rotatable via key id). The signed payload covers:

- the ordering position (`createdAt`, `id`),
- the originating query context: normalized filters, sort order, and network/chain id,
- an issued-at timestamp and an expiry timestamp,
- a cursor format version and signing key id.

Because the query context is inside the signed payload, a cursor cannot be reused against a different query. Presenting a cursor whose embedded filters, sort order, or network do not match the current request is rejected. Clients must not attempt to modify or reconstruct cursors; doing so invalidates the signature.

### Cursor Errors

All cursor failures return HTTP `400` with the standard error envelope and the stable code `INVALID_CURSOR`. The `message` distinguishes the cause for operators while remaining safe for clients:

| Condition | `code` | `message` (stable) |
| --- | --- | --- |
| Malformed / undecodable token | `INVALID_CURSOR` | `Cursor is malformed. Restart pagination from the first page.` |
| Signature mismatch (tampered) | `INVALID_CURSOR` | `Cursor signature is invalid. Restart pagination from the first page.` |
| Expired token | `INVALID_CURSOR` | `Cursor has expired. Restart pagination from the first page.` |
| Query mismatch (filters/sort/network) | `INVALID_CURSOR` | `Cursor does not match the current query. Restart pagination from the first page.` |

Clients should treat any `INVALID_CURSOR` response identically: discard the cursor and restart from the first page. The specific message is informational and may be refined without a version bump; the `code` is stable.

---

## 6. Explicit API Freshness Budgets for Financial Read Endpoints

### Externally Observable Behavior

Financial read endpoints (balances, summaries, and snapshots) accept an optional `maxStaleness` query parameter expressing the maximum acceptable lag between the chain's observed checkpoint and the data being returned:

```
GET /accounts/:id/balance?maxStaleness=30s
GET /accounts/:id/summary?maxStaleness=120
```

- `maxStaleness` is a bounded duration. Accepted forms are a positive integer number of seconds (e.g. `120`) or a duration string with `s`/`m`/`h` units (e.g. `30s`, `5m`, `1h`).
- Bounds: minimum `1s`, maximum `24h`. Values outside the bounds, non-numeric input, zero, or negative values are rejected with HTTP `400` and `VALIDATION_FAILED`.
- When `maxStaleness` is omitted, the endpoint preserves its existing behavior and returns the newest available data with freshness metadata attached.

### Freshness Failure

When the observed lag exceeds the requested budget, the request fails rather than returning outdated data. The response uses HTTP `409` with the standard error envelope and the stable code `FRESHNESS_BUDGET_EXCEEDED`:

```json
{
  "error": {
    "code": "FRESHNESS_BUDGET_EXCEEDED",
    "message": "The requested data is staler than the allowed freshness budget.",
    "requestId": "req_01HZX8...",
    "details": [
      { "field": "observedCheckpoint", "issue": "12345678" },
      { "field": "observedLagSeconds", "issue": "45" },
      { "field": "maxStalenessSeconds", "issue": "30" }
    ]
  }
}
```

The failure always reports the observed checkpoint and the observed lag so callers can decide whether to retry or relax their budget. No partial or best-effort payload is returned alongside a freshness failure.

### Consistent Semantics

The same freshness check applies uniformly across:

- **Direct reads** — the checkpoint is read from the chain/indexer state at request time.
- **Cached reads** — a cache entry is only served if its recorded checkpoint satisfies the budget; otherwise the request is revalidated against the source or fails with `FRESHNESS_BUDGET_EXCEEDED`.
- **Multi-resource reads** — the effective checkpoint is the minimum (oldest) checkpoint across all resources in the response, so a single stale resource cannot be masked by fresher siblings.

### Provenance and Authorization

- Freshness checks never alter chain provenance: responses continue to carry the exact chain/network identifier and checkpoint that produced the data.
- Existing authorization boundaries are unchanged; `maxStaleness` does not grant access to data the caller could not otherwise read.
- If the upstream RPC is unavailable, the endpoint fails with the existing upstream error code rather than returning cached data as canonical.

### Migration and Rollout

- `maxStaleness` is optional and additive; clients that do not send it see no behavior change.
- `FRESHNESS_BUDGET_EXCEEDED` is a new stable code in the freshness family; clients should treat it as a retryable-or-relax condition.

### Operational Impact

- Freshness failures are logged with the observed checkpoint and lag for monitoring.
- Cache hit rates may decrease for callers with tight budgets; this is expected and bounded by the requested budget.

# Authentication & Authorization

This document describes the roles, separation-of-duties rules, and audit evidence retention for accounting period close and correction approvals.

## Accounting Approval Roles

Period close and material correction actions are governed by four distinct capabilities rather than a single admin role:

| Capability | Description |
| --- | --- |
| `accounting:close:prepare` | Prepare a period close or correction request, including the proposed ledger impact. |
| `accounting:close:review` | Review a prepared request and record review findings. |
| `accounting:close:approve` | Approve a reviewed request so it can be applied. |
| `accounting:close:reject` | Reject a prepared or reviewed request with a recorded rationale. |

Correction actions use the equivalent `accounting:correction:*` capabilities. A user may hold multiple capabilities, but the separation-of-duties rules below still apply.

## Separation of Duties

- **No self-approval.** The user who prepared a request cannot review or approve the same request. The approver must be a distinct reviewer from the preparer.
- **Distinct reviewer for high-impact changes.** For configured high-impact changes (for example, period close or corrections above a configured threshold), the reviewer and approver must be different users from the preparer and from each other where the configuration requires independent review.
- **Rationale is mandatory.** Every review, approve, and reject decision must persist a non-empty rationale alongside the decision, actor, and timestamp.
- **Replay protection.** A decision transition can only be applied once per request state. Replayed or out-of-order transitions are rejected.

## Server-Side Enforcement

Authorization is enforced on the server for every state transition:

1. The caller must hold the capability required for the transition (`prepare`, `review`, `approve`, or `reject`).
2. The separation-of-duties checks are evaluated against the persisted request state and actor identity.
3. Missing or empty rationale is rejected before any state change is persisted.
4. Each transition emits an auditable event containing the request id, action, actor, rationale, and timestamp.

Client submissions are never treated as on-chain settlement. Ledger amounts remain in exact base units until a documented display/export boundary.

## Audit Evidence Retention

- Prepare, review, approve, and reject events are retained as immutable audit records.
- Each record includes the actor identity, capability used, decision rationale, request id, and timestamp.
- Audit records are retained according to the organization's financial record retention policy and must not be mutated or deleted by application code.
- Role changes that affect approval capabilities are themselves auditable events.

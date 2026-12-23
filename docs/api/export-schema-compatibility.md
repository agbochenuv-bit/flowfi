# Finance Export Schema Compatibility & Deprecation Policy

## Compatibility Rules

- **Backward-compatible (no version bump required)**: Adding optional fields (`required: false`).
- **Breaking (requires new major `exportVersion` + non-empty `migrationNote`)**:
  - Removing any existing field
  - Changing a field's `type`, `unit` (e.g., `base_units`), or `nullable` contract
  - Narrowing allowed `enumValues`
  - Adding a new `required: true` field

## Deprecation Policy

1. New breaking export versions are introduced alongside the previous major version for a minimum 90-day overlap window.
2. Consumers must be notified with a machine-readable migration note and validated fixtures before the older version is retired.

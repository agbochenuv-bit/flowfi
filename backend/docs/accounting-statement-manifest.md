# Accounting Statement Manifest

Every downloadable accounting statement file is accompanied by a detached
manifest that lets consumers verify application-level completeness. Transport
integrity (e.g. a successful download or matching `Content-Length`) does not
prove that every exported row arrived intact.

## Manifest format

The manifest is a JSON document delivered alongside the statement file (for
example as a sibling `.manifest.json` download or a response header). It has
the following shape:

```json
{
  "version": 1,
  "statementId": "stmt_01HZX...",
  "format": "csv",
  "rowCount": 1284,
  "totals": {
    "BTC": "123456789",
    "USDC": "98765432100"
  },
  "sourceCheckpoint": {
    "ledgerSequence": 482910,
    "checkpointHash": "0xabc123..."
  },
  "digest": {
    "algorithm": "sha256",
    "value": "0xdeadbeef..."
  }
}
```

### Fields

- `version` — manifest schema version. Consumers should reject unknown major
  versions.
- `statementId` — identifier of the statement the manifest describes.
- `format` — export format of the statement file (`csv`, `jsonl`, ...).
- `rowCount` — exact number of data rows in the statement file, excluding the
  header row.
- `totals` — exact per-asset totals keyed by asset symbol. Amounts are
  **base units** (integer strings), never floating point or display-rounded
  values. A missing asset key means zero rows for that asset.
- `sourceCheckpoint` — the ledger checkpoint the export was computed from, so
  consumers can reconcile against a known chain/ledger position.
- `digest` — cryptographic digest of the statement file bytes. `algorithm`
  names the hash function and `value` is the hex-encoded digest.

## Computing totals

Totals are computed from the exported rows using exact base units:

1. Parse each exported row's amount as an integer in the asset's base unit.
2. Sum per asset using arbitrary-precision integer arithmetic.
3. Serialize totals as decimal integer strings.

Ledger amounts stay in exact base units until the documented display/export
boundary. A client submission is never equivalent to on-chain settlement and
must not be treated as such when reconciling totals.

## Validation before delivery

Before a statement file is offered for download, the exporter validates the
manifest against the generated rows:

- `rowCount` equals the number of exported data rows.
- `totals` equals the per-asset sums recomputed from the exported rows.
- `digest.value` equals the digest of the serialized file bytes.
- `sourceCheckpoint` is present and matches the checkpoint used for the export.

If any check fails, delivery is aborted rather than serving an unverifiable
file.

## Verifying a downloaded statement

A small verifier is provided to check a statement file against its manifest.
It reports mismatched row count, digest, or totals:

```ts
import { verifyStatementManifest } from "../src/services/accountingExport.service";

const result = verifyStatementManifest(statementFileBytes, manifest);

if (!result.ok) {
  for (const mismatch of result.mismatches) {
    console.error(`verification failed: ${mismatch.field}`, mismatch);
  }
  process.exit(1);
}

console.log("statement verified", result.rowCount, result.totals);
```

`verifyStatementManifest` recomputes the digest, row count, and per-asset
totals from the statement bytes and compares them to the manifest. It returns
`{ ok: true, rowCount, totals }` on success, or `{ ok: false, mismatches }`
listing each field that did not match (`digest`, `rowCount`, or `totals`).

## Source-event lineage

Every exported journal line now carries its own immutable source-event
lineage — event id, transaction hash, ledger sequence, network, and mapping
rule version — rather than relying on header-only provenance. Line ids are
deterministic from those fields, so identical re-exports are stable and
reversals link explicitly to the original line without rewriting it. Lines
whose source event is missing, ambiguous, or incomplete are rejected before
any part of a batch is persisted.

See [Accounting interchange schema](./accounting-interchange-schema.md) for the
field definitions, stability guarantees, query path, and rollout notes.

## Token metadata changes

A statement's display and fiat columns are derived from token metadata observed
at the export boundary. If decimals, issuer, verification status or provenance
change after a period has been recorded, the period is flagged rather than
silently rewritten. Base-unit totals and amounts remain unchanged. See
[Historical token metadata semantics](./historical-token-metadata-semantics.md)
for observation fields, flag codes and the operator resolution workflow.

## Compatibility notes

- The manifest is additive: existing statement downloads remain valid, and
  consumers that ignore the manifest continue to work.
- `version` allows future fields to be added without breaking existing
  consumers; consumers should ignore unknown fields within a known version.
- Historical metadata flags are stored in separate additive tables; manifests
  and statement rows keep their existing shape.
- Per-line source-event lineage is stored in a new additive table and emitted
  as additional line fields; existing statement downloads remain valid.

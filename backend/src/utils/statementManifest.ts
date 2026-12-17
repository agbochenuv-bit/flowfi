import { createHash } from 'crypto';

export interface StatementRow {
  asset: string;
  amount: string | number | bigint;
  [key: string]: unknown;
}

export interface StatementManifest {
  version: 1;
  rowCount: number;
  totals: Record<string, string>;
  sourceCheckpoint: string;
  digest: string;
  digestAlgorithm: 'sha256';
}

export interface ManifestVerificationResult {
  valid: boolean;
  mismatches: Array<{
    field: 'rowCount' | 'digest' | 'totals';
    expected: unknown;
    actual: unknown;
  }>;
}

const BASE_UNIT_DECIMALS = 0;

/**
 * Normalize an amount to an exact base-unit integer string.
 * Ledger amounts must remain exact base units until the export boundary;
 * fractional values are rejected rather than silently rounded.
 */
export function toBaseUnits(amount: string | number | bigint): bigint {
  if (typeof amount === 'bigint') {
    return amount;
  }

  const raw = typeof amount === 'number' ? amount.toString() : amount.trim();
  if (!/^-?\d+$/.test(raw)) {
    throw new Error(`Amount must be an exact base-unit integer, received: ${raw}`);
  }

  return BigInt(raw);
}

/**
 * Compute exact per-asset totals from exported rows using base units.
 */
export function computeAssetTotals(rows: StatementRow[]): Record<string, string> {
  const totals = new Map<string, bigint>();

  for (const row of rows) {
    const asset = row.asset;
    if (!asset) {
      throw new Error('Statement row is missing an asset identifier');
    }
    const amount = toBaseUnits(row.amount);
    totals.set(asset, (totals.get(asset) ?? 0n) + amount);
  }

  const result: Record<string, string> = {};
  for (const [asset, total] of [...totals.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    result[asset] = total.toString();
  }
  return result;
}

/**
 * Deterministic digest over the exported rows. Rows are serialized with
 * sorted keys so the digest is stable across runtimes.
 */
export function computeRowsDigest(rows: StatementRow[]): string {
  const canonical = rows.map((row) => canonicalize(row));
  const hash = createHash('sha256');
  hash.update(JSON.stringify(canonical));
  return hash.digest('hex');
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, canonicalize(v)]);
    return Object.fromEntries(entries);
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  return value;
}

/**
 * Build a detached statement manifest from exported rows.
 */
export function buildStatementManifest(
  rows: StatementRow[],
  sourceCheckpoint: string,
): StatementManifest {
  if (!sourceCheckpoint) {
    throw new Error('sourceCheckpoint is required to build a statement manifest');
  }

  return {
    version: 1,
    rowCount: rows.length,
    totals: computeAssetTotals(rows),
    sourceCheckpoint,
    digest: computeRowsDigest(rows),
    digestAlgorithm: 'sha256',
  };
}

/**
 * Validate a manifest against the exported rows before delivery.
 */
export function validateStatementManifest(
  rows: StatementRow[],
  manifest: StatementManifest,
): ManifestVerificationResult {
  const mismatches: ManifestVerificationResult['mismatches'] = [];

  if (manifest.rowCount !== rows.length) {
    mismatches.push({ field: 'rowCount', expected: manifest.rowCount, actual: rows.length });
  }

  const actualDigest = computeRowsDigest(rows);
  if (manifest.digest !== actualDigest) {
    mismatches.push({ field: 'digest', expected: manifest.digest, actual: actualDigest });
  }

  const actualTotals = computeAssetTotals(rows);
  if (!totalsEqual(manifest.totals, actualTotals)) {
    mismatches.push({ field: 'totals', expected: manifest.totals, actual: actualTotals });
  }

  return { valid: mismatches.length === 0, mismatches };
}

function totalsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const aKeys = Object.keys(a).sort();
  const bKeys = Object.keys(b).sort();
  if (aKeys.length !== bKeys.length) {
    return false;
  }
  return aKeys.every((key, i) => key === bKeys[i] && a[key] === b[key]);
}

/**
 * Small consumer-facing verifier that reports mismatched count, digest, or totals.
 */
export function verifyStatement(
  rows: StatementRow[],
  manifest: StatementManifest,
): ManifestVerificationResult {
  return validateStatementManifest(rows, manifest);
}

export const STATEMENT_MANIFEST_BASE_UNIT_DECIMALS = BASE_UNIT_DECIMALS;

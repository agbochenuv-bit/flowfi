import { createHash } from 'crypto';

export interface StatementRow {
  id: string;
  asset: string;
  amountBaseUnits: string;
  timestamp: string;
  [key: string]: unknown;
}

export interface StatementManifest {
  version: 1;
  rowCount: number;
  totalsByAsset: Record<string, string>;
  sourceCheckpoint: string;
  digest: string;
  digestAlgorithm: 'sha256';
}

export interface StatementVerificationResult {
  valid: boolean;
  mismatches: Array<{
    field: 'rowCount' | 'digest' | 'totals';
    expected: unknown;
    actual: unknown;
  }>;
}

const BASE_UNIT_PATTERN = /^-?\d+$/;

function assertBaseUnits(amount: string, rowId: string): void {
  if (!BASE_UNIT_PATTERN.test(amount)) {
    throw new Error(
      `Row ${rowId} amount must be an exact integer string in base units, received: ${amount}`,
    );
  }
}

function addBaseUnits(a: string, b: string): string {
  return (BigInt(a) + BigInt(b)).toString();
}

function canonicalizeRows(rows: StatementRow[]): string {
  return JSON.stringify(
    rows.map((row) => ({
      id: row.id,
      asset: row.asset,
      amountBaseUnits: row.amountBaseUnits,
      timestamp: row.timestamp,
    })),
  );
}

export function computeStatementDigest(rows: StatementRow[]): string {
  return createHash('sha256').update(canonicalizeRows(rows)).digest('hex');
}

export function computeTotalsByAsset(rows: StatementRow[]): Record<string, string> {
  const totals: Record<string, string> = {};
  for (const row of rows) {
    assertBaseUnits(row.amountBaseUnits, row.id);
    totals[row.asset] = totals[row.asset]
      ? addBaseUnits(totals[row.asset], row.amountBaseUnits)
      : row.amountBaseUnits;
  }
  return totals;
}

export function buildStatementManifest(
  rows: StatementRow[],
  sourceCheckpoint: string,
): StatementManifest {
  const totalsByAsset = computeTotalsByAsset(rows);
  const digest = computeStatementDigest(rows);
  return {
    version: 1,
    rowCount: rows.length,
    totalsByAsset,
    sourceCheckpoint,
    digest,
    digestAlgorithm: 'sha256',
  };
}

export function validateStatementBeforeDelivery(
  rows: StatementRow[],
  manifest: StatementManifest,
): StatementVerificationResult {
  const mismatches: StatementVerificationResult['mismatches'] = [];

  if (manifest.rowCount !== rows.length) {
    mismatches.push({
      field: 'rowCount',
      expected: manifest.rowCount,
      actual: rows.length,
    });
  }

  const actualDigest = computeStatementDigest(rows);
  if (manifest.digest !== actualDigest) {
    mismatches.push({
      field: 'digest',
      expected: manifest.digest,
      actual: actualDigest,
    });
  }

  const actualTotals = computeTotalsByAsset(rows);
  const expectedAssets = Object.keys(manifest.totalsByAsset).sort();
  const actualAssets = Object.keys(actualTotals).sort();
  const assetsMatch =
    expectedAssets.length === actualAssets.length &&
    expectedAssets.every((asset, i) => asset === actualAssets[i]);

  if (!assetsMatch) {
    mismatches.push({
      field: 'totals',
      expected: manifest.totalsByAsset,
      actual: actualTotals,
    });
  } else {
    for (const asset of expectedAssets) {
      if (manifest.totalsByAsset[asset] !== actualTotals[asset]) {
        mismatches.push({
          field: 'totals',
          expected: manifest.totalsByAsset,
          actual: actualTotals,
        });
        break;
      }
    }
  }

  return { valid: mismatches.length === 0, mismatches };
}

export function verifyStatement(
  rows: StatementRow[],
  manifest: StatementManifest,
): StatementVerificationResult {
  return validateStatementBeforeDelivery(rows, manifest);
}

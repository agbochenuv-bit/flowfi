import { describe, it, expect } from 'vitest';
import {
  JOURNAL_EXPORT_SCHEMA_V1,
  checkExportSchemaCompatibility,
  validateExportFixture,
} from '../src/integrations/accounting/export-schema-compatibility.js';

describe('Export Schema Compatibility', () => {
  it('allows backward-compatible optional field additions without a version bump', () => {
    const nextSchema = {
      ...JOURNAL_EXPORT_SCHEMA_V1,
      lineFields: [
        ...JOURNAL_EXPORT_SCHEMA_V1.lineFields,
        {
          name: 'costCenter',
          type: 'string' as const,
          required: false,
          nullable: true,
          description: 'Optional cost center tag',
        },
      ],
    };

    const report = checkExportSchemaCompatibility(JOURNAL_EXPORT_SCHEMA_V1, nextSchema);
    expect(report.compatible).toBe(true);
    expect(report.requiresVersionBump).toBe(false);
    expect(report.additiveChanges).toHaveLength(1);
  });

  it('fails on breaking unit or enum changes unless a new version and migration note are provided', () => {
    const breakingSchema = {
      ...JOURNAL_EXPORT_SCHEMA_V1,
      lineFields: JOURNAL_EXPORT_SCHEMA_V1.lineFields.map((f) =>
        f.name === 'amountBaseUnits' ? { ...f, type: 'number' as const, unit: 'none' as const } : f,
      ),
    };

    const withoutBump = checkExportSchemaCompatibility(JOURNAL_EXPORT_SCHEMA_V1, breakingSchema);
    expect(withoutBump.compatible).toBe(false);
    expect(withoutBump.breakingChanges.some((c) => c.kind === 'unit_changed')).toBe(true);

    const withBump = checkExportSchemaCompatibility(
      JOURNAL_EXPORT_SCHEMA_V1,
      { ...breakingSchema, version: '2.0.0' },
      { migrationNote: 'v2.0.0 migration: consumers must parse numeric amounts' },
    );
    expect(withBump.compatible).toBe(true);
  });

  it('validates representative consumer fixtures against JOURNAL_EXPORT_SCHEMA_V1', () => {
    const valid = validateExportFixture(JOURNAL_EXPORT_SCHEMA_V1, {
      header: {
        exportVersion: '1.0.0',
        batchId: 'batch-1',
        network: 'mainnet',
        checkpointLedgerSequence: 12345,
        generatedAt: '2026-12-01T00:00:00Z',
      },
      lines: [
        {
          lineId: 'line-1',
          streamId: '42',
          transactionHash: 'tx-abc',
          ledgerSequence: 12340,
          category: 'principal',
          assetCode: 'USDC',
          amountBaseUnits: '10000000',
        },
      ],
    });
    expect(valid.valid).toBe(true);
    expect(valid.errors).toEqual([]);
  });
});

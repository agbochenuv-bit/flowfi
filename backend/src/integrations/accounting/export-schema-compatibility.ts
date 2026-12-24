export type SchemaFieldType = 'string' | 'integer_string' | 'number' | 'boolean' | 'iso_timestamp';

export interface ExportFieldSpec {
  name: string;
  type: SchemaFieldType;
  required: boolean;
  nullable: boolean;
  unit?: 'base_units' | 'ledger_sequence' | 'none';
  enumValues?: readonly string[];
  description: string;
}

export interface ExportSchemaDefinition {
  version: string;
  headerFields: readonly ExportFieldSpec[];
  lineFields: readonly ExportFieldSpec[];
}

export const JOURNAL_EXPORT_SCHEMA_V1: ExportSchemaDefinition = {
  version: '1.0.0',
  headerFields: [
    { name: 'exportVersion', type: 'string', required: true, nullable: false, description: 'Schema version' },
    { name: 'batchId', type: 'string', required: true, nullable: false, description: 'Unique export batch ID' },
    { name: 'network', type: 'string', required: true, nullable: false, enumValues: ['mainnet', 'testnet', 'futurenet'], description: 'Stellar network' },
    { name: 'checkpointLedgerSequence', type: 'number', required: true, nullable: false, unit: 'ledger_sequence', description: 'Pinned ledger checkpoint' },
    { name: 'generatedAt', type: 'iso_timestamp', required: true, nullable: false, description: 'UTC generation timestamp' },
  ],
  lineFields: [
    { name: 'lineId', type: 'string', required: true, nullable: false, description: 'Stable journal line ID' },
    { name: 'streamId', type: 'string', required: true, nullable: false, description: 'Stream identifier' },
    { name: 'transactionHash', type: 'string', required: true, nullable: false, description: 'On-chain transaction hash' },
    { name: 'ledgerSequence', type: 'number', required: true, nullable: false, unit: 'ledger_sequence', description: 'Ledger sequence' },
    { name: 'category', type: 'string', required: true, nullable: false, enumValues: ['principal', 'withdrawal', 'refund', 'fee'], description: 'Accounting category' },
    { name: 'assetCode', type: 'string', required: true, nullable: false, description: 'Asset symbol' },
    { name: 'amountBaseUnits', type: 'integer_string', required: true, nullable: false, unit: 'base_units', description: 'Exact integer base-unit amount' },
  ],
};

export interface SchemaCompatibilityIssue {
  section: 'header' | 'line';
  field: string;
  kind:
    | 'removed_field'
    | 'type_changed'
    | 'unit_changed'
    | 'nullability_changed'
    | 'required_added'
    | 'enum_narrowed';
  detail: string;
}

export interface SchemaCompatibilityReport {
  compatible: boolean;
  requiresVersionBump: boolean;
  breakingChanges: SchemaCompatibilityIssue[];
  additiveChanges: string[];
}

function compareSection(
  section: 'header' | 'line',
  prev: readonly ExportFieldSpec[],
  next: readonly ExportFieldSpec[],
): { breaking: SchemaCompatibilityIssue[]; additive: string[] } {
  const prevMap = new Map(prev.map((f) => [f.name, f]));
  const nextMap = new Map(next.map((f) => [f.name, f]));
  const breaking: SchemaCompatibilityIssue[] = [];
  const additive: string[] = [];

  for (const [name, oldField] of prevMap) {
    const newField = nextMap.get(name);
    if (!newField) {
      breaking.push({
        section,
        field: name,
        kind: 'removed_field',
        detail: `Field '${name}' was removed from ${section}`,
      });
      continue;
    }
    if (oldField.type !== newField.type) {
      breaking.push({
        section,
        field: name,
        kind: 'type_changed',
        detail: `Field '${name}' changed type from ${oldField.type} to ${newField.type}`,
      });
    }
    if ((oldField.unit ?? 'none') !== (newField.unit ?? 'none')) {
      breaking.push({
        section,
        field: name,
        kind: 'unit_changed',
        detail: `Field '${name}' changed unit from ${oldField.unit ?? 'none'} to ${newField.unit ?? 'none'}`,
      });
    }
    if (oldField.nullable !== newField.nullable) {
      breaking.push({
        section,
        field: name,
        kind: 'nullability_changed',
        detail: `Field '${name}' changed nullability from ${oldField.nullable} to ${newField.nullable}`,
      });
    }
    if (oldField.enumValues) {
      const nextSet = new Set(newField.enumValues ?? []);
      const removedValues = oldField.enumValues.filter((v) => !nextSet.has(v));
      if (removedValues.length > 0) {
        breaking.push({
          section,
          field: name,
          kind: 'enum_narrowed',
          detail: `Field '${name}' removed enum values: ${removedValues.join(', ')}`,
        });
      }
    }
  }

  for (const [name, newField] of nextMap) {
    if (!prevMap.has(name)) {
      if (newField.required) {
        breaking.push({
          section,
          field: name,
          kind: 'required_added',
          detail: `New required field '${name}' added to ${section} without version bump`,
        });
      } else {
        additive.push(`Optional field '${name}' added to ${section}`);
      }
    }
  }

  return { breaking, additive };
}

/**
 * Checks field-level compatibility between two export schema definitions.
 * Breaking changes are rejected unless accompanied by a new export version AND
 * a non-empty migrationNote.
 */
export function checkExportSchemaCompatibility(
  previousSchema: ExportSchemaDefinition,
  nextSchema: ExportSchemaDefinition,
  options?: { migrationNote?: string },
): SchemaCompatibilityReport {
  const headerCmp = compareSection('header', previousSchema.headerFields, nextSchema.headerFields);
  const lineCmp = compareSection('line', previousSchema.lineFields, nextSchema.lineFields);

  const breakingChanges = [...headerCmp.breaking, ...lineCmp.breaking];
  const additiveChanges = [...headerCmp.additive, ...lineCmp.additive];

  const hasBreaking = breakingChanges.length > 0;
  const hasVersionBump = previousSchema.version !== nextSchema.version;
  const hasMigrationNote = Boolean(options?.migrationNote && options.migrationNote.trim().length > 0);

  return {
    compatible: !hasBreaking || (hasVersionBump && hasMigrationNote),
    requiresVersionBump: hasBreaking,
    breakingChanges,
    additiveChanges,
  };
}

/**
 * Validates a consumer export fixture (header + lines) against a versioned schema.
 */
export function validateExportFixture(
  schema: ExportSchemaDefinition,
  fixture: { header: Record<string, unknown>; lines: Record<string, unknown>[] },
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  const checkRecord = (
    prefix: string,
    fields: readonly ExportFieldSpec[],
    record: Record<string, unknown>,
  ) => {
    for (const field of fields) {
      const value = record[field.name];
      if (value === undefined) {
        if (field.required) {
          errors.push(`${prefix}.${field.name} is required`);
        }
        continue;
      }
      if (value === null) {
        if (!field.nullable) {
          errors.push(`${prefix}.${field.name} cannot be null`);
        }
        continue;
      }
      if (field.type === 'integer_string' && (typeof value !== 'string' || !/^-?\d+$/.test(value))) {
        errors.push(`${prefix}.${field.name} must be an integer base-unit string`);
      } else if (field.type === 'number' && typeof value !== 'number') {
        errors.push(`${prefix}.${field.name} must be a number`);
      } else if (field.type === 'string' && typeof value !== 'string') {
        errors.push(`${prefix}.${field.name} must be a string`);
      } else if (field.type === 'boolean' && typeof value !== 'boolean') {
        errors.push(`${prefix}.${field.name} must be a boolean`);
      } else if (field.type === 'iso_timestamp' && (typeof value !== 'string' || Number.isNaN(Date.parse(value)))) {
        errors.push(`${prefix}.${field.name} must be a valid ISO timestamp`);
      }

      if (field.enumValues && typeof value === 'string' && !field.enumValues.includes(value)) {
        errors.push(`${prefix}.${field.name} value '${value}' is not in allowed enum [${field.enumValues.join(', ')}]`);
      }
    }
  };

  checkRecord('header', schema.headerFields, fixture.header);
  fixture.lines.forEach((line, idx) => checkRecord(`lines[${idx}]`, schema.lineFields, line));

  return { valid: errors.length === 0, errors };
}

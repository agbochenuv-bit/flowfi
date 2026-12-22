import { describe, expect, it } from 'vitest';

import apiSpec from '../../../backend/swagger/flowfi.openapi.json';
import fixtures from './fixtures/api/v1.0.0/responses.json';
import {
  isApiV1ErrorEnvelope,
  type ApiV1ErrorEnvelope,
  type ApiV1Stream,
  type ApiV1StreamEvent,
  type ApiV1StreamListResponse,
} from '../src/api-types.js';

const v1Fixtures = fixtures satisfies {
  apiVersion: 'v1.0.0';
  apiPrefix: '/v1';
  migrationNote: string;
  success: ApiV1Stream;
  page: ApiV1StreamListResponse;
  nullable: {
    endTime: number | null;
    pausedAt: number | null;
    event: ApiV1StreamEvent;
  };
  error: ApiV1ErrorEnvelope;
  malformedError: unknown;
  unknownEnum: ApiV1StreamEvent;
  schemaBaseline: unknown;
};

type JsonSchema = {
  type?: string;
  format?: string;
  nullable?: boolean;
  deprecated?: boolean;
  enum?: unknown[];
  items?: { $ref?: string };
  required?: string[];
  properties?: Record<string, JsonSchema>;
};

function projectProperty(property: JsonSchema): unknown[] {
  const shape: unknown[] = [property.type ?? null, property.format ?? null];
  if (property.nullable === true || property.items?.$ref || property.enum) {
    shape.push(property.nullable === true);
  }
  if (property.items?.$ref || property.enum) {
    shape.push(property.items?.$ref ?? null);
  }
  if (property.enum) shape.push(property.enum);
  if (property.properties) {
    shape.push(property.required ?? []);
    shape.push(projectProperties(property.properties));
  }
  return shape;
}

function projectProperties(properties: Record<string, JsonSchema>): Record<string, unknown[]> {
  return Object.fromEntries(
    Object.entries(properties)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, schema]) => [name, projectProperty(schema)]),
  );
}

function projectSchema(schema: JsonSchema): { required: string[]; properties: Record<string, unknown[]> } {
  return {
    required: schema.required ?? [],
    properties: projectProperties(schema.properties ?? {}),
  };
}

describe('versioned REST API contract fixtures', () => {
  it('pins the supported API version and selected OpenAPI response contracts', () => {
    const baseline = v1Fixtures.schemaBaseline as {
      infoVersion: string;
      paths: Record<string, { get: Record<string, string> }>;
      schemas: Record<string, ReturnType<typeof projectSchema>>;
    };
    const names = Object.keys(baseline.schemas);
    const currentSchemas = apiSpec.components.schemas as Record<string, JsonSchema>;
    const currentPaths = apiSpec.paths as Record<
      string,
      {
        get?: {
          responses?: Record<
            string,
            { content?: { 'application/json'?: { schema?: { $ref?: string } } } }
          >;
        };
      }
    >;

    expect(apiSpec.info.version).toBe(baseline.infoVersion);
    for (const [path, methods] of Object.entries(baseline.paths)) {
      for (const [status, schemaRef] of Object.entries(methods.get)) {
        expect(
          currentPaths[path]?.get?.responses?.[status]?.content?.['application/json']?.schema?.$ref,
        ).toBe(schemaRef);
      }
    }
    for (const name of names) {
      expect(projectSchema(currentSchemas[name]!)).toEqual(baseline.schemas[name]);
    }
  });

  it('checks success, paginated, nullable, and forward-compatible event payloads', () => {
    expect(v1Fixtures.success.streamId).toBe(42);
    expect(v1Fixtures.success.amounts?.depositedAmount).toMatchObject({
      raw: '10000',
      unit: 'base',
      asset: {
        network: 'testnet',
        contractAddress: v1Fixtures.success.tokenAddress,
      },
      decimals: 7,
      decimalsStatus: 'verified',
    });
    expect(v1Fixtures.page).toMatchObject({
      total: 3,
      hasMore: true,
      limit: 1,
      offset: 0,
    });
    expect(v1Fixtures.page.data).toHaveLength(1);
    expect(v1Fixtures.nullable.endTime).toBeNull();
    expect(v1Fixtures.nullable.pausedAt).toBeNull();
    expect(v1Fixtures.nullable.event.amount).toBeNull();
    expect(v1Fixtures.nullable.event.metadata).toBeNull();

    // API enum strings are intentionally open: an older SDK must preserve
    // values introduced by a newer server rather than reject the payload.
    expect(v1Fixtures.unknownEnum.eventType).toBe('FUTURE_SETTLED');
  });

  it('publishes the structured amount schema with nullable verified decimals', () => {
    const amountSchema = (apiSpec.components.schemas as Record<string, JsonSchema>)
      .StreamAmountRepresentation;
    expect(amountSchema).toBeDefined();
    expect(amountSchema!.required).toEqual([
      'raw',
      'unit',
      'asset',
      'decimals',
      'decimalsStatus',
      'decimalsSource',
    ]);
    expect(amountSchema!.properties?.raw?.type).toBe('string');
    expect(amountSchema!.properties?.asset?.properties?.network?.type).toBe('string');
    expect(amountSchema!.properties?.asset?.properties?.contractAddress?.type).toBe('string');
    expect(amountSchema!.properties?.decimals?.nullable).toBe(true);
    expect(amountSchema!.properties?.decimalsStatus?.enum).toEqual([
      'verified',
      'unavailable',
    ]);
    expect(
      (apiSpec.components.schemas as Record<string, JsonSchema>).Stream
        ?.properties?.depositedAmount?.deprecated,
    ).toBe(true);
  });

  it('accepts valid and unknown-code errors but rejects malformed envelopes', () => {
    expect(v1Fixtures.migrationNote.trim()).not.toBe('');
    expect(isApiV1ErrorEnvelope(v1Fixtures.error)).toBe(true);
    expect(
      isApiV1ErrorEnvelope({
        error: {
          code: 'FUTURE_ERROR',
          message: 'A new server-side error',
          requestId: 'request-2',
          version: 1,
        },
      }),
    ).toBe(true);
    expect(isApiV1ErrorEnvelope(v1Fixtures.malformedError)).toBe(false);
  });
});

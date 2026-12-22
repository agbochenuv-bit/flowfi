import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AccountingJournalLineageService,
  assertStableReExport,
} from '../src/integrations/accounting/source-event-lineage.service.js';
import {
  buildJournalLine,
  InMemorySourceEventResolver,
  sourceEventFromStreamEvent,
  SourceEventResolutionError,
  type SourceEventRecord,
  type SourceEventResolver,
} from '../src/integrations/accounting/source-event-lineage.js';
import type { StreamEvent } from '../src/services/streamEventValidator.js';

type Fixture = {
  network: string;
  mappingRuleVersion: string;
  events: SourceEventRecord[];
  expectedLineIds: Record<string, string>;
  expectedReversalLink: { reversesEventId: string };
};

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/source-event-lineage.fixture.json', import.meta.url), 'utf8'),
) as Fixture;

function exportOptions() {
  return {
    network: fixture.network,
    mappingRuleVersion: fixture.mappingRuleVersion,
    exportedAt: '2026-12-21T00:00:00.000Z',
  };
}

function resolver(): InMemorySourceEventResolver {
  return new InMemorySourceEventResolver(fixture.events);
}

function eventIds(): string[] {
  return fixture.events.map((event) => event.eventId);
}

describe('source-event lineage on exported journal lines', () => {
  it('attaches complete lineage to every golden lifecycle line', () => {
    const batch = new AccountingJournalLineageService(resolver()).exportJournalLines(
      eventIds(),
      exportOptions(),
    );

    expect(batch.lines).toHaveLength(fixture.events.length);
    for (const [index, line] of batch.lines.entries()) {
      const event = fixture.events[index]!;
      expect(line.lineage).toEqual({
        eventId: event.eventId,
        transactionHash: event.transactionHash.toLowerCase(),
        ledgerSequence: event.ledgerSequence,
        network: fixture.network,
        mappingRuleVersion: fixture.mappingRuleVersion,
      });
      expect(line.id).toBe(fixture.expectedLineIds[event.eventId]);
      expect(line.amountBaseUnits).toBe(event.amountBaseUnits);
      expect(line.streamId).toBe(event.streamId);
      expect(line.eventType).toBe(event.eventType);
    }
  });

  it('keeps lineage and line ids stable across identical re-exports', () => {
    const service = new AccountingJournalLineageService(resolver());
    const first = service.exportJournalLines(eventIds(), exportOptions());
    const second = service.exportJournalLines(eventIds(), {
      ...exportOptions(),
      exportedAt: '2026-12-22T12:34:56.000Z',
    });

    expect(assertStableReExport(first, second)).toBe(true);
    expect(first.batchId).toBe(second.batchId);
    expect(first.digest).toBe(second.digest);
    expect(first.lines).toEqual(second.lines);
  });

  it('exposes a direct query path from a line to its source event', () => {
    const service = new AccountingJournalLineageService(resolver());
    const batch = service.exportJournalLines(eventIds(), exportOptions());
    const line = batch.lines[0]!;

    const queried = service.getLineage(line.id);
    expect(queried).toBeDefined();
    expect(queried?.lineId).toBe(line.id);
    expect(queried?.lineage).toEqual(line.lineage);
    expect(queried?.eventType).toBe(line.eventType);
    expect(queried?.amountBaseUnits).toBe(line.amountBaseUnits);
    expect(service.findLinesByEventId(line.lineage.eventId)).toHaveLength(1);
  });
});

describe('fail-closed source-event resolution', () => {
  it('refuses a batch when a source event cannot be resolved', () => {
    const service = new AccountingJournalLineageService(resolver());
    expect(() =>
      service.exportJournalLines([...eventIds(), 'evt-does-not-exist'], exportOptions()),
    ).toThrowError(SourceEventResolutionError);

    try {
      service.exportJournalLines([...eventIds(), 'evt-does-not-exist'], exportOptions());
    } catch (error) {
      expect(error).toBeInstanceOf(SourceEventResolutionError);
      expect((error as SourceEventResolutionError).code).toBe('SOURCE_EVENT_MISSING');
    }
  });

  it('rejects ambiguous provenance for an immutable event id', () => {
    const events = resolver();
    const original = fixture.events[0]!;
    expect(() =>
      events.add({
        ...original,
        transactionHash: '0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
      }),
    ).toThrowError(SourceEventResolutionError);

    try {
      new InMemorySourceEventResolver([
        original,
        { ...original, ledgerSequence: original.ledgerSequence + 1 },
      ]);
    } catch (error) {
      expect((error as SourceEventResolutionError).code).toBe('SOURCE_EVENT_AMBIGUOUS');
    }
  });

  it('rejects incomplete lineage instead of inventing provenance', () => {
    const incomplete: SourceEventRecord = { ...fixture.events[0]!, transactionHash: '' };
    const events = new InMemorySourceEventResolver([incomplete]);
    expect(() => buildJournalLine(incomplete.eventId, events)).toThrowError(
      SourceEventResolutionError,
    );
  });

  it('rejects duplicate source events within one export batch', () => {
    const service = new AccountingJournalLineageService(resolver());
    expect(() =>
      service.exportJournalLines([fixture.events[0]!.eventId, fixture.events[0]!.eventId], exportOptions()),
    ).toThrowError(SourceEventResolutionError);
  });

  it('rejects non-integer amounts so base units stay exact', () => {
    const badAmount: SourceEventRecord = { ...fixture.events[0]!, amountBaseUnits: '1.5' };
    const events = new InMemorySourceEventResolver([badAmount]);
    try {
      buildJournalLine(badAmount.eventId, events);
      throw new Error('expected an error');
    } catch (error) {
      expect((error as SourceEventResolutionError).code).toBe('INVALID_BASE_UNITS');
    }
  });

  it('fails closed through a custom resolver that cannot resolve an event', () => {
    const missingResolver: SourceEventResolver = {
      resolve: () => {
        throw new SourceEventResolutionError('SOURCE_EVENT_MISSING', 'evt-x', 'unresolved');
      },
    };
    expect(() => buildJournalLine('evt-x', missingResolver)).toThrowError(
      SourceEventResolutionError,
    );
  });
});

describe('reversal lineage', () => {
  it('marks reversing entries explicitly without rewriting the original line', () => {
    const batch = new AccountingJournalLineageService(resolver()).exportJournalLines(
      eventIds(),
      exportOptions(),
    );
    const reversal = batch.lines.find(
      (line) => line.lineage.eventId === 'evt-100004-reversal',
    )!;
    const original = batch.lines.find(
      (line) => line.lineage.eventId === fixture.expectedReversalLink.reversesEventId,
    )!;

    expect(reversal.amountBaseUnits).toBe('-2500000');
    expect(reversal.reversal).toEqual({
      kind: 'reversing-entry',
      reversesEventId: fixture.expectedReversalLink.reversesEventId,
      reversesLineId: original.id,
    });
    expect(original.reversal).toBeUndefined();
    expect(original.lineage.eventId).toBe(fixture.expectedReversalLink.reversesEventId);
    expect(reversal.lineage.eventId).not.toBe(original.lineage.eventId);
  });

  it('rejects a reversing event with no original event id', () => {
    const badReversal: SourceEventRecord = {
      ...fixture.events[3]!,
      reversesEventId: '',
    };
    const events = new InMemorySourceEventResolver([badReversal]);
    try {
      buildJournalLine(badReversal.eventId, events);
      throw new Error('expected an error');
    } catch (error) {
      expect((error as SourceEventResolutionError).code).toBe(
        'SOURCE_EVENT_LINEAGE_INCOMPLETE',
      );
    }
  });
});

describe('StreamEvent provenance adaptation', () => {
  it('carries provenance fields from an indexed stream event', () => {
    const event: StreamEvent = {
      streamId: 'stream-3',
      sequence: 1,
      type: 'create',
      amount: 9000000n,
      ledgerSequence: 300001,
      eventId: 'evt-300001-create',
      transactionHash: '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
      network: fixture.network,
      mappingRuleVersion: fixture.mappingRuleVersion,
    };

    const record = sourceEventFromStreamEvent(event, { network: fixture.network });
    expect(record.eventId).toBe(event.eventId);
    expect(record.transactionHash).toBe(event.transactionHash);
    expect(record.ledgerSequence).toBe(300001);
    expect(record.network).toBe(fixture.network);
    expect(record.mappingRuleVersion).toBe(fixture.mappingRuleVersion);
    expect(record.amountBaseUnits).toBe('9000000');
  });

  it('falls back to ledger and defaults without fabricating missing lineage', () => {
    const event: StreamEvent = {
      streamId: 'stream-4',
      sequence: 1,
      type: 'create',
      ledger: 400001,
      eventId: 'evt-400001-create',
    };

    const record = sourceEventFromStreamEvent(event, { network: fixture.network });
    expect(record.ledgerSequence).toBe(400001);
    expect(record.network).toBe(fixture.network);
    expect(record.mappingRuleVersion).toBe('accounting-journal-v1');
    expect(() =>
      buildJournalLine(record.eventId, new InMemorySourceEventResolver([record])),
    ).toThrowError(SourceEventResolutionError);
  });
});

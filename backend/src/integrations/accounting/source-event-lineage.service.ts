/**
 * Accounting journal export service with per-line source-event lineage
 * (issue #403).
 *
 * Exports are deterministic and fail closed: every output line is backed by a
 * resolved source event, and identical re-exports produce identical line ids,
 * lineage, and batch digests. Reversing entries are appended with an explicit
 * link to the original line; the original line is never rewritten.
 *
 * Amounts remain exact base-unit integer strings until the documented
 * display/export boundary. A client submission is never equivalent to on-chain
 * settlement.
 */
import { createHash } from 'node:crypto';
import {
  assertCompleteLineage,
  buildJournalLineId,
  buildJournalLines,
  DEFAULT_MAPPING_RULE_VERSION,
  extractLineage,
  type JournalLine,
  type JournalLineReversal,
  type SourceEventLineage,
  type SourceEventRecord,
  type SourceEventResolver,
} from './source-event-lineage.js';

export interface JournalExportBatch {
  /** Deterministic id derived from the exact export inputs. */
  batchId: string;
  mappingRuleVersion: string;
  network: string;
  lines: JournalLine[];
  /** Stable digest of the exported lines; excludes wall-clock metadata. */
  digest: string;
  /** Informational only; never participates in ids or digests. */
  exportedAt: string;
}

/** Persistent shape mirrored by the additive AccountingJournalLineage table. */
export interface JournalLineagePersistenceRecord {
  id: string;
  journalLineId: string;
  eventId: string;
  transactionHash: string;
  ledgerSequence: number;
  network: string;
  mappingRuleVersion: string;
  streamId: string;
  eventType: string;
  amountBaseUnits: string;
  isReversal: boolean;
  reversesEventId?: string;
}

export interface JournalLineageStore {
  saveLineage(record: JournalLineagePersistenceRecord): void;
  findByLineId(lineId: string): JournalLineagePersistenceRecord | undefined;
  findByEventId(eventId: string): JournalLineagePersistenceRecord[];
}

/** Direct, queryable path from a journal line to its original chain event. */
export interface LineageQueryResult {
  lineId: string;
  lineage: SourceEventLineage;
  eventType: string;
  streamId: string;
  amountBaseUnits: string;
  reversal?: JournalLineReversal;
}

export interface ExportJournalLinesOptions {
  network: string;
  mappingRuleVersion?: string;
  exportedAt?: string;
}

function stableHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export class InMemoryJournalLineageStore implements JournalLineageStore {
  private readonly byLineId = new Map<string, JournalLineagePersistenceRecord>();
  private readonly byEventId = new Map<string, JournalLineagePersistenceRecord[]>();

  constructor(records: readonly JournalLineagePersistenceRecord[] = []) {
    for (const record of records) {
      this.saveLineage(record);
    }
  }

  saveLineage(record: JournalLineagePersistenceRecord): void {
    this.byLineId.set(record.journalLineId, record);
    const existing = this.byEventId.get(record.eventId) ?? [];
    if (!existing.some((candidate) => candidate.journalLineId === record.journalLineId)) {
      existing.push(record);
      this.byEventId.set(record.eventId, existing);
    }
  }

  findByLineId(lineId: string): JournalLineagePersistenceRecord | undefined {
    return this.byLineId.get(lineId);
  }

  findByEventId(eventId: string): JournalLineagePersistenceRecord[] {
    return [...(this.byEventId.get(eventId) ?? [])];
  }
}

function persistenceRecord(line: JournalLine, network: string): JournalLineagePersistenceRecord {
  const source: SourceEventRecord = {
    ...line.lineage,
    streamId: line.streamId,
    eventType: line.eventType,
    amountBaseUnits: line.amountBaseUnits,
    ...(line.reversal ? { isReversal: true, reversesEventId: line.reversal.reversesEventId } : {}),
  };
  assertCompleteLineage(source);
  return {
    id: line.id,
    journalLineId: line.id,
    eventId: line.lineage.eventId,
    transactionHash: line.lineage.transactionHash,
    ledgerSequence: line.lineage.ledgerSequence,
    network,
    mappingRuleVersion: line.lineage.mappingRuleVersion,
    streamId: line.streamId,
    eventType: line.eventType,
    amountBaseUnits: line.amountBaseUnits,
    isReversal: Boolean(line.reversal),
    ...(line.reversal ? { reversesEventId: line.reversal.reversesEventId } : {}),
  };
}

export class AccountingJournalLineageService {
  private readonly batches = new Map<string, JournalExportBatch>();

  constructor(
    private readonly resolver: SourceEventResolver,
    private readonly store: JournalLineageStore = new InMemoryJournalLineageStore(),
  ) {}

  /**
   * Export journal lines for the given immutable source events. Every line is
   * resolved before any batch is persisted; a single missing or ambiguous
   * source event rejects the entire export.
   */
  exportJournalLines(
    eventIds: readonly string[],
    options: ExportJournalLinesOptions,
  ): JournalExportBatch {
    const mappingRuleVersion =
      options.mappingRuleVersion?.trim() || DEFAULT_MAPPING_RULE_VERSION;
    const network = options.network.trim();
    if (!network) {
      throw new Error('network is required for an accounting journal export');
    }

    const lines = buildJournalLines(eventIds, this.resolver);
    const bundle = {
      network,
      mappingRuleVersion,
      eventIds: [...eventIds].map((id) => id.trim()),
    };
    const batchId = `batch:${stableHash(bundle)}`;
    const exportedAt = options.exportedAt ?? new Date().toISOString();

    for (const line of lines) {
      this.store.saveLineage(persistenceRecord(line, network));
    }

    const batch: JournalExportBatch = {
      batchId,
      mappingRuleVersion,
      network,
      lines,
      digest: stableHash(lines),
      exportedAt,
    };
    this.batches.set(batchId, batch);
    return batch;
  }

  /** Query the persisted lineage of a line directly by its stable id. */
  getLineage(lineId: string): LineageQueryResult | undefined {
    const record = this.store.findByLineId(lineId);
    if (!record) return undefined;
    const batch = [...this.batches.values()].find((candidate) =>
      candidate.lines.some((line) => line.id === lineId),
    );
    const line = batch?.lines.find((candidate) => candidate.id === lineId);
    const result: LineageQueryResult = {
      lineId,
      lineage: {
        eventId: record.eventId,
        transactionHash: record.transactionHash,
        ledgerSequence: record.ledgerSequence,
        network: record.network,
        mappingRuleVersion: record.mappingRuleVersion,
      },
      eventType: record.eventType,
      streamId: record.streamId,
      amountBaseUnits: record.amountBaseUnits,
    };
    if (line?.reversal) {
      result.reversal = line.reversal;
    }
    return result;
  }

  /** Query all journal lines derived from one immutable source event. */
  findLinesByEventId(eventId: string): JournalLineagePersistenceRecord[] {
    return this.store.findByEventId(eventId);
  }

  getBatch(batchId: string): JournalExportBatch | undefined {
    return this.batches.get(batchId);
  }
}

/**
 * Compare two exports of the same inputs. Lineage stability is asserted over
 * ids, provenance, reversal links, and digest; informational export timestamps
 * are deliberately excluded.
 */
export function assertStableReExport(first: JournalExportBatch, second: JournalExportBatch): boolean {
  const stable = (batch: JournalExportBatch) => ({
    batchId: batch.batchId,
    network: batch.network,
    mappingRuleVersion: batch.mappingRuleVersion,
    lines: batch.lines.map((line) => ({
      id: line.id,
      lineage: extractLineage({
        ...line.lineage,
        streamId: line.streamId,
        eventType: line.eventType,
        amountBaseUnits: line.amountBaseUnits,
      }),
      streamId: line.streamId,
      eventType: line.eventType,
      amountBaseUnits: line.amountBaseUnits,
      reversal: line.reversal ?? null,
    })),
    digest: batch.digest,
  });
  return JSON.stringify(stable(first)) === JSON.stringify(stable(second));
}

/** Stable id helper for consumers that only have lineage fields. */
export function journalLineIdFor(lineage: SourceEventLineage): string {
  return buildJournalLineId(lineage);
}

/**
 * Source-event lineage for exported accounting journal lines (issue #403).
 *
 * Every exported journal line carries a direct, queryable path to the original
 * chain event and the mapping rule that produced it. Provenance lives on the
 * line itself rather than only in the export header, so adjustments and
 * reversals remain traceable after the batch has been finalized.
 *
 * Fail-closed rules:
 * - a line is never emitted when its source event cannot be resolved;
 * - an event id with conflicting provenance is ambiguous and rejected;
 * - incomplete lineage is rejected instead of being back-filled with guesses.
 *
 * Ledger amounts stay as exact base-unit integer strings. No display or export
 * conversion occurs here, and a client submission is never treated as on-chain
 * settlement.
 */
import { createHash } from 'node:crypto';
import type { StreamEvent } from '../../services/streamEventValidator.js';

/** Default rule version used when an event does not carry its own version. */
export const DEFAULT_MAPPING_RULE_VERSION = 'accounting-journal-v1';

/** Immutable provenance carried by every exported journal line. */
export interface SourceEventLineage {
  /** Immutable indexed chain-event identifier. */
  eventId: string;
  /** Transaction hash of the successful contract call that emitted the event. */
  transactionHash: string;
  /** Ledger sequence in which the event was closed. */
  ledgerSequence: number;
  /** Network the event was indexed from. */
  network: string;
  /** Version of the mapping rule that transformed the event into a line. */
  mappingRuleVersion: string;
}

/** A resolvable source event together with the data needed to map a line. */
export interface SourceEventRecord extends SourceEventLineage {
  streamId: string;
  eventType: string;
  /** Exact integer amount in base units, serialized as a string. */
  amountBaseUnits: string;
  /** True when this event voids a previously posted line. */
  isReversal?: boolean;
  /** Immutable event id of the line being reversed. */
  reversesEventId?: string;
}

/** Explicit, non-mutating indication that a line is a reversing entry. */
export interface JournalLineReversal {
  kind: 'reversing-entry';
  /** Deterministic id of the original line that this line voids. */
  reversesLineId: string;
  /** Immutable source-event id of the original line. */
  reversesEventId: string;
}

/** A single exported journal line with its own source-event lineage. */
export interface JournalLine {
  /** Deterministic id; identical for identical re-exports and replays. */
  id: string;
  /** Direct path to the originating chain event and its mapping rule. */
  lineage: SourceEventLineage;
  streamId: string;
  eventType: string;
  /** Exact base units; never a float, and never display-rounded. */
  amountBaseUnits: string;
  /** Present only on reversing entries; original lines are never rewritten. */
  reversal?: JournalLineReversal;
}

export type SourceEventResolutionErrorCode =
  | 'SOURCE_EVENT_MISSING'
  | 'SOURCE_EVENT_AMBIGUOUS'
  | 'SOURCE_EVENT_LINEAGE_INCOMPLETE'
  | 'INVALID_BASE_UNITS';

/** Thrown instead of emitting a line with unresolved or ambiguous provenance. */
export class SourceEventResolutionError extends Error {
  constructor(
    readonly code: SourceEventResolutionErrorCode,
    readonly eventId: string,
    message: string,
  ) {
    super(message);
    this.name = 'SourceEventResolutionError';
  }
}

function trimRequired(value: string | undefined, field: string, eventId: string): string {
  const normalized = value?.trim();
  if (!normalized) {
    throw new SourceEventResolutionError(
      'SOURCE_EVENT_LINEAGE_INCOMPLETE',
      eventId,
      `${field} is required for source-event lineage`,
    );
  }
  return normalized;
}

/** Fail-closed validation of all lineage fields on a source event. */
export function assertCompleteLineage(record: SourceEventRecord): void {
  const eventId = record.eventId?.trim() ?? '';
  trimRequired(record.eventId, 'eventId', eventId);
  trimRequired(record.transactionHash, 'transactionHash', eventId);
  trimRequired(record.network, 'network', eventId);
  trimRequired(record.mappingRuleVersion, 'mappingRuleVersion', eventId);
  if (
    !Number.isSafeInteger(record.ledgerSequence) ||
    (record.ledgerSequence as number) < 0
  ) {
    throw new SourceEventResolutionError(
      'SOURCE_EVENT_LINEAGE_INCOMPLETE',
      eventId,
      'ledgerSequence must be a non-negative safe integer',
    );
  }
  if (record.isReversal && !record.reversesEventId?.trim()) {
    throw new SourceEventResolutionError(
      'SOURCE_EVENT_LINEAGE_INCOMPLETE',
      eventId,
      'reversesEventId is required on a reversing source event',
    );
  }
}

/** Validate that an amount stayed an exact base-unit integer string. */
export function assertBaseUnits(amountBaseUnits: string, eventId: string): string {
  const normalized = amountBaseUnits.trim();
  if (!/^-?\d+$/.test(normalized)) {
    throw new SourceEventResolutionError(
      'INVALID_BASE_UNITS',
      eventId,
      'amountBaseUnits must be an exact integer string in base units',
    );
  }
  return normalized;
}

/** Extract only the immutable provenance fields from a source event. */
export function extractLineage(record: SourceEventRecord): SourceEventLineage {
  return {
    eventId: record.eventId.trim(),
    transactionHash: record.transactionHash.trim().toLowerCase(),
    ledgerSequence: record.ledgerSequence,
    network: record.network.trim(),
    mappingRuleVersion: record.mappingRuleVersion.trim(),
  };
}

/**
 * Deterministic journal-line id derived exclusively from immutable lineage.
 * No clock value, batch id, or export ordering participates in the id, so an
 * identical re-export always yields the same line identity.
 */
export function buildJournalLineId(lineage: SourceEventLineage): string {
  const canonical = [
    lineage.network.trim(),
    String(lineage.ledgerSequence),
    lineage.transactionHash.trim().toLowerCase(),
    lineage.eventId.trim(),
    lineage.mappingRuleVersion.trim(),
  ].join('|');
  const digest = createHash('sha256').update(canonical).digest('hex');
  return `journal:${lineage.mappingRuleVersion.trim()}:${digest}`;
}

function provenanceFingerprint(record: SourceEventRecord): string {
  return JSON.stringify({
    lineage: extractLineage(record),
    streamId: record.streamId,
    eventType: record.eventType,
    amountBaseUnits: assertBaseUnits(record.amountBaseUnits, record.eventId),
    isReversal: record.isReversal ?? false,
    reversesEventId: record.reversesEventId ?? null,
  });
}

/** Minimal lookup contract used by the journal-line builder. */
export interface SourceEventResolver {
  resolve(eventId: string): SourceEventRecord;
}

/**
 * Indexes immutable source events by id. A repeated id with the same
 * fingerprint is idempotent; a repeated id with different provenance is
 * ambiguous and fails closed rather than choosing an arbitrary event.
 */
export class InMemorySourceEventResolver implements SourceEventResolver {
  private readonly byEventId = new Map<string, SourceEventRecord>();

  constructor(records: readonly SourceEventRecord[] = []) {
    for (const record of records) {
      this.add(record);
    }
  }

  add(record: SourceEventRecord): void {
    const eventId = record.eventId?.trim() ?? '';
    const existing = this.byEventId.get(eventId);
    if (!existing) {
      this.byEventId.set(eventId, record);
      return;
    }
    if (provenanceFingerprint(existing) !== provenanceFingerprint(record)) {
      throw new SourceEventResolutionError(
        'SOURCE_EVENT_AMBIGUOUS',
        eventId,
        'event id resolves to conflicting source-event provenance',
      );
    }
  }

  resolve(eventId: string): SourceEventRecord {
    const normalized = eventId?.trim() ?? '';
    const record = this.byEventId.get(normalized);
    if (!record) {
      throw new SourceEventResolutionError(
        'SOURCE_EVENT_MISSING',
        normalized,
        'source event could not be resolved; journal line refused',
      );
    }
    assertCompleteLineage(record);
    return record;
  }
}

/**
 * Build one journal line from a resolved source event. Reversals resolve both
 * their own event and the original event, and link to the original's stable
 * line id without mutating the original line.
 */
export function buildJournalLine(
  eventId: string,
  resolver: SourceEventResolver,
): JournalLine {
  const source = resolver.resolve(eventId);
  assertCompleteLineage(source);
  const lineage = extractLineage(source);
  const line: JournalLine = {
    id: buildJournalLineId(lineage),
    lineage,
    streamId: source.streamId,
    eventType: source.eventType,
    amountBaseUnits: assertBaseUnits(source.amountBaseUnits, source.eventId),
  };

  if (source.isReversal) {
    const original = resolver.resolve(source.reversesEventId ?? '');
    assertCompleteLineage(original);
    line.reversal = {
      kind: 'reversing-entry',
      reversesEventId: original.eventId.trim(),
      reversesLineId: buildJournalLineId(extractLineage(original)),
    };
  }

  return line;
}

/**
 * Build an ordered set of journal lines. Any unresolved, ambiguous, or
 * incomplete source event aborts the whole batch; no partial output is
 * returned. Duplicate source events are rejected to keep the batch exact.
 */
export function buildJournalLines(
  eventIds: readonly string[],
  resolver: SourceEventResolver,
): JournalLine[] {
  const seen = new Set<string>();
  return eventIds.map((eventId) => {
    const normalized = eventId?.trim() ?? '';
    if (seen.has(normalized)) {
      throw new SourceEventResolutionError(
        'SOURCE_EVENT_AMBIGUOUS',
        normalized,
        'source event appears more than once in the same export batch',
      );
    }
    seen.add(normalized);
    return buildJournalLine(normalized, resolver);
  });
}

/** Lineage defaults supplied by the exporter for indexed stream events. */
export interface StreamEventLineageDefaults {
  network: string;
  mappingRuleVersion?: string;
}

/**
 * Adapt an indexed StreamEvent into a resolvable accounting source event.
 * Missing provenance is preserved as empty/undefined so resolution fails
 * closed instead of silently inventing lineage.
 */
export function sourceEventFromStreamEvent(
  event: StreamEvent,
  defaults: StreamEventLineageDefaults,
): SourceEventRecord {
  return {
    eventId: event.eventId ?? '',
    transactionHash: event.transactionHash ?? '',
    ledgerSequence: event.ledgerSequence ?? event.ledger ?? -1,
    network: event.network ?? defaults.network,
    mappingRuleVersion: event.mappingRuleVersion ?? defaults.mappingRuleVersion ?? DEFAULT_MAPPING_RULE_VERSION,
    streamId: event.streamId,
    eventType: event.type,
    amountBaseUnits: event.amount === undefined ? '0' : event.amount.toString(),
    ...(event.isReversal ? { isReversal: true } : {}),
    ...(event.reversesEventId ? { reversesEventId: event.reversesEventId } : {}),
  };
}

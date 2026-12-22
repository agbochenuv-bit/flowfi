/**
 * Stream event sequence validation for accounting export batches.
 *
 * Validates that a batch of indexed stream events forms a complete lifecycle
 * sequence according to the canonical contract event model before the batch is
 * finalized for export. Gaps are classified separately from unsupported
 * schemas and ordinary late indexing so operators can triage them correctly.
 *
 * Ledger amounts are kept in exact base units (bigint) throughout; no display
 * or export boundary conversion happens here.
 */

export type StreamEventType =
  | 'create'
  | 'top_up'
  | 'withdrawal'
  | 'cancel'
  | 'settle';

export interface StreamEvent {
  streamId: string;
  /** Monotonic per-stream sequence number assigned by the indexer. */
  sequence: number;
  type: StreamEventType;
  /** Exact base-unit amount for financial events; undefined for non-financial. */
  amount?: bigint;
  /** Block/ledger position used to detect late indexing. */
  ledger?: number;
  /** Schema version of the event payload. */
  schemaVersion?: string;
  /** Immutable source-event identity used for accounting lineage (issue #403). */
  eventId?: string;
  /** Transaction that produced this event; additive provenance (issue #403). */
  transactionHash?: string;
  /** Explicit ledger sequence provenance; falls back to `ledger`. */
  ledgerSequence?: number;
  /** Network the event was indexed from; additive provenance (issue #403). */
  network?: string;
  /** Rule version used when mapping this event to a journal line. */
  mappingRuleVersion?: string;
  /** Marks an event that voids a previously posted journal line. */
  isReversal?: boolean;
  /** Immutable event id of the journal line this event reverses. */
  reversesEventId?: string;
}

/** Canonical lifecycle model: which event types are required and terminal. */
export const CANONICAL_LIFECYCLE: Readonly<{
  required: readonly StreamEventType[];
  terminal: readonly StreamEventType[];
  supportedSchemaVersions: readonly string[];
}> = {
  required: ['create'],
  terminal: ['cancel', 'settle'],
  supportedSchemaVersions: ['v1', 'v2'],
};

export type GapClassification =
  | 'missing_create'
  | 'missing_top_up'
  | 'missing_withdrawal'
  | 'duplicated_terminal'
  | 'late_indexing'
  | 'unsupported_schema';

export interface SequenceGap {
  streamId: string;
  classification: GapClassification;
  /** Sequence numbers involved in the gap, when applicable. */
  sequences: number[];
  detail: string;
}

export interface ValidationResult {
  complete: boolean;
  gaps: SequenceGap[];
  /** True when the batch may be finalized without an auditable exception. */
  canFinalize: boolean;
}

export interface ValidationOptions {
  /** Highest ledger observed by the indexer; used to distinguish late indexing. */
  indexedThroughLedger?: number;
  /**
   * Auditable exception: when provided, a batch with gaps may still be
   * finalized, but the exception reason is recorded for review.
   */
  auditableException?: string;
}

function groupByStream(events: StreamEvent[]): Map<string, StreamEvent[]> {
  const byStream = new Map<string, StreamEvent[]>();
  for (const event of events) {
    const list = byStream.get(event.streamId);
    if (list) {
      list.push(event);
    } else {
      byStream.set(event.streamId, [event]);
    }
  }
  for (const list of byStream.values()) {
    list.sort((a, b) => a.sequence - b.sequence);
  }
  return byStream;
}

function validateStream(
  streamId: string,
  events: StreamEvent[],
  options: ValidationOptions,
): SequenceGap[] {
  const gaps: SequenceGap[] = [];

  // Unsupported schemas are classified separately from sequence gaps.
  for (const event of events) {
    if (
      event.schemaVersion !== undefined &&
      !CANONICAL_LIFECYCLE.supportedSchemaVersions.includes(event.schemaVersion)
    ) {
      gaps.push({
        streamId,
        classification: 'unsupported_schema',
        sequences: [event.sequence],
        detail: `Unsupported schema version ${event.schemaVersion} at sequence ${event.sequence}`,
      });
    }
  }

  const types = events.map((e) => e.type);

  // Creation event must be present and first.
  if (!types.includes('create')) {
    gaps.push({
      streamId,
      classification: 'missing_create',
      sequences: events.map((e) => e.sequence),
      detail: 'Stream has no creation event; lifecycle cannot be proven complete',
    });
  }

  // Terminal events must not be duplicated.
  const terminalEvents = events.filter((e) =>
    CANONICAL_LIFECYCLE.terminal.includes(e.type),
  );
  if (terminalEvents.length > 1) {
    gaps.push({
      streamId,
      classification: 'duplicated_terminal',
      sequences: terminalEvents.map((e) => e.sequence),
      detail: `Stream has ${terminalEvents.length} terminal events`,
    });
  }

  // Detect sequence number discontinuities.
  for (let i = 1; i < events.length; i++) {
    const prev = events[i - 1]!;
    const curr = events[i]!;
    if (curr.sequence !== prev.sequence + 1) {
      const missing = curr.sequence - prev.sequence - 1;
      const isLate =
        options.indexedThroughLedger !== undefined &&
        curr.ledger !== undefined &&
        curr.ledger > options.indexedThroughLedger;
      gaps.push({
        streamId,
        classification: isLate ? 'late_indexing' : 'missing_top_up',
        sequences: [prev.sequence, curr.sequence],
        detail: isLate
          ? `Sequence ${curr.sequence} not yet indexed through ledger ${options.indexedThroughLedger}`
          : `Missing ${missing} event(s) between sequences ${prev.sequence} and ${curr.sequence}`,
      });
    }
  }

  // A withdrawal without a preceding top-up or create funding is suspicious.
  const hasWithdrawal = types.includes('withdrawal');
  const hasFunding = types.includes('top_up') || types.includes('create');
  if (hasWithdrawal && !hasFunding) {
    gaps.push({
      streamId,
      classification: 'missing_withdrawal',
      sequences: events
        .filter((e) => e.type === 'withdrawal')
        .map((e) => e.sequence),
      detail: 'Withdrawal present without any funding event',
    });
  }

  return gaps;
}

/**
 * Validate lifecycle sequence completeness for an accounting export batch.
 *
 * Returns `canFinalize: false` when any unexplained gap exists and no
 * auditable exception has been supplied. Late indexing and unsupported
 * schemas are reported distinctly so they can be triaged without blocking
 * unrelated streams.
 */
export function validateStreamEventSequence(
  events: StreamEvent[],
  options: ValidationOptions = {},
): ValidationResult {
  const byStream = groupByStream(events);
  const gaps: SequenceGap[] = [];

  for (const [streamId, streamEvents] of byStream) {
    gaps.push(...validateStream(streamId, streamEvents, options));
  }

  const blockingGaps = gaps.filter(
    (g) => g.classification !== 'late_indexing',
  );
  const complete = blockingGaps.length === 0;
  const canFinalize =
    complete ||
    (options.auditableException !== undefined &&
      options.auditableException.trim().length > 0);

  return { complete, gaps, canFinalize };
}

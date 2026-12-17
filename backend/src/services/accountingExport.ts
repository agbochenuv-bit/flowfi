/**
 * Accounting export validation for stream event sequences.
 *
 * Before an export batch is finalized, the canonical lifecycle sequence for
 * each stream must be proven complete against the contract event model.
 * Unexplained gaps block finalization unless an auditable exception is
 * recorded. Amounts remain in exact base units until the export boundary.
 */

export type LifecycleEventKind =
  | 'create'
  | 'top_up'
  | 'withdrawal'
  | 'terminal';

export interface StreamEventRecord {
  streamId: string;
  /** Monotonic per-stream sequence number assigned by the indexer. */
  sequence: number;
  kind: LifecycleEventKind;
  /** Exact base-unit amount; never a display/float value. */
  amountBaseUnits: string;
  /** Block timestamp used to distinguish late indexing from real gaps. */
  indexedAt: number;
}

export type SequenceGapClassification =
  | 'missing_create'
  | 'missing_top_up'
  | 'missing_withdrawal'
  | 'duplicated_terminal'
  | 'unexplained_gap';

export interface SequenceGap {
  streamId: string;
  classification: SequenceGapClassification;
  /** Sequence numbers that are absent or duplicated. */
  sequences: number[];
  detail: string;
}

export interface ExportValidationResult {
  streamId: string;
  complete: boolean;
  gaps: SequenceGap[];
  /** True when the only issue is ordinary late indexing, not a real gap. */
  lateIndexingOnly: boolean;
}

export interface AuditableException {
  streamId: string;
  reason: string;
  approvedBy: string;
  approvedAt: number;
}

export interface ExportBatch {
  batchId: string;
  events: StreamEventRecord[];
  exceptions: AuditableException[];
}

export interface FinalizationDecision {
  allowed: boolean;
  blockedStreams: string[];
  results: ExportValidationResult[];
}

const REQUIRED_KINDS: LifecycleEventKind[] = [
  'create',
  'top_up',
  'withdrawal',
  'terminal',
];

/**
 * Validate a single stream's event sequence against the canonical lifecycle
 * model. Gaps are classified separately from unsupported schemas (handled by
 * the caller) and from ordinary late indexing.
 */
export function validateStreamSequence(
  streamId: string,
  events: StreamEventRecord[],
  options: { expectedMaxSequence?: number; lateIndexingWindowMs?: number } = {},
): ExportValidationResult {
  const streamEvents = events
    .filter((e) => e.streamId === streamId)
    .sort((a, b) => a.sequence - b.sequence);

  const gaps: SequenceGap[] = [];
  const seenKinds = new Set<LifecycleEventKind>();
  const seenSequences = new Map<number, number>();

  for (const event of streamEvents) {
    seenKinds.add(event.kind);
    seenSequences.set(event.sequence, (seenSequences.get(event.sequence) ?? 0) + 1);
  }

  // Duplicated terminal events indicate a corrupted or replayed history.
  const terminalCount = streamEvents.filter((e) => e.kind === 'terminal').length;
  if (terminalCount > 1) {
    gaps.push({
      streamId,
      classification: 'duplicated_terminal',
      sequences: streamEvents
        .filter((e) => e.kind === 'terminal')
        .map((e) => e.sequence),
      detail: `Found ${terminalCount} terminal events for stream ${streamId}`,
    });
  }

  // Missing required lifecycle events.
  for (const kind of REQUIRED_KINDS) {
    if (!seenKinds.has(kind)) {
      const classification: SequenceGapClassification =
        kind === 'create'
          ? 'missing_create'
          : kind === 'top_up'
            ? 'missing_top_up'
            : kind === 'withdrawal'
              ? 'missing_withdrawal'
              : 'unexplained_gap';
      gaps.push({
        streamId,
        classification,
        sequences: [],
        detail: `Missing required lifecycle event '${kind}' for stream ${streamId}`,
      });
    }
  }

  // Detect sequence number gaps between observed events.
  const observed = [...seenSequences.keys()].sort((a, b) => a - b);
  const missingSequences: number[] = [];
  for (let i = 1; i < observed.length; i++) {
    const prev = observed[i - 1];
    const curr = observed[i];
    for (let s = prev + 1; s < curr; s++) {
      missingSequences.push(s);
    }
  }
  if (missingSequences.length > 0) {
    gaps.push({
      streamId,
      classification: 'unexplained_gap',
      sequences: missingSequences,
      detail: `Missing sequence numbers ${missingSequences.join(', ')} for stream ${streamId}`,
    });
  }

  // Ordinary late indexing: events arrived after the expected window but the
  // sequence itself is contiguous and complete. This is not a gap.
  const lateIndexingWindowMs = options.lateIndexingWindowMs ?? 0;
  const lateIndexingOnly =
    gaps.length === 0 &&
    lateIndexingWindowMs > 0 &&
    streamEvents.some((e) => e.indexedAt > lateIndexingWindowMs);

  return {
    streamId,
    complete: gaps.length === 0,
    gaps,
    lateIndexingOnly,
  };
}

/**
 * Validate every stream in an export batch and decide whether finalization is
 * allowed. A stream with an unexplained gap blocks finalization unless an
 * auditable exception has been recorded for it.
 */
export function validateExportBatch(
  batch: ExportBatch,
  options: { expectedMaxSequence?: number; lateIndexingWindowMs?: number } = {},
): FinalizationDecision {
  const streamIds = [...new Set(batch.events.map((e) => e.streamId))];
  const exceptionStreams = new Set(batch.exceptions.map((e) => e.streamId));

  const results: ExportValidationResult[] = [];
  const blockedStreams: string[] = [];

  for (const streamId of streamIds) {
    const result = validateStreamSequence(streamId, batch.events, options);
    results.push(result);
    if (!result.complete && !exceptionStreams.has(streamId)) {
      blockedStreams.push(streamId);
    }
  }

  return {
    allowed: blockedStreams.length === 0,
    blockedStreams,
    results,
  };
}

/**
 * Record an auditable exception for a stream whose sequence cannot be proven
 * complete. Exceptions are persisted alongside the batch for review.
 */
export function recordAuditableException(
  batch: ExportBatch,
  exception: AuditableException,
): ExportBatch {
  return {
    ...batch,
    exceptions: [...batch.exceptions, exception],
  };
}

import { Router, Request, Response } from 'express';

/**
 * Accounting export routes.
 *
 * Amounts are carried as exact base-unit strings end to end; no floating point
 * conversion happens here. A client submission is never treated as on-chain
 * settlement — only finalized export lines are considered accepted.
 */

export type ExportLineStatus = 'pending' | 'accepted' | 'failed';

export interface AccountingExportLine {
  /** Deterministic ID derived from source event + export schema version. */
  id: string;
  /** Immutable source event identifier (e.g. ledger event id). */
  sourceEventId: string;
  /** Export schema version the line was produced under. */
  schemaVersion: string;
  /** Exact base-unit amount, serialized as a string. */
  amountBaseUnits: string;
  status: ExportLineStatus;
  /** Set once the line is finalized (accepted) and must not be replayed. */
  finalizedAt?: string;
  /** Last failure reason, if any. */
  failureReason?: string;
}

export interface ReplayAttempt {
  attemptId: string;
  sourceEventId: string;
  schemaVersion: string;
  operatorCorrelationId: string;
  attemptedAt: string;
  result: 'replayed' | 'skipped_finalized' | 'skipped_not_failed' | 'not_found';
  detail?: string;
}

export interface AccountingExportBatch {
  batchId: string;
  lines: AccountingExportLine[];
  replayAttempts: ReplayAttempt[];
}

/**
 * In-memory store placeholder. Replace with the persistence layer used by the
 * accounting export job; the replay logic below is storage-agnostic.
 */
const batches = new Map<string, AccountingExportBatch>();

/** Deterministic line ID: stable across replays for the same event + schema. */
export function deterministicLineId(sourceEventId: string, schemaVersion: string): string {
  return `line:${schemaVersion}:${sourceEventId}`;
}

/**
 * Select unresolved (failed) lines for replay, keyed by immutable source event
 * and export schema version. Finalized siblings are never selected.
 */
export function selectReplayableLines(
  batch: AccountingExportBatch,
  sourceEventIds: string[],
  schemaVersion: string,
): AccountingExportLine[] {
  const wanted = new Set(sourceEventIds);
  return batch.lines.filter(
    (line) =>
      wanted.has(line.sourceEventId) &&
      line.schemaVersion === schemaVersion &&
      line.status === 'failed' &&
      !line.finalizedAt,
  );
}

/**
 * Replay only unresolved lines for the given source events and schema version.
 * Preserves deterministic IDs and leaves finalized siblings untouched.
 * Records attempt, result, and operator correlation ID for each source event.
 */
export function replayFailedLines(
  batch: AccountingExportBatch,
  sourceEventIds: string[],
  schemaVersion: string,
  operatorCorrelationId: string,
  now: string = new Date().toISOString(),
): ReplayAttempt[] {
  const attempts: ReplayAttempt[] = [];

  for (const sourceEventId of sourceEventIds) {
    const line = batch.lines.find(
      (l) => l.sourceEventId === sourceEventId && l.schemaVersion === schemaVersion,
    );

    if (!line) {
      attempts.push({
        attemptId: `${sourceEventId}:${schemaVersion}:${now}`,
        sourceEventId,
        schemaVersion,
        operatorCorrelationId,
        attemptedAt: now,
        result: 'not_found',
      });
      continue;
    }

    if (line.finalizedAt || line.status === 'accepted') {
      attempts.push({
        attemptId: `${sourceEventId}:${schemaVersion}:${now}`,
        sourceEventId,
        schemaVersion,
        operatorCorrelationId,
        attemptedAt: now,
        result: 'skipped_finalized',
        detail: 'line already finalized; replay refused to protect accepted output',
      });
      continue;
    }

    if (line.status !== 'failed') {
      attempts.push({
        attemptId: `${sourceEventId}:${schemaVersion}:${now}`,
        sourceEventId,
        schemaVersion,
        operatorCorrelationId,
        attemptedAt: now,
        result: 'skipped_not_failed',
      });
      continue;
    }

    // Replay the unresolved line in place, preserving its deterministic ID.
    line.id = deterministicLineId(sourceEventId, schemaVersion);
    line.status = 'pending';
    line.failureReason = undefined;

    attempts.push({
      attemptId: `${sourceEventId}:${schemaVersion}:${now}`,
      sourceEventId,
      schemaVersion,
      operatorCorrelationId,
      attemptedAt: now,
      result: 'replayed',
    });
  }

  batch.replayAttempts.push(...attempts);
  return attempts;
}

const router = Router();

/**
 * POST /accounting-exports/:batchId/replay
 * Body: { sourceEventIds: string[], schemaVersion: string, operatorCorrelationId: string }
 *
 * Selectively replays failed lines by immutable source event and schema version.
 */
router.post('/:batchId/replay', (req: Request, res: Response) => {
  const { batchId } = req.params;
  const { sourceEventIds, schemaVersion, operatorCorrelationId } = req.body ?? {};

  if (!Array.isArray(sourceEventIds) || sourceEventIds.length === 0) {
    return res.status(400).json({ error: 'sourceEventIds must be a non-empty array' });
  }
  if (typeof schemaVersion !== 'string' || schemaVersion.length === 0) {
    return res.status(400).json({ error: 'schemaVersion is required' });
  }
  if (typeof operatorCorrelationId !== 'string' || operatorCorrelationId.length === 0) {
    return res.status(400).json({ error: 'operatorCorrelationId is required' });
  }

  const batch = batches.get(batchId);
  if (!batch) {
    return res.status(404).json({ error: 'batch not found' });
  }

  const attempts = replayFailedLines(
    batch,
    sourceEventIds,
    schemaVersion,
    operatorCorrelationId,
  );

  return res.status(200).json({ batchId, attempts });
});

/**
 * GET /accounting-exports/:batchId
 * Returns the batch with its lines and replay attempt history so operators can
 * verify the resulting batch after a selective replay.
 */
router.get('/:batchId', (req: Request, res: Response) => {
  const batch = batches.get(req.params.batchId);
  if (!batch) {
    return res.status(404).json({ error: 'batch not found' });
  }
  return res.status(200).json(batch);
});

export default router;

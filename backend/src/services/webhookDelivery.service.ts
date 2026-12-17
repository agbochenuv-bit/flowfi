import { randomUUID } from 'crypto';

export type ExportLineStatus = 'pending' | 'accepted' | 'failed';

export interface AccountingExportLine {
  id: string;
  batchId: string;
  sourceEventId: string;
  exportSchemaVersion: string;
  /** Exact ledger amount in base units; never a float or display value. */
  amountBaseUnits: string;
  status: ExportLineStatus;
  finalized: boolean;
  failureReason?: string;
  replayAttempts: number;
  lastReplayResult?: ReplayResult;
  lastReplayCorrelationId?: string;
  lastReplayAt?: string;
}

export type ReplayResult = 'replayed' | 'skipped_finalized' | 'skipped_not_failed' | 'failed';

export interface ReplayAttemptRecord {
  attempt: number;
  result: ReplayResult;
  operatorCorrelationId: string;
  sourceEventId: string;
  exportSchemaVersion: string;
  at: string;
  error?: string;
}

export interface ReplaySelection {
  sourceEventId: string;
  exportSchemaVersion: string;
}

export interface ReplayOutcome {
  lineId: string;
  sourceEventId: string;
  exportSchemaVersion: string;
  result: ReplayResult;
  attempt: number;
  operatorCorrelationId: string;
  error?: string;
}

export interface ReplaySummary {
  operatorCorrelationId: string;
  attempted: number;
  replayed: number;
  skipped: number;
  failed: number;
  outcomes: ReplayOutcome[];
}

export interface AccountingExportStore {
  listLinesBySourceEvent(
    sourceEventId: string,
    exportSchemaVersion: string,
  ): Promise<AccountingExportLine[]>;
  saveLine(line: AccountingExportLine): Promise<void>;
  recordReplayAttempt(record: ReplayAttemptRecord): Promise<void>;
}

/**
 * Deterministic export line ID derived from the immutable source event and
 * export schema version. Replaying the same event/schema pair always targets
 * the same line, preventing duplicate entries for already accepted events.
 */
export function deterministicExportLineId(
  sourceEventId: string,
  exportSchemaVersion: string,
): string {
  return `export:${exportSchemaVersion}:${sourceEventId}`;
}

export class SelectiveAccountingReplayService {
  constructor(private readonly store: AccountingExportStore) {}

  /**
   * Replay only unresolved (failed, non-finalized) export lines matching the
   * given immutable source event and export schema version. Finalized siblings
   * and already accepted lines are left untouched.
   */
  async replayFailedBySourceEvent(
    selection: ReplaySelection,
    operatorCorrelationId: string,
    replayHandler: (line: AccountingExportLine) => Promise<void>,
  ): Promise<ReplaySummary> {
    const correlationId = operatorCorrelationId || randomUUID();
    const lines = await this.store.listLinesBySourceEvent(
      selection.sourceEventId,
      selection.exportSchemaVersion,
    );

    const summary: ReplaySummary = {
      operatorCorrelationId: correlationId,
      attempted: 0,
      replayed: 0,
      skipped: 0,
      failed: 0,
      outcomes: [],
    };

    for (const line of lines) {
      const attempt = line.replayAttempts + 1;
      const at = new Date().toISOString();

      if (line.finalized) {
        summary.skipped += 1;
        summary.outcomes.push({
          lineId: line.id,
          sourceEventId: line.sourceEventId,
          exportSchemaVersion: line.exportSchemaVersion,
          result: 'skipped_finalized',
          attempt: line.replayAttempts,
          operatorCorrelationId: correlationId,
        });
        continue;
      }

      if (line.status !== 'failed') {
        summary.skipped += 1;
        summary.outcomes.push({
          lineId: line.id,
          sourceEventId: line.sourceEventId,
          exportSchemaVersion: line.exportSchemaVersion,
          result: 'skipped_not_failed',
          attempt: line.replayAttempts,
          operatorCorrelationId: correlationId,
        });
        continue;
      }

      summary.attempted += 1;
      try {
        await replayHandler(line);
        line.status = 'accepted';
        line.failureReason = undefined;
        line.replayAttempts = attempt;
        line.lastReplayResult = 'replayed';
        line.lastReplayCorrelationId = correlationId;
        line.lastReplayAt = at;
        await this.store.saveLine(line);
        await this.store.recordReplayAttempt({
          attempt,
          result: 'replayed',
          operatorCorrelationId: correlationId,
          sourceEventId: line.sourceEventId,
          exportSchemaVersion: line.exportSchemaVersion,
          at,
        });
        summary.replayed += 1;
        summary.outcomes.push({
          lineId: line.id,
          sourceEventId: line.sourceEventId,
          exportSchemaVersion: line.exportSchemaVersion,
          result: 'replayed',
          attempt,
          operatorCorrelationId: correlationId,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        line.replayAttempts = attempt;
        line.lastReplayResult = 'failed';
        line.lastReplayCorrelationId = correlationId;
        line.lastReplayAt = at;
        line.failureReason = message;
        await this.store.saveLine(line);
        await this.store.recordReplayAttempt({
          attempt,
          result: 'failed',
          operatorCorrelationId: correlationId,
          sourceEventId: line.sourceEventId,
          exportSchemaVersion: line.exportSchemaVersion,
          at,
          error: message,
        });
        summary.failed += 1;
        summary.outcomes.push({
          lineId: line.id,
          sourceEventId: line.sourceEventId,
          exportSchemaVersion: line.exportSchemaVersion,
          result: 'failed',
          attempt,
          operatorCorrelationId: correlationId,
          error: message,
        });
      }
    }

    return summary;
  }
}

import { randomUUID } from 'crypto';

export type ExportLineStatus = 'pending' | 'accepted' | 'failed';

export interface AccountingExportLine {
  /** Deterministic ID derived from source event + schema version. */
  id: string;
  /** Immutable source event identifier (e.g. ledger event id). */
  sourceEventId: string;
  /** Export schema version the line was produced under. */
  schemaVersion: string;
  /** Exact ledger amount in base units; never a float. */
  amountBaseUnits: string;
  status: ExportLineStatus;
  /** Set once the line is accepted/finalized; never mutated by replay. */
  finalizedAt?: string;
  lastError?: string;
}

export interface ReplayAttempt {
  attemptId: string;
  sourceEventId: string;
  schemaVersion: string;
  operatorCorrelationId: string;
  attemptedAt: string;
  result: 'replayed' | 'skipped-finalized' | 'skipped-resolved' | 'failed';
  error?: string;
}

export interface ReplaySelection {
  sourceEventId: string;
  schemaVersion: string;
}

export interface ReplayResult {
  replayed: AccountingExportLine[];
  skipped: Array<{ line: AccountingExportLine; reason: ReplayAttempt['result'] }>;
  attempts: ReplayAttempt[];
}

/**
 * Deterministic line ID: stable across replays for the same immutable source
 * event and export schema version, so replays never create duplicate entries.
 */
export function buildExportLineId(sourceEventId: string, schemaVersion: string): string {
  return `export:${schemaVersion}:${sourceEventId}`;
}

export interface AccountingExportStore {
  getLinesBySourceEvent(sourceEventId: string, schemaVersion: string): AccountingExportLine[];
  saveLine(line: AccountingExportLine): void;
  recordReplayAttempt(attempt: ReplayAttempt): void;
}

export interface ExportLineMapper {
  /**
   * Re-derive the export line for a source event under a schema version.
   * Returns null when the event cannot be mapped (treated as a failure).
   * Amounts must remain exact base units.
   */
  map(sourceEventId: string, schemaVersion: string): Omit<AccountingExportLine, 'status' | 'finalizedAt' | 'lastError'> | null;
}

export class AccountingExportService {
  constructor(
    private readonly store: AccountingExportStore,
    private readonly mapper: ExportLineMapper,
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly newAttemptId: () => string = () => randomUUID(),
  ) {}

  /**
   * Selectively replay failed accounting export lines identified by immutable
   * source event and export schema version. Only unresolved (failed) lines are
   * replayed; accepted/finalized siblings are preserved untouched and the
   * deterministic line ID is retained so no duplicate entries are produced.
   */
  replayFailedLines(
    selections: ReplaySelection[],
    operatorCorrelationId: string,
  ): ReplayResult {
    const replayed: AccountingExportLine[] = [];
    const skipped: ReplayResult['skipped'] = [];
    const attempts: ReplayAttempt[] = [];

    for (const selection of selections) {
      const { sourceEventId, schemaVersion } = selection;
      const lines = this.store.getLinesBySourceEvent(sourceEventId, schemaVersion);

      if (lines.length === 0) {
        const attempt: ReplayAttempt = {
          attemptId: this.newAttemptId(),
          sourceEventId,
          schemaVersion,
          operatorCorrelationId,
          attemptedAt: this.now(),
          result: 'failed',
          error: 'no export lines found for source event and schema version',
        };
        attempts.push(attempt);
        this.store.recordReplayAttempt(attempt);
        continue;
      }

      for (const line of lines) {
        // Protect already-accepted/finalized siblings from replay.
        if (line.status === 'accepted' || line.finalizedAt) {
          skipped.push({ line, reason: 'skipped-finalized' });
          continue;
        }

        // Only unresolved (failed) lines are eligible for replay.
        if (line.status !== 'failed') {
          skipped.push({ line, reason: 'skipped-resolved' });
          continue;
        }

        const attempt: ReplayAttempt = {
          attemptId: this.newAttemptId(),
          sourceEventId,
          schemaVersion,
          operatorCorrelationId,
          attemptedAt: this.now(),
          result: 'replayed',
        };

        try {
          const mapped = this.mapper.map(sourceEventId, schemaVersion);
          if (!mapped) {
            throw new Error('source event could not be mapped under schema version');
          }

          // Preserve deterministic ID; never regenerate it on replay.
          const updated: AccountingExportLine = {
            ...line,
            ...mapped,
            id: line.id || buildExportLineId(sourceEventId, schemaVersion),
            sourceEventId,
            schemaVersion,
            status: 'accepted',
            finalizedAt: this.now(),
            lastError: undefined,
          };

          this.store.saveLine(updated);
          replayed.push(updated);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          attempt.result = 'failed';
          attempt.error = message;

          const failedLine: AccountingExportLine = {
            ...line,
            status: 'failed',
            lastError: message,
          };
          this.store.saveLine(failedLine);
        }

        attempts.push(attempt);
        this.store.recordReplayAttempt(attempt);
      }
    }

    return { replayed, skipped, attempts };
  }
}

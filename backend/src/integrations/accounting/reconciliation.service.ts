import { createHash } from 'crypto';
import { prisma } from '../../lib/prisma.js';
import {
  reconcileJournalAgainstCheckpoint,
  type JournalEventInput,
  type LedgerCheckpointBoundary,
  type ReconciliationResult,
  type ReconciliationScope,
} from './reconciliation.js';

export interface ReconcileJournalOptions {
  network: string;
  contractId: string;
  checkpointLedgerSequence: number;
  /** When provided, limits reconciliation to a specific stream. */
  streamId?: string;
}

interface StreamEventRow {
  id: string;
  stream_id: string | number | bigint;
  event_type: string;
  amount: string | null;
  transaction_hash: string;
  ledger_sequence: number;
  is_reverted?: boolean | null;
}

function toEventInput(row: StreamEventRow): JournalEventInput {
  return {
    id: row.id,
    transactionHash: row.transaction_hash,
    eventType: row.event_type,
    amountBaseUnits: row.amount,
    ledgerSequence: Number(row.ledger_sequence),
    streamId: String(row.stream_id),
    isReverted: row.is_reverted === true,
  };
}

function persistenceId(result: ReconciliationResult): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        scope: result.scope,
        checkpoint: result.sourceCheckpoint,
        deterministicHash: result.deterministicHash,
      }),
    )
    .digest('hex');
}

export class JournalReconciliationService {
  async reconcile(options: ReconcileJournalOptions): Promise<ReconciliationResult> {
    const scope: ReconciliationScope = {
      network: options.network,
      contractId: options.contractId,
      checkpointLedgerSequence: options.checkpointLedgerSequence,
    };

    const checkpointRows = await prisma.$queryRaw<Array<{
      ledgerSequence: number;
      ledgerHash: string;
      eventsCount: number;
      isReverted: boolean;
    }>>`
      SELECT "ledgerSequence", "ledgerHash", "eventsCount", "isReverted"
      FROM "LedgerCheckpoint"
      WHERE "ledgerSequence" = ${options.checkpointLedgerSequence}
      LIMIT 1
    `;
    const checkpoint = checkpointRows[0];

    if (!checkpoint) {
      throw new Error(`Ledger checkpoint not found for sequence ${options.checkpointLedgerSequence}`);
    }

    const boundary: LedgerCheckpointBoundary = {
      ledgerSequence: Number(checkpoint.ledgerSequence),
      ledgerHash: checkpoint.ledgerHash,
      eventsCount: Number(checkpoint.eventsCount),
      isReverted: checkpoint.isReverted === true,
    };

    // Fixed snapshot boundary: only events at or below checkpoint ledger.
    // Use raw SQL to avoid coupling to generated client drift in this repo snapshot.
    const streamFilter = options.streamId ? BigInt(options.streamId) : null;
    const rows = streamFilter == null
      ? await prisma.$queryRaw<StreamEventRow[]>`
          SELECT id, "streamId" AS stream_id, "eventType" AS event_type, amount,
                 "transactionHash" AS transaction_hash, "ledgerSequence" AS ledger_sequence
          FROM "StreamEvent"
          WHERE "ledgerSequence" <= ${options.checkpointLedgerSequence}
          ORDER BY "ledgerSequence" ASC, "transactionHash" ASC, "eventType" ASC, id ASC
        `
      : await prisma.$queryRaw<StreamEventRow[]>`
          SELECT id, "streamId" AS stream_id, "eventType" AS event_type, amount,
                 "transactionHash" AS transaction_hash, "ledgerSequence" AS ledger_sequence
          FROM "StreamEvent"
          WHERE "ledgerSequence" <= ${options.checkpointLedgerSequence}
            AND "streamId" = ${streamFilter}
          ORDER BY "ledgerSequence" ASC, "transactionHash" ASC, "eventType" ASC, id ASC
        `;

    const result = reconcileJournalAgainstCheckpoint({
      scope,
      checkpoint: boundary,
      events: rows.map(toEventInput),
    });

    await this.persistResult(result);
    return result;
  }

  async persistResult(result: ReconciliationResult): Promise<void> {
    const id = persistenceId(result);
    await prisma.$executeRaw`
      INSERT INTO "JournalReconciliation" (
        "id",
        "network",
        "contractId",
        "checkpointLedgerSequence",
        "checkpointLedgerHash",
        "status",
        "postedPrincipalBaseUnits",
        "postedFeesBaseUnits",
        "postedRefundsBaseUnits",
        "ledgerPrincipalBaseUnits",
        "ledgerFeesBaseUnits",
        "ledgerRefundsBaseUnits",
        "unexplainedVarianceBaseUnits",
        "varianceCount",
        "resultHash",
        "resultJson",
        "createdAt"
      ) VALUES (
        ${id},
        ${result.scope.network},
        ${result.scope.contractId},
        ${result.sourceCheckpoint.ledgerSequence},
        ${result.sourceCheckpoint.ledgerHash},
        ${result.status},
        ${result.postedTotals.principal},
        ${result.postedTotals.fees},
        ${result.postedTotals.refunds},
        ${result.ledgerTotals.principal},
        ${result.ledgerTotals.fees},
        ${result.ledgerTotals.refunds},
        ${result.unexplainedVarianceTotal},
        ${result.variances.length},
        ${result.deterministicHash},
        ${JSON.stringify(result)}::jsonb,
        NOW()
      )
      ON CONFLICT ("id") DO UPDATE SET
        "status" = EXCLUDED."status",
        "postedPrincipalBaseUnits" = EXCLUDED."postedPrincipalBaseUnits",
        "postedFeesBaseUnits" = EXCLUDED."postedFeesBaseUnits",
        "postedRefundsBaseUnits" = EXCLUDED."postedRefundsBaseUnits",
        "ledgerPrincipalBaseUnits" = EXCLUDED."ledgerPrincipalBaseUnits",
        "ledgerFeesBaseUnits" = EXCLUDED."ledgerFeesBaseUnits",
        "ledgerRefundsBaseUnits" = EXCLUDED."ledgerRefundsBaseUnits",
        "unexplainedVarianceBaseUnits" = EXCLUDED."unexplainedVarianceBaseUnits",
        "varianceCount" = EXCLUDED."varianceCount",
        "resultHash" = EXCLUDED."resultHash",
        "resultJson" = EXCLUDED."resultJson"
    `;
  }
}

export const journalReconciliationService = new JournalReconciliationService();

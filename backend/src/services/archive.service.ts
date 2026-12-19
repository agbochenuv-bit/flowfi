import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../generated/prisma/index.js';
import type { PrismaClient } from '../generated/prisma/index.js';

export interface ArchiveConfig {
  retentionLedgers?: number;
  retentionDays?: number;
  batchSize?: number;
}

export interface ArchiveBatchResult {
  batchId: string;
  archivedCount: number;
  integrityHash: string;
  fromLedger: number;
  toLedger: number;
}

export interface VerifyResult {
  batchId: string;
  ok: boolean;
  expectedHash: string;
  actualHash: string;
  mismatches: Array<{ eventId: string; reason: string }>;
}

export interface RestoreResult {
  batchId: string;
  restoredCount: number;
  alreadyRestored: boolean;
}

export interface RetentionRangeLockInput {
  fromLedger: number;
  toLedger: number;
  scopeType: 'REPLAY' | 'DISPUTE' | 'EXPORT';
  scopeId: string;
  expiresAt?: Date;
}

export interface EventListQuery {
  streamId?: bigint;
  fromLedger?: number;
  toLedger?: number;
  limit?: number;
  offset?: number;
  includeArchive?: boolean;
}

export interface EventListRow {
  id: string;
  streamId: bigint;
  eventType: string;
  transactionHash: string;
  ledgerSequence: number;
  timestamp: bigint;
  metadata: string | null;
  source: 'hot' | 'archive';
}

interface StreamEventRow {
  id: string;
  streamId: bigint;
  eventType: string;
  amount: string | null;
  transactionHash: string;
  ledgerSequence: number;
  timestamp: bigint;
  metadata: string | null;
  configId: string | null;
  createdAt: Date;
}

interface ArchivedEventRow extends StreamEventRow {
  archiveBatchId: string;
  isReverted: boolean;
}

interface ArchiveBatchRow {
  id: string;
  manifestHash: string;
  eventCount: number;
  fromLedger: number;
  toLedger: number;
  restoredAt: Date | null;
}

export const EVENT_RETENTION_ADVISORY_LOCK_ID = 687329104;
const DEFAULT_RETENTION_DAYS = 30;
const DEFAULT_BATCH_SIZE = 5_000;
const MAX_BATCH_SIZE = 20_000;

export function resolveArchiveConfig(env: NodeJS.ProcessEnv = process.env): ArchiveConfig {
  const ledgers = env.EVENT_ARCHIVE_RETENTION_LEDGERS;
  const days = env.EVENT_ARCHIVE_RETENTION_DAYS;
  const batchSize = env.EVENT_ARCHIVE_BATCH_SIZE;
  const parsed = {
    retentionLedgers: ledgers === undefined || ledgers === '' ? undefined : Number(ledgers),
    retentionDays: days === undefined || days === '' ? undefined : Number(days),
    batchSize: batchSize === undefined || batchSize === '' ? undefined : Number(batchSize),
  };
  for (const [name, value] of Object.entries(parsed)) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
      throw new Error(`${name} must be a non-negative integer`);
    }
  }
  if (parsed.batchSize !== undefined && parsed.batchSize === 0) {
    throw new Error('EVENT_ARCHIVE_BATCH_SIZE must be greater than zero');
  }
  return parsed;
}

function serializedEvent(event: StreamEventRow): string {
  return JSON.stringify({
    id: event.id,
    streamId: event.streamId.toString(),
    eventType: event.eventType,
    amount: event.amount,
    transactionHash: event.transactionHash,
    ledgerSequence: event.ledgerSequence,
    timestamp: event.timestamp.toString(),
    metadata: event.metadata,
    configId: event.configId,
    createdAt: event.createdAt.toISOString(),
  });
}

export function computeArchiveManifestHash(events: StreamEventRow[]): string {
  const ordered = [...events].sort(
    (a, b) => a.ledgerSequence - b.ledgerSequence || a.id.localeCompare(b.id),
  );
  const hash = createHash('sha256');
  for (const event of ordered) hash.update(`${serializedEvent(event)}\n`);
  return hash.digest('hex');
}

export async function restoreArchivedEventsForRollback(
  tx: Prisma.TransactionClient,
  safeLedger: number,
): Promise<void> {
  const affected = await tx.$queryRaw<Array<{ archiveBatchId: string }>>`
    SELECT DISTINCT "archiveBatchId"
    FROM "StreamEventArchive"
    WHERE "ledgerSequence" > ${safeLedger} AND "isReverted" = false
  `;

  for (const { archiveBatchId } of affected) {
    const batches = await tx.$queryRaw<ArchiveBatchRow[]>`
      SELECT * FROM "ArchiveBatch" WHERE "id" = ${archiveBatchId} FOR UPDATE
    `;
    const batch = batches[0];
    if (!batch) throw new Error(`ArchiveBatch ${archiveBatchId} not found`);
    const events = await tx.$queryRaw<ArchivedEventRow[]>`
      SELECT * FROM "StreamEventArchive"
      WHERE "archiveBatchId" = ${archiveBatchId}
      ORDER BY "ledgerSequence", "id"
    `;
    if (
      events.length !== batch.eventCount ||
      computeArchiveManifestHash(events) !== batch.manifestHash
    ) {
      throw new Error(`ArchiveBatch ${archiveBatchId} failed manifest verification`);
    }

    const activeEvents = events.filter((event) => !event.isReverted);
    for (let offset = 0; offset < activeEvents.length; offset += 500) {
      const values = activeEvents.slice(offset, offset + 500).map(
        (event) => Prisma.sql`(
          ${event.id}, ${event.streamId}, ${event.eventType}, ${event.amount},
          ${event.transactionHash}, ${event.ledgerSequence}, ${event.timestamp},
          ${event.metadata}, ${event.configId}, ${event.createdAt}
        )`,
      );
      if (values.length === 0) continue;
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "StreamEvent"
          ("id", "streamId", "eventType", "amount", "transactionHash",
           "ledgerSequence", "timestamp", "metadata", "configId", "createdAt")
        VALUES ${Prisma.join(values)}
        ON CONFLICT ("id") DO NOTHING
      `);
    }
    if (batch.restoredAt === null) {
      await tx.$executeRaw`
        UPDATE "ArchiveBatch" SET "restoredAt" = CURRENT_TIMESTAMP
        WHERE "id" = ${archiveBatchId}
      `;
    }
  }

  await tx.$executeRaw`
    UPDATE "StreamEventArchive"
    SET "isReverted" = true
    WHERE "ledgerSequence" > ${safeLedger} AND "isReverted" = false
  `;
}

export class ArchiveService {
  constructor(private readonly prisma: PrismaClient) {}

  private async getSafeRetentionLedger(): Promise<number | null> {
    const rawDepth = process.env.INDEXER_FINALITY_DEPTH;
    const finalityDepth = rawDepth === undefined || rawDepth === '' ? 1 : Number(rawDepth);
    if (!Number.isSafeInteger(finalityDepth) || finalityDepth < 0) {
      throw new Error('INDEXER_FINALITY_DEPTH must be a non-negative integer');
    }
    const rows = await this.prisma.$queryRaw<Array<{ safeLedger: number | null }>>`
      SELECT (MAX("ledgerSequence") - ${finalityDepth})::integer AS "safeLedger"
      FROM "LedgerCheckpoint"
      WHERE "isReverted" = false
    `;
    const safeLedger = rows[0]?.safeLedger;
    return safeLedger === null || safeLedger === undefined || safeLedger < 0
      ? null
      : safeLedger;
  }

  async protectRange(input: RetentionRangeLockInput): Promise<string> {
    this.validateRange(input.fromLedger, input.toLedger);
    if (!input.scopeId.trim()) throw new Error('scopeId is required');
    const id = randomUUID();
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(${EVENT_RETENTION_ADVISORY_LOCK_ID})`;
      await tx.$executeRaw`
        DELETE FROM "RetentionRangeLock"
        WHERE "expiresAt" IS NOT NULL AND "expiresAt" <= CURRENT_TIMESTAMP
      `;
      await tx.$executeRaw`
        INSERT INTO "RetentionRangeLock"
          ("id", "fromLedger", "toLedger", "scopeType", "scopeId", "expiresAt")
        VALUES (
          ${id}, ${input.fromLedger}, ${input.toLedger}, ${input.scopeType},
          ${input.scopeId}, ${input.expiresAt ?? null}
        )
      `;
    });
    return id;
  }

  async releaseRangeLock(id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(${EVENT_RETENTION_ADVISORY_LOCK_ID})`;
      await tx.$executeRaw`DELETE FROM "RetentionRangeLock" WHERE "id" = ${id}`;
    });
  }

  async computeRetentionBoundary(
    config: ArchiveConfig = resolveArchiveConfig(),
  ): Promise<number | null> {
    const safeLedger = await this.getSafeRetentionLedger();
    if (safeLedger === null) return null;

    if (config.retentionLedgers !== undefined) {
      const rows = await this.prisma.$queryRaw<Array<{ ledgerSequence: number }>>`
        SELECT MAX("ledgerSequence")::integer AS "ledgerSequence"
        FROM "LedgerCheckpoint" WHERE "isReverted" = false
      `;
      const latest = rows[0]?.ledgerSequence;
      if (latest === null || latest === undefined) return null;
      const boundary = latest - config.retentionLedgers;
      return boundary < 0 ? null : Math.min(boundary, safeLedger);
    }

    const days = config.retentionDays ?? DEFAULT_RETENTION_DAYS;
    const cutoff = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.$queryRaw<Array<{ ledgerSequence: number }>>`
      SELECT MAX("ledgerSequence")::integer AS "ledgerSequence"
      FROM "StreamEvent" WHERE "createdAt" < ${cutoff}
    `;
    const ageBoundary = rows[0]?.ledgerSequence;
    return ageBoundary === null || ageBoundary === undefined
      ? null
      : Math.min(ageBoundary, safeLedger);
  }

  async archiveOlderThan(
    boundary: number,
    config: ArchiveConfig = resolveArchiveConfig(),
  ): Promise<ArchiveBatchResult | null> {
    if (!Number.isSafeInteger(boundary) || boundary < 0) {
      throw new Error('boundary must be a non-negative integer');
    }
    const safeLedger = await this.getSafeRetentionLedger();
    if (safeLedger === null) return null;
    const safeBoundary = Math.min(boundary, safeLedger);
    const batchSize = config.batchSize ?? DEFAULT_BATCH_SIZE;
    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH_SIZE) {
      throw new Error(`batchSize must be between 1 and ${MAX_BATCH_SIZE}`);
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(${EVENT_RETENTION_ADVISORY_LOCK_ID})`;
      const events = await tx.$queryRaw<StreamEventRow[]>`
        SELECT e.*
        FROM "StreamEvent" e
        WHERE e."ledgerSequence" <= ${safeBoundary}
          AND NOT EXISTS (
            SELECT 1 FROM "StreamEventArchive" a
            WHERE a."id" = e."id"
              AND a."ledgerSequence" = e."ledgerSequence"
              AND a."isReverted" = false
          )
          AND NOT EXISTS (
            SELECT 1 FROM "RetentionRangeLock" l
            WHERE l."fromLedger" <= e."ledgerSequence"
              AND l."toLedger" >= e."ledgerSequence"
              AND (l."expiresAt" IS NULL OR l."expiresAt" > CURRENT_TIMESTAMP)
          )
        ORDER BY e."ledgerSequence", e."id"
        LIMIT ${batchSize}
        FOR UPDATE OF e SKIP LOCKED
      `;
      if (events.length === 0) return null;

      const integrityHash = computeArchiveManifestHash(events);
      const batchId = randomUUID();
      const fromLedger = events[0]!.ledgerSequence;
      const toLedger = events[events.length - 1]!.ledgerSequence;
      await tx.$executeRaw`
        INSERT INTO "ArchiveBatch"
          ("id", "manifestHash", "eventCount", "fromLedger", "toLedger")
        VALUES (${batchId}, ${integrityHash}, ${events.length}, ${fromLedger}, ${toLedger})
      `;

      for (let offset = 0; offset < events.length; offset += 500) {
        const values = events.slice(offset, offset + 500).map(
          (event) => Prisma.sql`(
            ${event.id}, ${batchId}, ${event.streamId}, ${event.eventType},
            ${event.amount}, ${event.transactionHash}, ${event.ledgerSequence},
            ${event.timestamp}, ${event.metadata}, ${event.configId}, ${event.createdAt}
          )`,
        );
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "StreamEventArchive"
            ("id", "archiveBatchId", "streamId", "eventType", "amount",
             "transactionHash", "ledgerSequence", "timestamp", "metadata",
             "configId", "createdAt")
          VALUES ${Prisma.join(values)}
        `);
      }
      const eventKeys = events.map(
        (event) => Prisma.sql`(${event.id}, ${event.ledgerSequence})`,
      );
      await tx.$executeRaw(Prisma.sql`
        DELETE FROM "StreamEvent"
        WHERE ("id", "ledgerSequence") IN (${Prisma.join(eventKeys)})
      `);

      return {
        batchId,
        archivedCount: events.length,
        integrityHash,
        fromLedger,
        toLedger,
      };
    });
  }

  async runArchival(
    config: ArchiveConfig = resolveArchiveConfig(),
  ): Promise<ArchiveBatchResult | null> {
    const boundary = await this.computeRetentionBoundary(config);
    return boundary === null ? null : this.archiveOlderThan(boundary, config);
  }

  async verifyArchiveBatch(id: string): Promise<VerifyResult> {
    const batches = await this.prisma.$queryRaw<ArchiveBatchRow[]>`
      SELECT * FROM "ArchiveBatch" WHERE "id" = ${id}
    `;
    const batch = batches[0];
    if (!batch) throw new Error(`ArchiveBatch ${id} not found`);
    const events = await this.prisma.$queryRaw<ArchivedEventRow[]>`
      SELECT * FROM "StreamEventArchive"
      WHERE "archiveBatchId" = ${id}
      ORDER BY "ledgerSequence", "id"
    `;
    const actualHash = computeArchiveManifestHash(events);
    const mismatches: VerifyResult['mismatches'] = [];
    if (events.length !== batch.eventCount) {
      mismatches.push({
        eventId: '*',
        reason: `event count mismatch: expected ${batch.eventCount}, found ${events.length}`,
      });
    }
    if (actualHash !== batch.manifestHash) {
      mismatches.push({ eventId: '*', reason: 'manifest hash mismatch' });
    }
    return {
      batchId: id,
      ok: mismatches.length === 0,
      expectedHash: batch.manifestHash,
      actualHash,
      mismatches,
    };
  }

  async restoreArchiveBatch(id: string): Promise<RestoreResult> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(${EVENT_RETENTION_ADVISORY_LOCK_ID})`;
      const batches = await tx.$queryRaw<ArchiveBatchRow[]>`
        SELECT * FROM "ArchiveBatch" WHERE "id" = ${id} FOR UPDATE
      `;
      const batch = batches[0];
      if (!batch) throw new Error(`ArchiveBatch ${id} not found`);
      const events = await tx.$queryRaw<ArchivedEventRow[]>`
        SELECT * FROM "StreamEventArchive"
        WHERE "archiveBatchId" = ${id}
        ORDER BY "ledgerSequence", "id"
      `;
      const actualHash = computeArchiveManifestHash(events);
      if (events.length !== batch.eventCount || actualHash !== batch.manifestHash) {
        throw new Error(`ArchiveBatch ${id} failed manifest verification`);
      }

      let restoredCount = 0;
      const activeEvents = events.filter((event) => !event.isReverted);
      for (let offset = 0; offset < activeEvents.length; offset += 500) {
        const values = activeEvents.slice(offset, offset + 500).map(
          (event) => Prisma.sql`(
            ${event.id}, ${event.streamId}, ${event.eventType}, ${event.amount},
            ${event.transactionHash}, ${event.ledgerSequence}, ${event.timestamp},
            ${event.metadata}, ${event.configId}, ${event.createdAt}
          )`,
        );
        restoredCount += await tx.$executeRaw(Prisma.sql`
          INSERT INTO "StreamEvent"
            ("id", "streamId", "eventType", "amount", "transactionHash",
             "ledgerSequence", "timestamp", "metadata", "configId", "createdAt")
          VALUES ${Prisma.join(values)}
          ON CONFLICT ("id") DO NOTHING
        `);
      }
      if (batch.restoredAt === null) {
        await tx.$executeRaw`
          UPDATE "ArchiveBatch" SET "restoredAt" = CURRENT_TIMESTAMP WHERE "id" = ${id}
        `;
      }
      return { batchId: id, restoredCount, alreadyRestored: batch.restoredAt !== null };
    });
  }

  async listEvents(query: EventListQuery): Promise<EventListRow[]> {
    const limit = query.limit ?? 100;
    const offset = query.offset ?? 0;
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new Error('limit must be an integer from 1 to 1000');
    }
    if (!Number.isInteger(offset) || offset < 0) throw new Error('offset must be non-negative');
    if (query.fromLedger !== undefined && query.toLedger !== undefined) {
      this.validateRange(query.fromLedger, query.toLedger);
    }

    const streamFilter =
      query.streamId === undefined ? Prisma.empty : Prisma.sql`AND "streamId" = ${query.streamId}`;
    const fromFilter =
      query.fromLedger === undefined ? Prisma.empty : Prisma.sql`AND "ledgerSequence" >= ${query.fromLedger}`;
    const toFilter =
      query.toLedger === undefined ? Prisma.empty : Prisma.sql`AND "ledgerSequence" <= ${query.toLedger}`;
    const take = limit + offset;
    const hot = await this.prisma.$queryRaw<StreamEventRow[]>(Prisma.sql`
      SELECT * FROM "StreamEvent"
      WHERE TRUE ${streamFilter} ${fromFilter} ${toFilter}
      ORDER BY "ledgerSequence", "id" LIMIT ${take}
    `);
    const archived = query.includeArchive
      ? await this.prisma.$queryRaw<ArchivedEventRow[]>(Prisma.sql`
          SELECT * FROM "StreamEventArchive"
          WHERE "isReverted" = false ${streamFilter} ${fromFilter} ${toFilter}
          ORDER BY "ledgerSequence", "id" LIMIT ${take}
        `)
      : [];
    const merged = [
      ...hot.map((event) => ({ ...event, source: 'hot' as const })),
      ...archived.map((event) => ({ ...event, source: 'archive' as const })),
    ].sort(
      (a, b) => a.ledgerSequence - b.ledgerSequence || a.id.localeCompare(b.id),
    );
    const seen = new Set<string>();
    const unique = merged.filter((event) => {
      if (seen.has(event.id)) return false;
      seen.add(event.id);
      return true;
    });
    return unique.slice(offset, offset + limit).map((event) => ({
      id: event.id,
      streamId: event.streamId,
      eventType: event.eventType,
      transactionHash: event.transactionHash,
      ledgerSequence: event.ledgerSequence,
      timestamp: event.timestamp,
      metadata: event.metadata,
      source: event.source,
    }));
  }

  private validateRange(fromLedger: number, toLedger: number): void {
    if (
      !Number.isSafeInteger(fromLedger) ||
      !Number.isSafeInteger(toLedger) ||
      fromLedger < 0 ||
      toLedger < fromLedger
    ) {
      throw new Error('ledger range must contain non-negative integers in ascending order');
    }
  }
}

export default ArchiveService;

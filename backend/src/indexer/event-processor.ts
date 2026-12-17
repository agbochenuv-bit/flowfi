import { createHash } from 'crypto';
import { PrismaClient, Prisma } from '@prisma/client';

/**
 * Canonical digest of a decoded event payload.
 *
 * Keys are sorted recursively so that semantically identical payloads always
 * produce the same digest regardless of property insertion order. This digest
 * is the basis for deciding whether a duplicate event identity is an
 * idempotent replay or a data-integrity conflict.
 */
export function canonicalPayloadDigest(payload: unknown): string {
  const canonical = canonicalize(payload);
  return createHash('sha256').update(canonical).digest('hex');
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`)
    .join(',')}}`;
}

export interface IndexedEventInput {
  /** Stable event identity (e.g. chainId:txHash:logIndex). */
  eventId: string;
  chainId: number;
  blockNumber: number;
  blockHash: string;
  txHash: string;
  logIndex: number;
  /** Decoded event payload. */
  payload: unknown;
  /** Provider that delivered this event, for provenance. */
  provider: string;
}

export type EventProcessResult =
  | { status: 'inserted'; eventId: string }
  | { status: 'idempotent'; eventId: string }
  | { status: 'quarantined'; eventId: string; conflictId: string };

/**
 * Processes a single indexed event.
 *
 * - New identity: persisted and projected.
 * - Duplicate identity with matching canonical digest: treated as an
 *   idempotent replay (no write).
 * - Duplicate identity with a differing canonical digest: quarantined with
 *   both provenance records preserved, and dependent financial projection for
 *   the affected range is halted until an audited resolution is recorded.
 */
export class EventProcessor {
  constructor(private readonly prisma: PrismaClient) {}

  async processEvent(input: IndexedEventInput): Promise<EventProcessResult> {
    const digest = canonicalPayloadDigest(input.payload);

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.indexedEvent.findUnique({
        where: { eventId: input.eventId },
      });

      if (!existing) {
        await tx.indexedEvent.create({
          data: {
            eventId: input.eventId,
            chainId: input.chainId,
            blockNumber: input.blockNumber,
            blockHash: input.blockHash,
            txHash: input.txHash,
            logIndex: input.logIndex,
            payload: input.payload as Prisma.InputJsonValue,
            payloadDigest: digest,
            provider: input.provider,
          },
        });
        return { status: 'inserted', eventId: input.eventId };
      }

      if (existing.payloadDigest === digest) {
        return { status: 'idempotent', eventId: input.eventId };
      }

      // Conflicting duplicate: preserve both provenance records and halt
      // dependent financial projection for the affected range.
      const conflict = await tx.eventConflict.create({
        data: {
          eventId: input.eventId,
          chainId: input.chainId,
          blockNumber: input.blockNumber,
          existingBlockHash: existing.blockHash,
          existingTxHash: existing.txHash,
          existingLogIndex: existing.logIndex,
          existingProvider: existing.provider,
          existingPayload: existing.payload as Prisma.InputJsonValue,
          existingDigest: existing.payloadDigest,
          incomingBlockHash: input.blockHash,
          incomingTxHash: input.txHash,
          incomingLogIndex: input.logIndex,
          incomingProvider: input.provider,
          incomingPayload: input.payload as Prisma.InputJsonValue,
          incomingDigest: digest,
          status: 'OPEN',
        },
      });

      await tx.projectionHalt.upsert({
        where: {
          chainId_blockNumber: {
            chainId: input.chainId,
            blockNumber: input.blockNumber,
          },
        },
        create: {
          chainId: input.chainId,
          blockNumber: input.blockNumber,
          reason: `conflicting duplicate event ${input.eventId}`,
          conflictId: conflict.id,
        },
        update: {
          reason: `conflicting duplicate event ${input.eventId}`,
          conflictId: conflict.id,
        },
      });

      return {
        status: 'quarantined',
        eventId: input.eventId,
        conflictId: conflict.id,
      };
    });
  }

  /**
   * Audited resolution path. Preserves the conflicting evidence by recording
   * the resolution decision and actor rather than deleting the conflict row.
   * Only after resolution is the projection halt for the range cleared.
   */
  async resolveConflict(params: {
    conflictId: string;
    resolution: 'KEEP_EXISTING' | 'ACCEPT_INCOMING';
    resolvedBy: string;
    note?: string;
  }): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const conflict = await tx.eventConflict.findUnique({
        where: { id: params.conflictId },
      });
      if (!conflict) {
        throw new Error(`conflict ${params.conflictId} not found`);
      }
      if (conflict.status !== 'OPEN') {
        throw new Error(`conflict ${params.conflictId} already resolved`);
      }

      if (params.resolution === 'ACCEPT_INCOMING') {
        await tx.indexedEvent.update({
          where: { eventId: conflict.eventId },
          data: {
            blockHash: conflict.incomingBlockHash,
            txHash: conflict.incomingTxHash,
            logIndex: conflict.incomingLogIndex,
            provider: conflict.incomingProvider,
            payload: conflict.incomingPayload as Prisma.InputJsonValue,
            payloadDigest: conflict.incomingDigest,
          },
        });
      }

      await tx.eventConflict.update({
        where: { id: conflict.id },
        data: {
          status: 'RESOLVED',
          resolution: params.resolution,
          resolvedBy: params.resolvedBy,
          resolutionNote: params.note ?? null,
          resolvedAt: new Date(),
        },
      });

      await tx.projectionHalt.deleteMany({
        where: {
          chainId: conflict.chainId,
          blockNumber: conflict.blockNumber,
          conflictId: conflict.id,
        },
      });
    });
  }
}

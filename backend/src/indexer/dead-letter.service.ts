import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export type DeadLetterReason =
  | 'PROCESSING_ERROR'
  | 'CONFLICTING_DUPLICATE'
  | 'UNRESOLVED_CONFLICT';

export interface DeadLetterRecord {
  id: string;
  eventId: string;
  reason: DeadLetterReason;
  provider: string;
  chainId: number;
  blockNumber: number;
  transactionHash: string;
  logIndex: number;
  payloadDigest: string;
  existingPayloadDigest?: string;
  existingProvenance?: Record<string, unknown>;
  incomingProvenance?: Record<string, unknown>;
  payload?: Record<string, unknown>;
  resolved: boolean;
  resolution?: string;
  resolvedBy?: string;
  resolvedAt?: Date;
  createdAt: Date;
}

export interface QuarantineConflictInput {
  eventId: string;
  provider: string;
  chainId: number;
  blockNumber: number;
  transactionHash: string;
  logIndex: number;
  payloadDigest: string;
  existingPayloadDigest: string;
  existingProvenance: Record<string, unknown>;
  incomingProvenance: Record<string, unknown>;
  payload?: Record<string, unknown>;
}

export interface ResolveConflictInput {
  deadLetterId: string;
  resolution: 'KEEP_EXISTING' | 'ACCEPT_INCOMING' | 'MANUAL_REVIEW_COMPLETE';
  resolvedBy: string;
  note?: string;
}

/**
 * Dead-letter diagnostics for the indexer.
 *
 * Conflicting duplicate event payloads are quarantined here with both
 * provenance records preserved so that an audited resolution can be made
 * without erasing evidence of upstream disagreement.
 */
@Injectable()
export class DeadLetterService {
  private readonly logger = new Logger(DeadLetterService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Quarantine a conflicting duplicate event payload.
   *
   * Both the existing and incoming provenance records are persisted so the
   * conflict can be reviewed and resolved deterministically. Dependent
   * financial projection for the affected range must be halted by the caller
   * when this returns a quarantined record.
   */
  async quarantineConflict(input: QuarantineConflictInput): Promise<DeadLetterRecord> {
    const record = await this.prisma.deadLetterEvent.create({
      data: {
        eventId: input.eventId,
        reason: 'CONFLICTING_DUPLICATE',
        provider: input.provider,
        chainId: input.chainId,
        blockNumber: input.blockNumber,
        transactionHash: input.transactionHash,
        logIndex: input.logIndex,
        payloadDigest: input.payloadDigest,
        existingPayloadDigest: input.existingPayloadDigest,
        existingProvenance: input.existingProvenance as any,
        incomingProvenance: input.incomingProvenance as any,
        payload: (input.payload ?? null) as any,
        resolved: false,
      },
    });

    this.logger.warn(
      `Quarantined conflicting duplicate event ${input.eventId} ` +
        `(existing=${input.existingPayloadDigest}, incoming=${input.payloadDigest})`,
    );

    return record as unknown as DeadLetterRecord;
  }

  /**
   * Record an audited resolution for a quarantined conflict while preserving
   * the original conflicting evidence.
   */
  async resolveConflict(input: ResolveConflictInput): Promise<DeadLetterRecord> {
    const existing = await this.prisma.deadLetterEvent.findUnique({
      where: { id: input.deadLetterId },
    });

    if (!existing) {
      throw new Error(`Dead-letter record ${input.deadLetterId} not found`);
    }

    if (existing.resolved) {
      throw new Error(`Dead-letter record ${input.deadLetterId} already resolved`);
    }

    const resolutionNote = input.note
      ? `${input.resolution}: ${input.note}`
      : input.resolution;

    const updated = await this.prisma.deadLetterEvent.update({
      where: { id: input.deadLetterId },
      data: {
        resolved: true,
        resolution: resolutionNote,
        resolvedBy: input.resolvedBy,
        resolvedAt: new Date(),
      },
    });

    this.logger.log(
      `Resolved dead-letter ${input.deadLetterId} as ${input.resolution} by ${input.resolvedBy}`,
    );

    return updated as unknown as DeadLetterRecord;
  }

  /**
   * List unresolved conflicts for review, bounded by limit.
   */
  async listUnresolvedConflicts(limit = 100): Promise<DeadLetterRecord[]> {
    const records = await this.prisma.deadLetterEvent.findMany({
      where: { reason: 'CONFLICTING_DUPLICATE', resolved: false },
      orderBy: { createdAt: 'asc' },
      take: Math.min(Math.max(limit, 1), 500),
    });

    return records as unknown as DeadLetterRecord[];
  }
}

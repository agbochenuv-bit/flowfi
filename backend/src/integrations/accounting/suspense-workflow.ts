import crypto from 'crypto';

export type SettledAccountingCategory = 'principal' | 'withdrawal' | 'refund' | 'fee';

export interface IncomingChainEvent {
  eventId: string;
  network: string;
  contractId: string;
  transactionHash: string;
  ledgerSequence: number;
  rawEventType: string;
  schemaVersion: string;
  amountBaseUnits?: string;
  rawPayload: Record<string, unknown>;
}

export interface SuspenseEntry {
  suspenseId: string;
  status: 'unclassified' | 'reclassified';
  provenance: {
    eventId: string;
    network: string;
    contractId: string;
    transactionHash: string;
    ledgerSequence: number;
    rawEventType: string;
    schemaVersion: string;
  };
  amountBaseUnits: string | null;
  reason: 'unknown_event_type' | 'malformed_amount';
  rawPayload: Record<string, unknown>;
  recordedAt: string;
  compensatingPostingId: string | null;
}

export interface CompensatingPosting {
  postingId: string;
  suspenseId: string;
  sourceEventId: string;
  targetCategory: SettledAccountingCategory;
  amountBaseUnits: string;
  reviewerId: string;
  mappingDecisionNote: string;
  createdAt: string;
}

export interface SettledLedgerEntry {
  sourceEventId: string;
  category: SettledAccountingCategory;
  amountBaseUnits: string;
  fromCompensatingPostingId?: string;
}

const KNOWN_EVENT_MAP: Record<string, SettledAccountingCategory> = {
  CREATED: 'principal',
  DEPOSIT: 'principal',
  WITHDRAWAL: 'withdrawal',
  REFUND: 'refund',
  CANCELLED: 'refund',
  FEE_COLLECTED: 'fee',
};

/**
 * Controlled suspense workflow for unclassified or malformed chain events.
 *
 * - Unknown or malformed events are never dropped or guessed into a category.
 * - Suspense entries are excluded from settled totals until an authorized reviewer
 *   records a mapping decision, which creates an immutable compensating posting
 *   without mutating the original source event.
 */
export class AccountingSuspenseWorkflow {
  private readonly settled: SettledLedgerEntry[] = [];
  private readonly suspenseEntries = new Map<string, SuspenseEntry>();
  private readonly compensatingPostings = new Map<string, CompensatingPosting>();

  ingestEvent(event: IncomingChainEvent, recordedAt = new Date().toISOString()): {
    routedTo: 'settled' | 'suspense';
    suspenseEntry?: SuspenseEntry;
  } {
    const mappedCategory = KNOWN_EVENT_MAP[event.rawEventType];
    const hasValidAmount =
      typeof event.amountBaseUnits === 'string' && /^\d+$/.test(event.amountBaseUnits);

    if (mappedCategory && hasValidAmount) {
      this.settled.push({
        sourceEventId: event.eventId,
        category: mappedCategory,
        amountBaseUnits: event.amountBaseUnits!,
      });
      return { routedTo: 'settled' };
    }

    const reason = !mappedCategory ? 'unknown_event_type' : 'malformed_amount';
    const suspenseId = `susp_${crypto
      .createHash('sha256')
      .update(`${event.network}:${event.contractId}:${event.transactionHash}:${event.eventId}`)
      .digest('hex')
      .slice(0, 20)}`;

    const entry: SuspenseEntry = {
      suspenseId,
      status: 'unclassified',
      provenance: {
        eventId: event.eventId,
        network: event.network,
        contractId: event.contractId,
        transactionHash: event.transactionHash,
        ledgerSequence: event.ledgerSequence,
        rawEventType: event.rawEventType,
        schemaVersion: event.schemaVersion,
      },
      amountBaseUnits: hasValidAmount ? event.amountBaseUnits! : null,
      reason,
      rawPayload: Object.freeze({ ...event.rawPayload }),
      recordedAt,
      compensatingPostingId: null,
    };

    this.suspenseEntries.set(suspenseId, entry);
    return { routedTo: 'suspense', suspenseEntry: entry };
  }

  reclassifySuspenseEntry(input: {
    suspenseId: string;
    targetCategory: SettledAccountingCategory;
    amountBaseUnits: string;
    reviewerId: string;
    mappingDecisionNote: string;
    createdAt?: string;
  }): CompensatingPosting {
    const entry = this.suspenseEntries.get(input.suspenseId);
    if (!entry) {
      throw new Error(`Suspense entry not found: ${input.suspenseId}`);
    }
    if (entry.status === 'reclassified') {
      throw new Error(`Suspense entry ${input.suspenseId} has already been reclassified`);
    }
    if (!/^\d+$/.test(input.amountBaseUnits)) {
      throw new Error('amountBaseUnits must be a non-negative integer string');
    }
    if (!input.reviewerId.trim() || !input.mappingDecisionNote.trim()) {
      throw new Error('reviewerId and mappingDecisionNote are required');
    }

    const postingId = `comp_${crypto
      .createHash('sha256')
      .update(`${entry.suspenseId}:${input.targetCategory}:${input.amountBaseUnits}:${input.reviewerId}`)
      .digest('hex')
      .slice(0, 20)}`;

    const posting: CompensatingPosting = {
      postingId,
      suspenseId: entry.suspenseId,
      sourceEventId: entry.provenance.eventId,
      targetCategory: input.targetCategory,
      amountBaseUnits: input.amountBaseUnits,
      reviewerId: input.reviewerId.trim(),
      mappingDecisionNote: input.mappingDecisionNote.trim(),
      createdAt: input.createdAt ?? new Date().toISOString(),
    };

    this.compensatingPostings.set(postingId, posting);
    // Preserve original provenance/payload untouched; only link the compensating posting
    this.suspenseEntries.set(entry.suspenseId, {
      ...entry,
      status: 'reclassified',
      compensatingPostingId: postingId,
    });
    this.settled.push({
      sourceEventId: entry.provenance.eventId,
      category: input.targetCategory,
      amountBaseUnits: input.amountBaseUnits,
      fromCompensatingPostingId: postingId,
    });

    return posting;
  }

  getSettledTotals(): Record<SettledAccountingCategory, string> {
    const totals: Record<SettledAccountingCategory, bigint> = {
      principal: 0n,
      withdrawal: 0n,
      refund: 0n,
      fee: 0n,
    };
    for (const item of this.settled) {
      totals[item.category] += BigInt(item.amountBaseUnits);
    }
    return {
      principal: totals.principal.toString(),
      withdrawal: totals.withdrawal.toString(),
      refund: totals.refund.toString(),
      fee: totals.fee.toString(),
    };
  }

  listSuspenseEntries(status?: 'unclassified' | 'reclassified'): SuspenseEntry[] {
    const all = Array.from(this.suspenseEntries.values());
    return status ? all.filter((e) => e.status === status) : all;
  }

  getCompensatingPosting(postingId: string): CompensatingPosting | undefined {
    return this.compensatingPostings.get(postingId);
  }
}

export const accountingSuspenseWorkflow = new AccountingSuspenseWorkflow();

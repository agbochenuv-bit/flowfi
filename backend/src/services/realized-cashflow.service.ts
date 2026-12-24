import crypto from 'crypto';

export type RealizedMovementType = 'DEPOSIT' | 'WITHDRAWAL' | 'REFUND' | 'FEE';

export interface CanonicalStreamEvent {
  eventId: string;
  streamId: string;
  network: string;
  transactionHash: string;
  ledgerSequence: number;
  occurredAt: string; // ISO-8601 UTC timestamp
  eventType: RealizedMovementType | 'ACCRUAL_SNAPSHOT' | 'METADATA_UPDATED';
  assetCode: string;
  assetDecimals: number;
  /** Exact base-unit integer string. */
  amountBaseUnits: string;
  isReverted?: boolean;
}

export interface ProjectedAccrualContext {
  accruedClaimableBaseUnits: string;
  projectedRemainingBaseUnits: string;
  asOfTimestamp: string;
}

export interface RealizedCashFlowQuery {
  streamId: string;
  network: string;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
  events: CanonicalStreamEvent[];
  projections?: ProjectedAccrualContext;
  checkpointLedgerSequence: number;
  checkpointCapturedAt: string;
}

export interface RealizedMovementLine {
  eventId: string;
  movementType: RealizedMovementType;
  network: string;
  transactionHash: string;
  ledgerSequence: number;
  occurredAt: string;
  assetUnits: {
    assetCode: string;
    decimals: number;
    amountBaseUnits: string;
  };
}

export interface RealizedCashFlowStatement {
  streamId: string;
  network: string;
  window: {
    from: string | null;
    to: string | null;
  };
  freshness: {
    checkpointLedgerSequence: number;
    checkpointCapturedAt: string;
  };
  realizedTotals: {
    depositsBaseUnits: string;
    withdrawalsBaseUnits: string;
    refundsBaseUnits: string;
    feesBaseUnits: string;
    netRealizedFlowBaseUnits: string;
  };
  projections: {
    excludedFromRealizedTotals: true;
    accruedClaimableBaseUnits: string | null;
    projectedRemainingBaseUnits: string | null;
    asOfTimestamp: string | null;
  };
  pagination: {
    limit: number;
    nextCursor: string | null;
    totalRealizedMovements: number;
  };
  movements: RealizedMovementLine[];
  deterministicHash: string;
}

const REALIZED_TYPES = new Set<string>(['DEPOSIT', 'WITHDRAWAL', 'REFUND', 'FEE']);

function encodeCursor(ledgerSequence: number, eventId: string): string {
  return Buffer.from(JSON.stringify({ ledgerSequence, eventId }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { ledgerSequence: number; eventId: string } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      ledgerSequence?: unknown;
      eventId?: unknown;
    };
    if (typeof parsed.ledgerSequence !== 'number' || typeof parsed.eventId !== 'string') {
      throw new Error('invalid cursor');
    }
    return { ledgerSequence: parsed.ledgerSequence, eventId: parsed.eventId };
  } catch {
    throw new Error('Invalid pagination cursor');
  }
}

/**
 * Generates a stream-level realized cash-flow statement strictly from canonical
 * indexed ledger events. Unrealized accrual / claimable balances are never mixed
 * into realized totals and are reported only under the explicitly separated
 * `projections` section.
 */
export function buildRealizedCashFlowStatement(
  query: RealizedCashFlowQuery,
): RealizedCashFlowStatement {
  const fromMs = query.from ? Date.parse(query.from) : null;
  const toMs = query.to ? Date.parse(query.to) : null;

  if (query.from && Number.isNaN(fromMs)) {
    throw new Error('Invalid from timestamp');
  }
  if (query.to && Number.isNaN(toMs)) {
    throw new Error('Invalid to timestamp');
  }
  if (fromMs !== null && toMs !== null && fromMs > toMs) {
    throw new Error('from timestamp must be less than or equal to to timestamp');
  }

  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);

  // Filter strictly to canonical, non-reverted realized movements within checkpoint & time window
  const canonicalRealized = query.events
    .filter((ev) => {
      if (ev.streamId !== query.streamId || ev.network !== query.network) return false;
      if (ev.isReverted) return false;
      if (!REALIZED_TYPES.has(ev.eventType)) return false;
      if (ev.ledgerSequence > query.checkpointLedgerSequence) return false;

      const evMs = Date.parse(ev.occurredAt);
      if (Number.isNaN(evMs)) return false;
      if (fromMs !== null && evMs < fromMs) return false;
      if (toMs !== null && evMs > toMs) return false;
      return true;
    })
    .sort((a, b) => a.ledgerSequence - b.ledgerSequence || a.eventId.localeCompare(b.eventId));

  let deposits = 0n;
  let withdrawals = 0n;
  let refunds = 0n;
  let fees = 0n;

  for (const ev of canonicalRealized) {
    if (!/^\d+$/.test(ev.amountBaseUnits)) {
      throw new Error(`Invalid base-unit amount on event ${ev.eventId}`);
    }
    const amt = BigInt(ev.amountBaseUnits);
    switch (ev.eventType) {
      case 'DEPOSIT':
        deposits += amt;
        break;
      case 'WITHDRAWAL':
        withdrawals += amt;
        break;
      case 'REFUND':
        refunds += amt;
        break;
      case 'FEE':
        fees += amt;
        break;
    }
  }

  // Apply stable cursor pagination
  let startIndex = 0;
  if (query.cursor) {
    const decoded = decodeCursor(query.cursor);
    startIndex = canonicalRealized.findIndex(
      (ev) =>
        ev.ledgerSequence > decoded.ledgerSequence ||
        (ev.ledgerSequence === decoded.ledgerSequence && ev.eventId.localeCompare(decoded.eventId) > 0),
    );
    if (startIndex === -1) {
      startIndex = canonicalRealized.length;
    }
  }

  const pageSlice = canonicalRealized.slice(startIndex, startIndex + limit);
  const hasMore = startIndex + limit < canonicalRealized.length;
  const lastInPage = pageSlice.length > 0 ? pageSlice[pageSlice.length - 1] : null;
  const nextCursor =
    hasMore && lastInPage ? encodeCursor(lastInPage.ledgerSequence, lastInPage.eventId) : null;

  const movements: RealizedMovementLine[] = pageSlice.map((ev) => ({
    eventId: ev.eventId,
    movementType: ev.eventType as RealizedMovementType,
    network: ev.network,
    transactionHash: ev.transactionHash,
    ledgerSequence: ev.ledgerSequence,
    occurredAt: ev.occurredAt,
    assetUnits: {
      assetCode: ev.assetCode,
      decimals: ev.assetDecimals,
      amountBaseUnits: ev.amountBaseUnits,
    },
  }));

  const netRealizedFlow = deposits - withdrawals - refunds - fees;

  const payload = {
    streamId: query.streamId,
    network: query.network,
    window: {
      from: query.from ?? null,
      to: query.to ?? null,
    },
    freshness: {
      checkpointLedgerSequence: query.checkpointLedgerSequence,
      checkpointCapturedAt: query.checkpointCapturedAt,
    },
    realizedTotals: {
      depositsBaseUnits: deposits.toString(),
      withdrawalsBaseUnits: withdrawals.toString(),
      refundsBaseUnits: refunds.toString(),
      feesBaseUnits: fees.toString(),
      netRealizedFlowBaseUnits: netRealizedFlow.toString(),
    },
    projections: {
      excludedFromRealizedTotals: true as const,
      accruedClaimableBaseUnits: query.projections?.accruedClaimableBaseUnits ?? null,
      projectedRemainingBaseUnits: query.projections?.projectedRemainingBaseUnits ?? null,
      asOfTimestamp: query.projections?.asOfTimestamp ?? null,
    },
    pagination: {
      limit,
      nextCursor,
      totalRealizedMovements: canonicalRealized.length,
    },
    movements,
  };

  const deterministicHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex');

  return {
    ...payload,
    deterministicHash,
  };
}

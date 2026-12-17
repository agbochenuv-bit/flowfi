import { PrismaClient, Prisma } from '@prisma/client';

const prisma = new PrismaClient();

export type VarianceCategory =
  | 'NEW_STREAM'
  | 'WITHDRAWAL'
  | 'REFUND'
  | 'FEE_CHANGE'
  | 'INDEXING_CORRECTION'
  | 'LATE_REVERTED_CORRECTION';

export interface VarianceEventReference {
  eventId: string;
  streamId: string;
  eventType: string;
  ledgerSequence: number;
  occurredAt: string;
}

export interface VarianceLineItem {
  category: VarianceCategory;
  asset: string;
  deltaBaseUnits: string;
  eventReferences: VarianceEventReference[];
}

export interface TreasuryVarianceReport {
  fromCheckpointId: string;
  toCheckpointId: string;
  fromLedgerSequence: number;
  toLedgerSequence: number;
  totalDeltaBaseUnits: string;
  lineItems: VarianceLineItem[];
  materialityThresholdBaseUnits: string;
}

export interface TreasuryVarianceOptions {
  materialityThresholdBaseUnits?: bigint;
}

interface LedgerCheckpoint {
  id: string;
  ledgerSequence: number;
  balances: Map<string, bigint>;
}

interface NormalizedLedgerEvent {
  eventId: string;
  streamId: string;
  eventType: string;
  ledgerSequence: number;
  occurredAt: Date;
  asset: string;
  amountBaseUnits: bigint;
  category: VarianceCategory;
}

function toBaseUnits(value: Prisma.Decimal | string | number | bigint): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return BigInt(Math.trunc(value));
  return BigInt(value.toString());
}

function classifyEvent(eventType: string, isLateOrReverted: boolean): VarianceCategory {
  if (isLateOrReverted) return 'LATE_REVERTED_CORRECTION';
  switch (eventType) {
    case 'STREAM_CREATED':
    case 'STREAM_FUNDED':
      return 'NEW_STREAM';
    case 'WITHDRAWAL':
    case 'STREAM_WITHDRAWN':
      return 'WITHDRAWAL';
    case 'REFUND':
    case 'STREAM_REFUNDED':
      return 'REFUND';
    case 'FEE_CHANGED':
    case 'FEE_APPLIED':
      return 'FEE_CHANGE';
    case 'INDEXING_CORRECTION':
    case 'RECONCILIATION_ADJUSTMENT':
      return 'INDEXING_CORRECTION';
    default:
      return 'INDEXING_CORRECTION';
  }
}

async function loadCheckpoint(checkpointId: string): Promise<LedgerCheckpoint> {
  const checkpoint = await prisma.ledgerCheckpoint.findUnique({
    where: { id: checkpointId },
    include: { balances: true },
  });
  if (!checkpoint) {
    throw new Error(`Ledger checkpoint not found: ${checkpointId}`);
  }
  const balances = new Map<string, bigint>();
  for (const balance of checkpoint.balances) {
    balances.set(balance.asset, toBaseUnits(balance.amountBaseUnits));
  }
  return {
    id: checkpoint.id,
    ledgerSequence: checkpoint.ledgerSequence,
    balances,
  };
}

async function loadEventsBetween(
  fromSequence: number,
  toSequence: number,
): Promise<NormalizedLedgerEvent[]> {
  const events = await prisma.streamEvent.findMany({
    where: {
      ledgerSequence: { gt: fromSequence, lte: toSequence },
    },
    orderBy: { ledgerSequence: 'asc' },
  });

  return events.map((event) => {
    const isLateOrReverted =
      event.isReverted === true ||
      event.isLateCorrection === true ||
      event.eventType === 'EVENT_REVERTED' ||
      event.eventType === 'LATE_CORRECTION';
    return {
      eventId: event.id,
      streamId: event.streamId,
      eventType: event.eventType,
      ledgerSequence: event.ledgerSequence,
      occurredAt: event.occurredAt,
      asset: event.asset,
      amountBaseUnits: toBaseUnits(event.amountBaseUnits),
      category: classifyEvent(event.eventType, isLateOrReverted),
    };
  });
}

export async function getTreasuryVarianceReport(
  fromCheckpointId: string,
  toCheckpointId: string,
  options: TreasuryVarianceOptions = {},
): Promise<TreasuryVarianceReport> {
  const [fromCheckpoint, toCheckpoint] = await Promise.all([
    loadCheckpoint(fromCheckpointId),
    loadCheckpoint(toCheckpointId),
  ]);

  if (toCheckpoint.ledgerSequence < fromCheckpoint.ledgerSequence) {
    throw new Error('toCheckpoint must not precede fromCheckpoint');
  }

  const events = await loadEventsBetween(
    fromCheckpoint.ledgerSequence,
    toCheckpoint.ledgerSequence,
  );

  const materialityThreshold = options.materialityThresholdBaseUnits ?? 0n;

  const grouped = new Map<string, VarianceLineItem>();
  const totalByAsset = new Map<string, bigint>();

  for (const event of events) {
    const key = `${event.category}:${event.asset}`;
    let lineItem = grouped.get(key);
    if (!lineItem) {
      lineItem = {
        category: event.category,
        asset: event.asset,
        deltaBaseUnits: '0',
        eventReferences: [],
      };
      grouped.set(key, lineItem);
    }

    const current = BigInt(lineItem.deltaBaseUnits);
    lineItem.deltaBaseUnits = (current + event.amountBaseUnits).toString();

    const assetTotal = totalByAsset.get(event.asset) ?? 0n;
    totalByAsset.set(event.asset, assetTotal + event.amountBaseUnits);

    if (
      event.amountBaseUnits >= materialityThreshold ||
      event.amountBaseUnits <= -materialityThreshold
    ) {
      lineItem.eventReferences.push({
        eventId: event.eventId,
        streamId: event.streamId,
        eventType: event.eventType,
        ledgerSequence: event.ledgerSequence,
        occurredAt: event.occurredAt.toISOString(),
      });
    }
  }

  const lineItems = Array.from(grouped.values()).sort((a, b) => {
    if (a.asset !== b.asset) return a.asset.localeCompare(b.asset);
    return a.category.localeCompare(b.category);
  });

  let totalDelta = 0n;
  for (const value of totalByAsset.values()) {
    totalDelta += value;
  }

  return {
    fromCheckpointId: fromCheckpoint.id,
    toCheckpointId: toCheckpoint.id,
    fromLedgerSequence: fromCheckpoint.ledgerSequence,
    toLedgerSequence: toCheckpoint.ledgerSequence,
    totalDeltaBaseUnits: totalDelta.toString(),
    lineItems,
    materialityThresholdBaseUnits: materialityThreshold.toString(),
  };
}

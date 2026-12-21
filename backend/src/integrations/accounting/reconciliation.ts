export type ReconciliationCategory = 'principal' | 'fees' | 'refunds';

export interface JournalEventInput {
  id: string;
  transactionHash: string;
  eventType: string;
  amountBaseUnits: string | null;
  ledgerSequence: number;
  streamId: string;
  isReverted?: boolean;
}

export interface LedgerCheckpointBoundary {
  ledgerSequence: number;
  ledgerHash: string;
  eventsCount: number;
  isReverted: boolean;
}

export interface ReconciliationScope {
  network: string;
  contractId: string;
  checkpointLedgerSequence: number;
}

export interface CategoryTotals {
  principal: string;
  fees: string;
  refunds: string;
}

export interface ReconciliationVariance {
  type:
    | 'duplicate_source_event'
    | 'missing_event'
    | 'reverted_checkpoint'
    | 'ledger_count_mismatch'
    | 'unexplained';
  category: ReconciliationCategory | 'unexplained';
  amountBaseUnits: string;
  eventId?: string;
  transactionHash?: string;
  eventType?: string;
  detail: string;
}

export interface ReconciliationResult {
  scope: ReconciliationScope;
  sourceCheckpoint: {
    ledgerSequence: number;
    ledgerHash: string;
    eventsCount: number;
  };
  snapshotBoundary: {
    maxLedgerSequence: number;
    eventCount: number;
  };
  postedTotals: CategoryTotals;
  ledgerTotals: CategoryTotals;
  variances: ReconciliationVariance[];
  unexplainedVarianceTotal: string;
  status: 'matched' | 'variance_detected';
  deterministicHash: string;
}

const ZERO = 0n;

function toBigInt(value: string | null | undefined): bigint {
  if (value == null || value === '') return ZERO;
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new Error(`Invalid base-unit amount: ${value}`);
  }
  return BigInt(trimmed);
}

function add(a: bigint, b: bigint): bigint {
  return a + b;
}

export function categorizeEvent(eventType: string): ReconciliationCategory | null {
  switch (eventType) {
    case 'CREATED':
    case 'TOPPED_UP':
      return 'principal';
    case 'FEE_COLLECTED':
      return 'fees';
    case 'CANCELLED':
    case 'REFUND':
    case 'REFUNDED':
      return 'refunds';
    case 'WITHDRAWN':
    case 'COMPLETED':
    case 'PAUSED':
    case 'RESUMED':
    case 'FEE_CONFIG_UPDATED':
    case 'ADMIN_TRANSFERRED':
      return null;
    default:
      return null;
  }
}

function emptyTotals(): Record<ReconciliationCategory, bigint> {
  return { principal: ZERO, fees: ZERO, refunds: ZERO };
}

function serializeTotals(totals: Record<ReconciliationCategory, bigint>): CategoryTotals {
  return {
    principal: totals.principal.toString(),
    fees: totals.fees.toString(),
    refunds: totals.refunds.toString(),
  };
}

function stableHash(input: unknown): string {
  // Deterministic FNV-1a 64-bit hash over stable JSON for persistence/audit.
  const json = JSON.stringify(input);
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < json.length; i++) {
    hash ^= BigInt(json.charCodeAt(i));
    hash = (hash * prime) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}

function sortEvents(events: JournalEventInput[]): JournalEventInput[] {
  return [...events].sort((a, b) => {
    if (a.ledgerSequence !== b.ledgerSequence) return a.ledgerSequence - b.ledgerSequence;
    if (a.transactionHash !== b.transactionHash) return a.transactionHash < b.transactionHash ? -1 : 1;
    if (a.eventType !== b.eventType) return a.eventType < b.eventType ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export function reconcileJournalAgainstCheckpoint(input: {
  scope: ReconciliationScope;
  checkpoint: LedgerCheckpointBoundary;
  events: JournalEventInput[];
}): ReconciliationResult {
  const { scope, checkpoint } = input;
  if (checkpoint.ledgerSequence !== scope.checkpointLedgerSequence) {
    throw new Error('Checkpoint ledger sequence does not match reconciliation scope');
  }

  const variances: ReconciliationVariance[] = [];
  const posted = emptyTotals();
  const ledger = emptyTotals();

  if (checkpoint.isReverted) {
    variances.push({
      type: 'reverted_checkpoint',
      category: 'unexplained',
      amountBaseUnits: '0',
      detail: `Checkpoint ${checkpoint.ledgerSequence} is reverted and cannot be used as a canonical boundary`,
    });
  }

  const inBoundary = input.events.filter((e) => e.ledgerSequence <= checkpoint.ledgerSequence);
  const sorted = sortEvents(inBoundary);
  const seen = new Set<string>();

  for (const event of sorted) {
    const category = categorizeEvent(event.eventType);
    const amount = toBigInt(event.amountBaseUnits);
    const dedupeKey = `${event.transactionHash}:${event.eventType}`;

    if (event.isReverted) {
      // Reverted source events must not affect posted totals; record as explicit variance.
      if (category) {
        variances.push({
          type: 'unexplained',
          category,
          amountBaseUnits: amount.toString(),
          eventId: event.id,
          transactionHash: event.transactionHash,
          eventType: event.eventType,
          detail: 'Reverted source event excluded from canonical totals',
        });
      }
      continue;
    }

    if (seen.has(dedupeKey)) {
      if (category) {
        variances.push({
          type: 'duplicate_source_event',
          category,
          amountBaseUnits: amount.toString(),
          eventId: event.id,
          transactionHash: event.transactionHash,
          eventType: event.eventType,
          detail: 'Duplicate source event detected for the same transaction hash and event type',
        });
      } else {
        variances.push({
          type: 'duplicate_source_event',
          category: 'unexplained',
          amountBaseUnits: '0',
          eventId: event.id,
          transactionHash: event.transactionHash,
          eventType: event.eventType,
          detail: 'Duplicate source event detected for the same transaction hash and event type',
        });
      }
      continue;
    }
    seen.add(dedupeKey);

    if (!category) continue;

    posted[category] = add(posted[category], amount);
    ledger[category] = add(ledger[category], amount);
  }

  const canonicalCount = seen.size;
  if (checkpoint.eventsCount !== canonicalCount) {
    variances.push({
      type: 'ledger_count_mismatch',
      category: 'unexplained',
      amountBaseUnits: '0',
      detail: `Checkpoint eventsCount ${checkpoint.eventsCount} does not match canonical event count ${canonicalCount} at boundary`,
    });
  }

  // Any mismatch between posted and ledger totals is unexplained by definition here.
  const categories: ReconciliationCategory[] = ['principal', 'fees', 'refunds'];
  let unexplainedTotal = ZERO;
  for (const category of categories) {
    const diff = posted[category] - ledger[category];
    if (diff !== ZERO) {
      const varianceAmount = diff < ZERO ? -diff : diff;
      unexplainedTotal = add(unexplainedTotal, varianceAmount);
      variances.push({
        type: 'unexplained',
        category,
        amountBaseUnits: diff.toString(),
        detail: 'Posted and ledger totals differ for category',
      });
    }
  }

  // Include duplicate amounts as unexplained exposure (they would overstate totals if posted).
  for (const v of variances) {
    if (v.type === 'duplicate_source_event' && v.category !== 'unexplained') {
      unexplainedTotal = add(unexplainedTotal, toBigInt(v.amountBaseUnits));
    }
  }

  const deterministicHash = stableHash({
    scope,
    checkpoint: {
      ledgerSequence: checkpoint.ledgerSequence,
      ledgerHash: checkpoint.ledgerHash,
      eventsCount: checkpoint.eventsCount,
    },
    postedTotals: serializeTotals(posted),
    ledgerTotals: serializeTotals(ledger),
    variances: variances.map((v) => ({
      type: v.type,
      category: v.category,
      amountBaseUnits: v.amountBaseUnits,
      eventId: v.eventId ?? null,
      transactionHash: v.transactionHash ?? null,
      eventType: v.eventType ?? null,
      detail: v.detail,
    })),
  });

  return {
    scope,
    sourceCheckpoint: {
      ledgerSequence: checkpoint.ledgerSequence,
      ledgerHash: checkpoint.ledgerHash,
      eventsCount: checkpoint.eventsCount,
    },
    snapshotBoundary: {
      maxLedgerSequence: checkpoint.ledgerSequence,
      eventCount: canonicalCount,
    },
    postedTotals: serializeTotals(posted),
    ledgerTotals: serializeTotals(ledger),
    variances,
    unexplainedVarianceTotal: unexplainedTotal.toString(),
    status: variances.length === 0 ? 'matched' : 'variance_detected',
    deterministicHash,
  };
}

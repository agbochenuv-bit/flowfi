import crypto from 'crypto';

export interface PeriodCloseEvent {
  eventId: string;
  ledgerSequence: number;
  category: 'principal' | 'withdrawal' | 'refund' | 'fee';
  amountBaseUnits: string;
  isReverted?: boolean;
}

export interface PeriodCloseCheckpoint {
  name: string;
  network: string;
  contractId: string;
  ledgerSequence: number;
  ledgerHash: string;
}

export interface PeriodCloseSnapshot {
  snapshotId: string;
  periodId: string;
  version: number;
  status: 'closed' | 'superseded';
  checkpoint: PeriodCloseCheckpoint;
  eventRange: {
    minLedgerSequence: number | null;
    maxLedgerSequence: number | null;
    eventCount: number;
  };
  totalsBaseUnits: {
    principal: string;
    withdrawal: string;
    refund: string;
    fee: string;
  };
  closedBy: string;
  closedAt: string;
  reopenReason: string | null;
  supersedesSnapshotId: string | null;
  deterministicHash: string;
}

/**
 * Manages deterministic, immutable accounting period-close snapshots pinned to
 * named ledger checkpoints. Reopening requires an authorized actor and explicit
 * reason, producing a new version while preserving all prior snapshots intact.
 */
export class AccountingPeriodCloseService {
  private readonly snapshotsByPeriod = new Map<string, PeriodCloseSnapshot[]>();

  closePeriod(input: {
    periodId: string;
    checkpoint: PeriodCloseCheckpoint;
    events: PeriodCloseEvent[];
    closedBy: string;
    closedAt?: string;
    reopenReason?: string;
  }): PeriodCloseSnapshot {
    const existing = this.snapshotsByPeriod.get(input.periodId) ?? [];
    if (existing.length > 0 && (!input.reopenReason || !input.reopenReason.trim())) {
      throw new Error(
        `Period ${input.periodId} is already closed; reopening requires an explicit reopenReason`,
      );
    }
    if (!input.closedBy.trim()) {
      throw new Error('closedBy is required');
    }

    const version = existing.length + 1;
    const previous = existing.length > 0 ? existing[existing.length - 1] : null;

    // Include strictly canonical, non-reverted events at or before the named checkpoint
    const included = input.events
      .filter((ev) => !ev.isReverted && ev.ledgerSequence <= input.checkpoint.ledgerSequence)
      .sort((a, b) => a.ledgerSequence - b.ledgerSequence || a.eventId.localeCompare(b.eventId));

    const totals = { principal: 0n, withdrawal: 0n, refund: 0n, fee: 0n };
    for (const ev of included) {
      if (!/^\d+$/.test(ev.amountBaseUnits)) {
        throw new Error(`Invalid amountBaseUnits on event ${ev.eventId}`);
      }
      totals[ev.category] += BigInt(ev.amountBaseUnits);
    }

    const eventRange = {
      minLedgerSequence: included.length > 0 ? included[0].ledgerSequence : null,
      maxLedgerSequence: included.length > 0 ? included[included.length - 1].ledgerSequence : null,
      eventCount: included.length,
    };

    const totalsBaseUnits = {
      principal: totals.principal.toString(),
      withdrawal: totals.withdrawal.toString(),
      refund: totals.refund.toString(),
      fee: totals.fee.toString(),
    };

    const deterministicPayload = {
      periodId: input.periodId,
      version,
      checkpoint: input.checkpoint,
      eventRange,
      totalsBaseUnits,
    };

    const deterministicHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(deterministicPayload))
      .digest('hex');

    const snapshot: PeriodCloseSnapshot = Object.freeze({
      snapshotId: `pcs_${input.periodId}_v${version}_${deterministicHash.slice(0, 12)}`,
      periodId: input.periodId,
      version,
      status: 'closed',
      checkpoint: { ...input.checkpoint },
      eventRange,
      totalsBaseUnits,
      closedBy: input.closedBy.trim(),
      closedAt: input.closedAt ?? new Date().toISOString(),
      reopenReason: input.reopenReason ? input.reopenReason.trim() : null,
      supersedesSnapshotId: previous ? previous.snapshotId : null,
      deterministicHash,
    });

    const updatedHistory = existing.map((snap) =>
      snap.status === 'closed' ? Object.freeze({ ...snap, status: 'superseded' as const }) : snap,
    );
    updatedHistory.push(snapshot);
    this.snapshotsByPeriod.set(input.periodId, updatedHistory);

    return snapshot;
  }

  getSnapshot(periodId: string, version: number): PeriodCloseSnapshot | undefined {
    const list = this.snapshotsByPeriod.get(periodId) ?? [];
    return list.find((s) => s.version === version);
  }

  listSnapshots(periodId: string): PeriodCloseSnapshot[] {
    return [...(this.snapshotsByPeriod.get(periodId) ?? [])];
  }
}

export const accountingPeriodCloseService = new AccountingPeriodCloseService();

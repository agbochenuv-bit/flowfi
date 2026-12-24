import crypto from 'crypto';

export type LifecycleEventType =
  | 'DEPOSITED'
  | 'WITHDRAWN'
  | 'PAUSED'
  | 'CANCELLED'
  | 'DISPUTE_APPROVED'
  | 'DISPUTE_REJECTED'
  | 'REFUNDED'
  | 'FEE_COLLECTED';

export interface StreamLifecycleEvent {
  eventId: string;
  streamId: string;
  eventType: LifecycleEventType;
  transactionHash: string;
  ledgerSequence: number;
  amountBaseUnits: string;
  /** Optional explicit link from REFUNDED to its triggering CANCELLED or DISPUTE_* eventId. */
  triggeringEventId?: string;
  isReverted?: boolean;
}

export interface LinkedRefundLine {
  refundEventId: string;
  transactionHash: string;
  ledgerSequence: number;
  amountBaseUnits: string;
  linkedLifecycleEventId: string | null;
  linkedLifecycleEventType: 'CANCELLED' | 'DISPUTE_APPROVED' | 'DISPUTE_REJECTED' | null;
}

export interface StreamRefundReconciliationResult {
  streamId: string;
  status: 'balanced' | 'variance_detected';
  componentsBaseUnits: {
    deposited: string;
    withdrawn: string;
    refunded: string;
    fees: string;
    accountedOutflow: string;
    variance: string;
  };
  refundLines: LinkedRefundLine[];
  warnings: string[];
  deterministicHash: string;
}

/**
 * Reconciles deposited, withdrawn, refunded, and fee amounts independently from
 * contract events for stream cancellations and dispute resolutions.
 *
 * Never collapses accrued beneficiary claims and returned sender funds into a
 * single net amount; requires component totals to balance to the original deposit
 * or reports an explicit variance.
 */
export function reconcileStreamRefundsAndCancellations(input: {
  streamId: string;
  events: StreamLifecycleEvent[];
}): StreamRefundReconciliationResult {
  const canonical = input.events
    .filter((ev) => ev.streamId === input.streamId && !ev.isReverted)
    .sort((a, b) => a.ledgerSequence - b.ledgerSequence || a.eventId.localeCompare(b.eventId));

  let deposited = 0n;
  let withdrawn = 0n;
  let refunded = 0n;
  let fees = 0n;

  const warnings: string[] = [];
  const lifecycleTriggers = new Map<string, StreamLifecycleEvent>();
  let latestTrigger: StreamLifecycleEvent | null = null;
  const refundLines: LinkedRefundLine[] = [];

  for (const ev of canonical) {
    if (!/^\d+$/.test(ev.amountBaseUnits)) {
      throw new Error(`Invalid amountBaseUnits on event ${ev.eventId}`);
    }
    const amt = BigInt(ev.amountBaseUnits);

    switch (ev.eventType) {
      case 'DEPOSITED':
        deposited += amt;
        break;
      case 'WITHDRAWN':
        withdrawn += amt;
        break;
      case 'FEE_COLLECTED':
        fees += amt;
        break;
      case 'CANCELLED':
      case 'DISPUTE_APPROVED':
      case 'DISPUTE_REJECTED':
        lifecycleTriggers.set(ev.eventId, ev);
        latestTrigger = ev;
        break;
      case 'REFUNDED': {
        refunded += amt;
        const trigger =
          (ev.triggeringEventId ? lifecycleTriggers.get(ev.triggeringEventId) : null) ??
          latestTrigger;
        if (!trigger) {
          warnings.push(
            `Refund event ${ev.eventId} has no preceding CANCELLED or DISPUTE_* lifecycle event`,
          );
        }
        refundLines.push({
          refundEventId: ev.eventId,
          transactionHash: ev.transactionHash,
          ledgerSequence: ev.ledgerSequence,
          amountBaseUnits: amt.toString(),
          linkedLifecycleEventId: trigger ? trigger.eventId : null,
          linkedLifecycleEventType: trigger
            ? (trigger.eventType as 'CANCELLED' | 'DISPUTE_APPROVED' | 'DISPUTE_REJECTED')
            : null,
        });
        break;
      }
      case 'PAUSED':
        break;
    }
  }

  if (deposited === 0n && canonical.length > 0) {
    warnings.push('Missing DEPOSITED event in stream lifecycle sequence');
  }

  const accountedOutflow = withdrawn + refunded + fees;
  const variance = deposited - accountedOutflow;

  if (variance !== 0n) {
    warnings.push(
      `Component totals do not balance to original deposit: variance=${variance.toString()} base units`,
    );
  }

  const status: StreamRefundReconciliationResult['status'] =
    variance === 0n && warnings.length === 0 ? 'balanced' : 'variance_detected';

  const payload = {
    streamId: input.streamId,
    status,
    componentsBaseUnits: {
      deposited: deposited.toString(),
      withdrawn: withdrawn.toString(),
      refunded: refunded.toString(),
      fees: fees.toString(),
      accountedOutflow: accountedOutflow.toString(),
      variance: variance.toString(),
    },
    refundLines,
    warnings,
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

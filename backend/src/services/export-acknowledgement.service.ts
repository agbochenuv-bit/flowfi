import crypto from 'crypto';

export type ExportBatchState = 'generating' | 'finalized' | 'failed';
export type DeliveryTransportStatus = 'pending' | 'delivered' | 'failed';
export type ConsumerAcknowledgementStatus = 'outstanding' | 'acknowledged' | 'rejected';

export interface ExportBatchRecord {
  batchId: string;
  organizationId: string;
  contentDigest: string;
  state: ExportBatchState;
  finalizedAt: string | null;
  createdAt: string;
}

export interface DeliveryAttemptRecord {
  attemptId: string;
  batchId: string;
  consumerId: string;
  channel: 'webhook' | 'file_download' | 's3_push';
  transportStatus: DeliveryTransportStatus;
  httpStatusCode?: number;
  attemptedAt: string;
}

export interface ConsumerAcknowledgementRecord {
  acknowledgementId: string;
  batchId: string;
  consumerId: string;
  contentDigest: string;
  decision: 'acknowledged' | 'rejected';
  rejectionReason?: string;
  consumerReferenceId?: string;
  receivedAt: string;
  isLateAcknowledgement: boolean;
}

export interface DeliveryReconciliationView {
  batchId: string;
  organizationId: string;
  contentDigest: string;
  batchState: ExportBatchState;
  consumerId: string;
  deliveryAttempts: number;
  lastTransportStatus: DeliveryTransportStatus | 'none';
  lastAttemptedAt: string | null;
  acknowledgementStatus: ConsumerAcknowledgementStatus;
  acknowledgement: ConsumerAcknowledgementRecord | null;
}

export interface SubmitAcknowledgementInput {
  batchId: string;
  consumerId: string;
  contentDigest: string;
  decision: 'acknowledged' | 'rejected';
  rejectionReason?: string;
  consumerReferenceId?: string;
  receivedAt?: string;
}

export interface SubmitAcknowledgementResult {
  idempotentReplay: boolean;
  record: ConsumerAcknowledgementRecord;
}

/**
 * Tracks export batch delivery separately from consumer accounting acknowledgement.
 *
 * Transport-level HTTP 2xx only records a successful delivery attempt; accounting
 * acceptance requires an explicit idempotent consumer acknowledgement matching both
 * a finalized batchId and its cryptographic contentDigest.
 */
export class ExportAcknowledgementService {
  private readonly batches = new Map<string, ExportBatchRecord>();
  private readonly deliveries = new Map<string, DeliveryAttemptRecord[]>();
  private readonly acknowledgements = new Map<string, ConsumerAcknowledgementRecord>();
  private readonly lateAckThresholdMs: number;

  constructor(options?: { lateAckThresholdMs?: number }) {
    this.lateAckThresholdMs = options?.lateAckThresholdMs ?? 24 * 60 * 60 * 1000;
  }

  registerBatch(input: {
    batchId: string;
    organizationId: string;
    contentDigest: string;
    state: ExportBatchState;
    finalizedAt?: string | null;
    createdAt?: string;
  }): ExportBatchRecord {
    const now = input.createdAt ?? new Date().toISOString();
    const record: ExportBatchRecord = {
      batchId: input.batchId,
      organizationId: input.organizationId,
      contentDigest: input.contentDigest,
      state: input.state,
      finalizedAt: input.state === 'finalized' ? (input.finalizedAt ?? now) : null,
      createdAt: now,
    };
    this.batches.set(record.batchId, record);
    return record;
  }

  recordDeliveryAttempt(input: {
    batchId: string;
    consumerId: string;
    channel: 'webhook' | 'file_download' | 's3_push';
    transportStatus: DeliveryTransportStatus;
    httpStatusCode?: number;
    attemptedAt?: string;
  }): DeliveryAttemptRecord {
    const batch = this.batches.get(input.batchId);
    if (!batch) {
      throw new Error(`Export batch not found: ${input.batchId}`);
    }

    const key = this.consumerKey(input.batchId, input.consumerId);
    const attempt: DeliveryAttemptRecord = {
      attemptId: `dlv_${crypto.randomBytes(8).toString('hex')}`,
      batchId: input.batchId,
      consumerId: input.consumerId,
      channel: input.channel,
      transportStatus: input.transportStatus,
      httpStatusCode: input.httpStatusCode,
      attemptedAt: input.attemptedAt ?? new Date().toISOString(),
    };

    const existing = this.deliveries.get(key) ?? [];
    existing.push(attempt);
    this.deliveries.set(key, existing);
    return attempt;
  }

  submitAcknowledgement(input: SubmitAcknowledgementInput): SubmitAcknowledgementResult {
    const batch = this.batches.get(input.batchId);
    if (!batch) {
      throw new Error(`Export batch not found: ${input.batchId}`);
    }
    if (batch.state !== 'finalized') {
      throw new Error(`Export batch ${input.batchId} is not finalized (current state: ${batch.state})`);
    }
    if (batch.contentDigest !== input.contentDigest) {
      throw new Error(
        `Content digest mismatch for batch ${input.batchId}: expected ${batch.contentDigest}, received ${input.contentDigest}`,
      );
    }
    if (input.decision === 'rejected' && (!input.rejectionReason || input.rejectionReason.trim().length === 0)) {
      throw new Error('rejectionReason is required when rejecting an export batch');
    }

    const key = this.consumerKey(input.batchId, input.consumerId);
    const existing = this.acknowledgements.get(key);
    if (existing) {
      if (existing.decision === input.decision && existing.contentDigest === input.contentDigest) {
        return { idempotentReplay: true, record: existing };
      }
      // Allow a previously rejected batch to be acknowledged after consumer retry/reprocessing,
      // but never allow an already-acknowledged batch to be retroactively rejected.
      if (existing.decision === 'acknowledged' && input.decision === 'rejected') {
        throw new Error(`Batch ${input.batchId} was already acknowledged by consumer ${input.consumerId}`);
      }
    }

    const receivedAt = input.receivedAt ?? new Date().toISOString();
    const finalizedMs = batch.finalizedAt ? Date.parse(batch.finalizedAt) : Date.parse(batch.createdAt);
    const receivedMs = Date.parse(receivedAt);
    const isLateAcknowledgement =
      Number.isFinite(finalizedMs) &&
      Number.isFinite(receivedMs) &&
      receivedMs - finalizedMs > this.lateAckThresholdMs;

    const record: ConsumerAcknowledgementRecord = {
      acknowledgementId: `ack_${crypto
        .createHash('sha256')
        .update(`${input.batchId}:${input.consumerId}:${input.contentDigest}:${input.decision}`)
        .digest('hex')
        .slice(0, 20)}`,
      batchId: input.batchId,
      consumerId: input.consumerId,
      contentDigest: input.contentDigest,
      decision: input.decision,
      rejectionReason: input.rejectionReason,
      consumerReferenceId: input.consumerReferenceId,
      receivedAt,
      isLateAcknowledgement,
    };

    this.acknowledgements.set(key, record);
    return { idempotentReplay: false, record };
  }

  getReconciliation(batchId: string, consumerId: string): DeliveryReconciliationView {
    const batch = this.batches.get(batchId);
    if (!batch) {
      throw new Error(`Export batch not found: ${batchId}`);
    }

    const key = this.consumerKey(batchId, consumerId);
    const attempts = this.deliveries.get(key) ?? [];
    const lastAttempt = attempts.length > 0 ? attempts[attempts.length - 1] : null;
    const ack = this.acknowledgements.get(key) ?? null;

    return {
      batchId: batch.batchId,
      organizationId: batch.organizationId,
      contentDigest: batch.contentDigest,
      batchState: batch.state,
      consumerId,
      deliveryAttempts: attempts.length,
      lastTransportStatus: lastAttempt ? lastAttempt.transportStatus : 'none',
      lastAttemptedAt: lastAttempt ? lastAttempt.attemptedAt : null,
      acknowledgementStatus: ack ? ack.decision : 'outstanding',
      acknowledgement: ack,
    };
  }

  listReconciliations(filter?: {
    organizationId?: string;
    acknowledgementStatus?: ConsumerAcknowledgementStatus;
  }): DeliveryReconciliationView[] {
    const consumerPairs = new Set<string>();
    for (const key of this.deliveries.keys()) {
      consumerPairs.add(key);
    }
    for (const key of this.acknowledgements.keys()) {
      consumerPairs.add(key);
    }

    const results: DeliveryReconciliationView[] = [];
    for (const key of consumerPairs) {
      const [batchId, consumerId] = key.split('::');
      const view = this.getReconciliation(batchId, consumerId);
      if (filter?.organizationId && view.organizationId !== filter.organizationId) {
        continue;
      }
      if (filter?.acknowledgementStatus && view.acknowledgementStatus !== filter.acknowledgementStatus) {
        continue;
      }
      results.push(view);
    }

    return results.sort((a, b) => a.batchId.localeCompare(b.batchId) || a.consumerId.localeCompare(b.consumerId));
  }

  private consumerKey(batchId: string, consumerId: string): string {
    return `${batchId}::${consumerId}`;
  }
}

export const exportAcknowledgementService = new ExportAcknowledgementService();

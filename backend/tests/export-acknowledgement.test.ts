import { describe, it, expect } from 'vitest';
import { ExportAcknowledgementService } from '../src/services/export-acknowledgement.service.js';

describe('ExportAcknowledgementService', () => {
  it('tracks transport delivery separately from consumer acknowledgement and supports idempotent replays', () => {
    const svc = new ExportAcknowledgementService({ lateAckThresholdMs: 60_000 });
    svc.registerBatch({
      batchId: 'exp-1',
      organizationId: 'org-1',
      contentDigest: 'sha256:abc123',
      state: 'finalized',
      finalizedAt: '2026-12-01T10:00:00Z',
    });

    svc.recordDeliveryAttempt({
      batchId: 'exp-1',
      consumerId: 'netsuite-prod',
      channel: 'webhook',
      transportStatus: 'delivered',
      httpStatusCode: 200,
      attemptedAt: '2026-12-01T10:00:05Z',
    });

    // HTTP 200 alone leaves acknowledgementStatus outstanding
    const beforeAck = svc.getReconciliation('exp-1', 'netsuite-prod');
    expect(beforeAck.lastTransportStatus).toBe('delivered');
    expect(beforeAck.acknowledgementStatus).toBe('outstanding');

    const first = svc.submitAcknowledgement({
      batchId: 'exp-1',
      consumerId: 'netsuite-prod',
      contentDigest: 'sha256:abc123',
      decision: 'acknowledged',
      consumerReferenceId: 'NS-JRN-99',
      receivedAt: '2026-12-01T10:00:30Z',
    });
    expect(first.idempotentReplay).toBe(false);
    expect(first.record.isLateAcknowledgement).toBe(false);

    const replay = svc.submitAcknowledgement({
      batchId: 'exp-1',
      consumerId: 'netsuite-prod',
      contentDigest: 'sha256:abc123',
      decision: 'acknowledged',
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.record.acknowledgementId).toBe(first.record.acknowledgementId);
  });

  it('rejects mismatched digests and unfinalized batches', () => {
    const svc = new ExportAcknowledgementService();
    svc.registerBatch({
      batchId: 'exp-draft',
      organizationId: 'org-1',
      contentDigest: 'sha256:draft',
      state: 'generating',
    });
    svc.registerBatch({
      batchId: 'exp-final',
      organizationId: 'org-1',
      contentDigest: 'sha256:final',
      state: 'finalized',
    });

    expect(() =>
      svc.submitAcknowledgement({
        batchId: 'exp-draft',
        consumerId: 'erp',
        contentDigest: 'sha256:draft',
        decision: 'acknowledged',
      }),
    ).toThrow(/not finalized/);

    expect(() =>
      svc.submitAcknowledgement({
        batchId: 'exp-final',
        consumerId: 'erp',
        contentDigest: 'sha256:wrong',
        decision: 'acknowledged',
      }),
    ).toThrow(/digest mismatch/i);
  });

  it('handles consumer rejection, retry, and late acknowledgement', () => {
    const svc = new ExportAcknowledgementService({ lateAckThresholdMs: 60_000 });
    svc.registerBatch({
      batchId: 'exp-2',
      organizationId: 'org-1',
      contentDigest: 'sha256:def456',
      state: 'finalized',
      finalizedAt: '2026-12-01T10:00:00Z',
    });

    svc.submitAcknowledgement({
      batchId: 'exp-2',
      consumerId: 'xero-prod',
      contentDigest: 'sha256:def456',
      decision: 'rejected',
      rejectionReason: 'missing_cost_center',
      receivedAt: '2026-12-01T10:00:10Z',
    });

    expect(svc.getReconciliation('exp-2', 'xero-prod').acknowledgementStatus).toBe('rejected');

    // Consumer retries and acknowledges late
    const lateAck = svc.submitAcknowledgement({
      batchId: 'exp-2',
      consumerId: 'xero-prod',
      contentDigest: 'sha256:def456',
      decision: 'acknowledged',
      receivedAt: '2026-12-01T10:05:00Z',
    });

    expect(lateAck.idempotentReplay).toBe(false);
    expect(lateAck.record.isLateAcknowledgement).toBe(true);
    expect(svc.getReconciliation('exp-2', 'xero-prod').acknowledgementStatus).toBe('acknowledged');
  });
});

import { describe, it, expect } from 'vitest';
import { reconcileJournalAgainstCheckpoint } from '../src/integrations/accounting/reconciliation.js';

describe('reconcileJournalAgainstCheckpoint', () => {
  it('reports exact match at fixed checkpoint boundary', () => {
    const result = reconcileJournalAgainstCheckpoint({
      scope: { network: 'testnet', contractId: 'CCTEST', checkpointLedgerSequence: 100 },
      checkpoint: { ledgerSequence: 100, ledgerHash: 'hash-100', eventsCount: 3, isReverted: false },
      events: [
        { id: 'e1', transactionHash: 'tx1', eventType: 'CREATED', amountBaseUnits: '1000', ledgerSequence: 90, streamId: '1' },
        { id: 'e2', transactionHash: 'tx2', eventType: 'FEE_COLLECTED', amountBaseUnits: '25', ledgerSequence: 95, streamId: '1' },
        { id: 'e3', transactionHash: 'tx3', eventType: 'CANCELLED', amountBaseUnits: '100', ledgerSequence: 100, streamId: '1' },
        { id: 'e4', transactionHash: 'tx4', eventType: 'CREATED', amountBaseUnits: '999', ledgerSequence: 101, streamId: '1' },
      ],
    });

    expect(result.status).toBe('matched');
    expect(result.sourceCheckpoint.ledgerHash).toBe('hash-100');
    expect(result.snapshotBoundary).toEqual({ maxLedgerSequence: 100, eventCount: 3 });
    expect(result.postedTotals).toEqual({ principal: '1000', fees: '25', refunds: '100' });
    expect(result.ledgerTotals).toEqual({ principal: '1000', fees: '25', refunds: '100' });
    expect(result.unexplainedVarianceTotal).toBe('0');
    expect(result.variances).toEqual([]);
  });

  it('flags duplicate source events without double-counting totals', () => {
    const result = reconcileJournalAgainstCheckpoint({
      scope: { network: 'testnet', contractId: 'CCTEST', checkpointLedgerSequence: 100 },
      checkpoint: { ledgerSequence: 100, ledgerHash: 'hash-100', eventsCount: 1, isReverted: false },
      events: [
        { id: 'e1', transactionHash: 'tx1', eventType: 'CREATED', amountBaseUnits: '1000', ledgerSequence: 90, streamId: '1' },
        { id: 'e1-dup', transactionHash: 'tx1', eventType: 'CREATED', amountBaseUnits: '1000', ledgerSequence: 90, streamId: '1' },
      ],
    });

    expect(result.status).toBe('variance_detected');
    expect(result.postedTotals.principal).toBe('1000');
    expect(result.variances).toContainEqual(expect.objectContaining({
      type: 'duplicate_source_event',
      category: 'principal',
      amountBaseUnits: '1000',
      transactionHash: 'tx1',
      eventType: 'CREATED',
    }));
    expect(result.unexplainedVarianceTotal).toBe('1000');
  });

  it('reports missing event as checkpoint count mismatch', () => {
    const result = reconcileJournalAgainstCheckpoint({
      scope: { network: 'testnet', contractId: 'CCTEST', checkpointLedgerSequence: 100 },
      checkpoint: { ledgerSequence: 100, ledgerHash: 'hash-100', eventsCount: 2, isReverted: false },
      events: [
        { id: 'e1', transactionHash: 'tx1', eventType: 'CREATED', amountBaseUnits: '1000', ledgerSequence: 90, streamId: '1' },
      ],
    });

    expect(result.status).toBe('variance_detected');
    expect(result.variances).toContainEqual(expect.objectContaining({
      type: 'ledger_count_mismatch',
      category: 'unexplained',
    }));
    expect(result.snapshotBoundary.eventCount).toBe(1);
  });

  it('fails closed for fork-reverted checkpoint and excludes reverted source events', () => {
    const result = reconcileJournalAgainstCheckpoint({
      scope: { network: 'testnet', contractId: 'CCTEST', checkpointLedgerSequence: 100 },
      checkpoint: { ledgerSequence: 100, ledgerHash: 'hash-100', eventsCount: 1, isReverted: true },
      events: [
        { id: 'e1', transactionHash: 'tx1', eventType: 'CREATED', amountBaseUnits: '1000', ledgerSequence: 90, streamId: '1', isReverted: true },
        { id: 'e2', transactionHash: 'tx2', eventType: 'FEE_COLLECTED', amountBaseUnits: '10', ledgerSequence: 91, streamId: '1' },
      ],
    });

    expect(result.status).toBe('variance_detected');
    expect(result.postedTotals).toEqual({ principal: '0', fees: '10', refunds: '0' });
    expect(result.variances).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'reverted_checkpoint' }),
      expect.objectContaining({
        type: 'unexplained',
        category: 'principal',
        transactionHash: 'tx1',
        detail: 'Reverted source event excluded from canonical totals',
      }),
    ]));
  });

  it('produces deterministic output for same input', () => {
    const input = {
      scope: { network: 'testnet', contractId: 'CCTEST', checkpointLedgerSequence: 100 },
      checkpoint: { ledgerSequence: 100, ledgerHash: 'hash-100', eventsCount: 2, isReverted: false },
      events: [
        { id: 'e2', transactionHash: 'tx2', eventType: 'FEE_COLLECTED', amountBaseUnits: '25', ledgerSequence: 95, streamId: '1' },
        { id: 'e1', transactionHash: 'tx1', eventType: 'CREATED', amountBaseUnits: '1000', ledgerSequence: 90, streamId: '1' },
      ],
    } as const;

    const a = reconcileJournalAgainstCheckpoint(input);
    const b = reconcileJournalAgainstCheckpoint(input);
    expect(a).toEqual(b);
    expect(a.deterministicHash).toBe(b.deterministicHash);
  });
});

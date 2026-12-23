import { describe, it, expect } from 'vitest';
import { reconcileStreamRefundsAndCancellations } from '../src/integrations/accounting/refund-reconciliation.js';

describe('reconcileStreamRefundsAndCancellations', () => {
  it('reconciles paused cancellation with prior withdrawals, fees, and linked refund cleanly', () => {
    const result = reconcileStreamRefundsAndCancellations({
      streamId: 'stream-99',
      events: [
        { eventId: 'e1', streamId: 'stream-99', eventType: 'DEPOSITED', transactionHash: 'tx1', ledgerSequence: 10, amountBaseUnits: '10000' },
        { eventId: 'e2', streamId: 'stream-99', eventType: 'WITHDRAWN', transactionHash: 'tx2', ledgerSequence: 20, amountBaseUnits: '3000' },
        { eventId: 'e3', streamId: 'stream-99', eventType: 'PAUSED', transactionHash: 'tx3', ledgerSequence: 25, amountBaseUnits: '0' },
        { eventId: 'e4', streamId: 'stream-99', eventType: 'CANCELLED', transactionHash: 'tx4', ledgerSequence: 30, amountBaseUnits: '0' },
        { eventId: 'e5', streamId: 'stream-99', eventType: 'FEE_COLLECTED', transactionHash: 'tx4', ledgerSequence: 30, amountBaseUnits: '200' },
        { eventId: 'e6', streamId: 'stream-99', eventType: 'REFUNDED', transactionHash: 'tx4', ledgerSequence: 30, amountBaseUnits: '6800', triggeringEventId: 'e4' },
      ],
    });

    expect(result.status).toBe('balanced');
    expect(result.componentsBaseUnits).toEqual({
      deposited: '10000',
      withdrawn: '3000',
      refunded: '6800',
      fees: '200',
      accountedOutflow: '10000',
      variance: '0',
    });
    expect(result.refundLines[0].linkedLifecycleEventId).toBe('e4');
    expect(result.refundLines[0].linkedLifecycleEventType).toBe('CANCELLED');
  });

  it('reports explicit variance when deposit does not balance or lifecycle sequence is missing', () => {
    const result = reconcileStreamRefundsAndCancellations({
      streamId: 'stream-100',
      events: [
        { eventId: 'e1', streamId: 'stream-100', eventType: 'DEPOSITED', transactionHash: 'tx1', ledgerSequence: 10, amountBaseUnits: '10000' },
        { eventId: 'e2', streamId: 'stream-100', eventType: 'DISPUTE_APPROVED', transactionHash: 'tx2', ledgerSequence: 20, amountBaseUnits: '0' },
        { eventId: 'e3', streamId: 'stream-100', eventType: 'REFUNDED', transactionHash: 'tx2', ledgerSequence: 20, amountBaseUnits: '7000' },
      ],
    });

    expect(result.status).toBe('variance_detected');
    expect(result.componentsBaseUnits.variance).toBe('3000');
    expect(result.refundLines[0].linkedLifecycleEventType).toBe('DISPUTE_APPROVED');
  });
});

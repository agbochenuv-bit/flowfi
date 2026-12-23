import { describe, it, expect } from 'vitest';
import { buildRealizedCashFlowStatement } from '../src/services/realized-cashflow.service.js';

describe('buildRealizedCashFlowStatement', () => {
  const events = [
    {
      eventId: 'ev-1',
      streamId: '42',
      network: 'testnet',
      transactionHash: 'tx-1',
      ledgerSequence: 100,
      occurredAt: '2026-12-01T00:00:00Z',
      eventType: 'DEPOSIT' as const,
      assetCode: 'USDC',
      assetDecimals: 7,
      amountBaseUnits: '100000000',
    },
    {
      eventId: 'ev-2',
      streamId: '42',
      network: 'testnet',
      transactionHash: 'tx-2',
      ledgerSequence: 110,
      occurredAt: '2026-12-02T12:00:00Z',
      eventType: 'WITHDRAWAL' as const,
      assetCode: 'USDC',
      assetDecimals: 7,
      amountBaseUnits: '25000000',
    },
    {
      eventId: 'ev-3',
      streamId: '42',
      network: 'testnet',
      transactionHash: 'tx-3',
      ledgerSequence: 115,
      occurredAt: '2026-12-02T12:00:00Z',
      eventType: 'FEE' as const,
      assetCode: 'USDC',
      assetDecimals: 7,
      amountBaseUnits: '500000',
    },
    {
      eventId: 'ev-accrual',
      streamId: '42',
      network: 'testnet',
      transactionHash: 'tx-acc',
      ledgerSequence: 116,
      occurredAt: '2026-12-02T13:00:00Z',
      eventType: 'ACCRUAL_SNAPSHOT' as const,
      assetCode: 'USDC',
      assetDecimals: 7,
      amountBaseUnits: '99999999',
    },
    {
      eventId: 'ev-reverted',
      streamId: '42',
      network: 'testnet',
      transactionHash: 'tx-rev',
      ledgerSequence: 117,
      occurredAt: '2026-12-02T14:00:00Z',
      eventType: 'REFUND' as const,
      assetCode: 'USDC',
      assetDecimals: 7,
      amountBaseUnits: '10000000',
      isReverted: true,
    },
  ];

  it('computes realized totals strictly from canonical events and separates projections', () => {
    const statement = buildRealizedCashFlowStatement({
      streamId: '42',
      network: 'testnet',
      events,
      projections: {
        accruedClaimableBaseUnits: '15000000',
        projectedRemainingBaseUnits: '59500000',
        asOfTimestamp: '2026-12-02T15:00:00Z',
      },
      checkpointLedgerSequence: 120,
      checkpointCapturedAt: '2026-12-02T15:00:00Z',
    });

    expect(statement.realizedTotals).toEqual({
      depositsBaseUnits: '100000000',
      withdrawalsBaseUnits: '25000000',
      refundsBaseUnits: '0',
      feesBaseUnits: '500000',
      netRealizedFlowBaseUnits: '74500000',
    });
    expect(statement.projections.excludedFromRealizedTotals).toBe(true);
    expect(statement.projections.accruedClaimableBaseUnits).toBe('15000000');
    expect(statement.movements).toHaveLength(3);
  });

  it('supports stable cursor pagination and UTC timezone boundaries', () => {
    const page1 = buildRealizedCashFlowStatement({
      streamId: '42',
      network: 'testnet',
      from: '2026-12-01T00:00:00+00:00',
      to: '2026-12-02T12:00:00+00:00',
      limit: 2,
      events,
      checkpointLedgerSequence: 120,
      checkpointCapturedAt: '2026-12-02T15:00:00Z',
    });

    expect(page1.movements.map((m) => m.eventId)).toEqual(['ev-1', 'ev-2']);
    expect(page1.pagination.nextCursor).not.toBeNull();

    const page2 = buildRealizedCashFlowStatement({
      streamId: '42',
      network: 'testnet',
      from: '2026-12-01T00:00:00+00:00',
      to: '2026-12-02T12:00:00+00:00',
      limit: 2,
      cursor: page1.pagination.nextCursor!,
      events,
      checkpointLedgerSequence: 120,
      checkpointCapturedAt: '2026-12-02T15:00:00Z',
    });

    expect(page2.movements.map((m) => m.eventId)).toEqual(['ev-3']);
    expect(page2.pagination.nextCursor).toBeNull();
  });
});

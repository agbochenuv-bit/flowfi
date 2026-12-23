import { describe, it, expect } from 'vitest';
import { AccountingPeriodCloseService } from '../src/integrations/accounting/period-close.js';

describe('AccountingPeriodCloseService', () => {
  it('closes deterministically against a named checkpoint, blocks unauthorized reopen, and preserves immutable history', () => {
    const svc = new AccountingPeriodCloseService();
    const eventsV1 = [
      { eventId: 'e1', ledgerSequence: 100, category: 'principal' as const, amountBaseUnits: '5000' },
      { eventId: 'e2', ledgerSequence: 105, category: 'fee' as const, amountBaseUnits: '50' },
      // Event after checkpoint 110 must be excluded
      { eventId: 'e3', ledgerSequence: 115, category: 'principal' as const, amountBaseUnits: '9000' },
    ];

    const v1 = svc.closePeriod({
      periodId: '2026-12',
      checkpoint: { name: 'dec-close-v1', network: 'mainnet', contractId: 'C1', ledgerSequence: 110, ledgerHash: 'h110' },
      events: eventsV1,
      closedBy: 'controller-1',
    });

    expect(v1.version).toBe(1);
    expect(v1.totalsBaseUnits.principal).toBe('5000');
    expect(v1.eventRange).toEqual({ minLedgerSequence: 100, maxLedgerSequence: 105, eventCount: 2 });

    // Reopening without a reason must fail
    expect(() =>
      svc.closePeriod({
        periodId: '2026-12',
        checkpoint: { name: 'dec-close-v2', network: 'mainnet', contractId: 'C1', ledgerSequence: 120, ledgerHash: 'h120' },
        events: eventsV1,
        closedBy: 'controller-1',
      }),
    ).toThrow(/reopenReason/);

    // Authorized reopen with late-indexed event creates v2 while v1 remains immutable
    const v2 = svc.closePeriod({
      periodId: '2026-12',
      checkpoint: { name: 'dec-close-v2', network: 'mainnet', contractId: 'C1', ledgerSequence: 120, ledgerHash: 'h120' },
      events: eventsV1,
      closedBy: 'controller-2',
      reopenReason: 'Include late-indexed event e3 at ledger 115',
    });

    expect(v2.version).toBe(2);
    expect(v2.supersedesSnapshotId).toBe(v1.snapshotId);
    expect(v2.totalsBaseUnits.principal).toBe('14000');

    const storedV1 = svc.getSnapshot('2026-12', 1)!;
    expect(storedV1.status).toBe('superseded');
    expect(storedV1.totalsBaseUnits.principal).toBe('5000');
    expect(storedV1.deterministicHash).toBe(v1.deterministicHash);
  });
});

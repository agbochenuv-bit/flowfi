import { describe, it, expect } from 'vitest';
import { AccountingSuspenseWorkflow } from '../src/integrations/accounting/suspense-workflow.js';

describe('AccountingSuspenseWorkflow', () => {
  it('routes unknown and malformed events to suspense, excludes them from settled totals, and supports auditable reclassification', () => {
    const wf = new AccountingSuspenseWorkflow();

    wf.ingestEvent({
      eventId: 'ev-1',
      network: 'testnet',
      contractId: 'C1',
      transactionHash: 'tx-1',
      ledgerSequence: 10,
      rawEventType: 'CREATED',
      schemaVersion: '1.0',
      amountBaseUnits: '1000',
      rawPayload: { streamId: '1' },
    });

    const unknown = wf.ingestEvent({
      eventId: 'ev-2',
      network: 'testnet',
      contractId: 'C1',
      transactionHash: 'tx-2',
      ledgerSequence: 11,
      rawEventType: 'FUTURE_BONUS_V2',
      schemaVersion: '2.0',
      amountBaseUnits: '500',
      rawPayload: { bonus: true },
    });

    const malformed = wf.ingestEvent({
      eventId: 'ev-3',
      network: 'testnet',
      contractId: 'C1',
      transactionHash: 'tx-3',
      ledgerSequence: 12,
      rawEventType: 'FEE_COLLECTED',
      schemaVersion: '1.0',
      amountBaseUnits: 'not-a-number',
      rawPayload: { bad: true },
    });

    expect(unknown.routedTo).toBe('suspense');
    expect(malformed.routedTo).toBe('suspense');
    expect(wf.listSuspenseEntries('unclassified')).toHaveLength(2);
    expect(wf.getSettledTotals()).toEqual({
      principal: '1000',
      withdrawal: '0',
      refund: '0',
      fee: '0',
    });

    const posting = wf.reclassifySuspenseEntry({
      suspenseId: unknown.suspenseEntry!.suspenseId,
      targetCategory: 'fee',
      amountBaseUnits: '500',
      reviewerId: 'finance-admin-1',
      mappingDecisionNote: 'Approved protocol bonus fee reclassification',
    });

    expect(posting.sourceEventId).toBe('ev-2');
    expect(wf.getSettledTotals().fee).toBe('500');
    expect(wf.listSuspenseEntries('unclassified')).toHaveLength(1);
    expect(wf.listSuspenseEntries('reclassified')).toHaveLength(1);
  });
});

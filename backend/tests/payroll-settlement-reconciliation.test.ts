import { describe, it, expect } from 'vitest';
import { buildPayrollSettlementReport } from '../src/services/payroll-settlement-reconciliation.js';

describe('buildPayrollSettlementReport', () => {
  const checkpoint = {
    network: 'testnet',
    contractId: 'CPAYROLL1',
    ledgerSequence: 500,
    ledgerHash: 'hash-500',
    capturedAt: '2026-12-01T00:00:00Z',
  };

  it('reconciles mixed confirmed, failed, missing, and duplicate items without inferring completion from submission', () => {
    const report = buildPayrollSettlementReport({
      organizationId: 'org-1',
      batchId: 'batch-2026-12',
      checkpoint,
      plannedItems: [
        { obligationId: 'ob-1', recipientAddress: 'GAAA', assetCode: 'USDC', plannedAmountBaseUnits: '10000000' },
        { obligationId: 'ob-2', recipientAddress: 'GBBB', assetCode: 'USDC', plannedAmountBaseUnits: '20000000' },
        {
          obligationId: 'ob-3',
          recipientAddress: 'GCCC',
          assetCode: 'USDC',
          plannedAmountBaseUnits: '30000000',
          submittedTxHash: 'tx-submitted-only',
        },
        { obligationId: 'ob-4', recipientAddress: 'GDDD', assetCode: 'USDC', plannedAmountBaseUnits: '40000000' },
      ],
      observedTransactions: [
        {
          streamId: 's-1',
          obligationId: 'ob-1',
          recipientAddress: 'GAAA',
          assetCode: 'USDC',
          amountBaseUnits: '10000000',
          transactionHash: 'tx-1',
          ledgerSequence: 490,
          status: 'confirmed',
        },
        {
          streamId: 's-2',
          obligationId: 'ob-2',
          recipientAddress: 'GBBB',
          assetCode: 'USDC',
          amountBaseUnits: '20000000',
          transactionHash: 'tx-2',
          ledgerSequence: 495,
          status: 'failed',
          failureReason: 'insufficient_balance',
        },
        // ob-3 has no on-chain event at checkpoint 500 (late indexing at 505)
        {
          streamId: 's-3',
          obligationId: 'ob-3',
          recipientAddress: 'GCCC',
          assetCode: 'USDC',
          amountBaseUnits: '30000000',
          transactionHash: 'tx-submitted-only',
          ledgerSequence: 505,
          status: 'confirmed',
        },
        // ob-4 has duplicate confirmed settlements
        {
          streamId: 's-4a',
          obligationId: 'ob-4',
          recipientAddress: 'GDDD',
          assetCode: 'USDC',
          amountBaseUnits: '40000000',
          transactionHash: 'tx-4a',
          ledgerSequence: 498,
          status: 'confirmed',
        },
        {
          streamId: 's-4b',
          obligationId: 'ob-4',
          recipientAddress: 'GDDD',
          assetCode: 'USDC',
          amountBaseUnits: '40000000',
          transactionHash: 'tx-4b',
          ledgerSequence: 499,
          status: 'confirmed',
        },
      ],
    });

    expect(report.status).toBe('discrepancy_detected');
    expect(report.counts).toEqual({
      confirmed: 1,
      failed: 1,
      missing: 1,
      duplicate: 1,
      pending: 0,
    });
    expect(report.totals.plannedBaseUnits).toBe('100000000');
    expect(report.totals.confirmedBaseUnits).toBe('50000000');
    expect(report.totals.missingBaseUnits).toBe('30000000');
    expect(report.totals.failedBaseUnits).toBe('20000000');
    expect(report.totals.duplicateExcessBaseUnits).toBe('40000000');
  });

  it('includes late-indexed transactions when the checkpoint advances', () => {
    const laterReport = buildPayrollSettlementReport({
      organizationId: 'org-1',
      batchId: 'batch-2026-12',
      checkpoint: { ...checkpoint, ledgerSequence: 510, ledgerHash: 'hash-510' },
      plannedItems: [
        { obligationId: 'ob-3', recipientAddress: 'GCCC', assetCode: 'USDC', plannedAmountBaseUnits: '30000000' },
      ],
      observedTransactions: [
        {
          streamId: 's-3',
          obligationId: 'ob-3',
          recipientAddress: 'GCCC',
          assetCode: 'USDC',
          amountBaseUnits: '30000000',
          transactionHash: 'tx-3',
          ledgerSequence: 505,
          status: 'confirmed',
        },
      ],
    });

    expect(laterReport.status).toBe('fully_settled');
    expect(laterReport.counts.confirmed).toBe(1);
    expect(laterReport.totals.unexplainedVarianceBaseUnits).toBe('0');
  });
});

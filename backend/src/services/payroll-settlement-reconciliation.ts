import crypto from 'crypto';

export type SettlementItemStatus =
  | 'confirmed'
  | 'missing'
  | 'duplicate'
  | 'failed'
  | 'pending';

export interface PayrollPlannedItem {
  /** Stable identifier for the planned payout obligation (e.g. payroll line ID). */
  obligationId: string;
  recipientAddress: string;
  assetCode: string;
  /** Exact base-unit integer string. */
  plannedAmountBaseUnits: string;
  /** Optional client submission reference; never treated as on-chain confirmation. */
  submittedTxHash?: string;
}

export interface ObservedStreamTransaction {
  streamId: string;
  obligationId?: string;
  recipientAddress: string;
  assetCode: string;
  /** Exact base-unit integer string observed on-chain. */
  amountBaseUnits: string;
  transactionHash: string;
  ledgerSequence: number;
  status: 'confirmed' | 'failed' | 'pending';
  isReverted?: boolean;
  failureReason?: string;
}

export interface PayrollCheckpoint {
  network: string;
  contractId: string;
  ledgerSequence: number;
  ledgerHash: string;
  capturedAt: string;
}

export interface PayrollReconciliationInput {
  organizationId: string;
  batchId: string;
  checkpoint: PayrollCheckpoint;
  plannedItems: PayrollPlannedItem[];
  observedTransactions: ObservedStreamTransaction[];
}

export interface ReconciledPayrollLine {
  lineId: string;
  obligationId: string;
  recipientAddress: string;
  assetCode: string;
  plannedAmountBaseUnits: string;
  confirmedAmountBaseUnits: string;
  varianceBaseUnits: string;
  status: SettlementItemStatus;
  streamId: string | null;
  transactionHash: string | null;
  ledgerSequence: number | null;
  duplicateTransactionHashes: string[];
  detail: string;
}

export interface PayrollSettlementTotals {
  plannedBaseUnits: string;
  confirmedBaseUnits: string;
  missingBaseUnits: string;
  failedBaseUnits: string;
  pendingBaseUnits: string;
  duplicateExcessBaseUnits: string;
  unexplainedVarianceBaseUnits: string;
}

export interface PayrollSettlementReport {
  reportId: string;
  organizationId: string;
  batchId: string;
  checkpoint: PayrollCheckpoint;
  status: 'fully_settled' | 'partially_settled' | 'unsettled' | 'discrepancy_detected';
  counts: Record<SettlementItemStatus, number>;
  totals: PayrollSettlementTotals;
  lines: ReconciledPayrollLine[];
  unmatchedObservedTransactions: ObservedStreamTransaction[];
  deterministicHash: string;
}

function parseBaseUnits(value: string, fieldName: string): bigint {
  if (!/^-?\d+$/.test(value)) {
    throw new Error(`${fieldName} must be an integer base-unit string`);
  }
  return BigInt(value);
}

/**
 * Reconciles planned organization payroll obligations against observed on-chain
 * stream creation transactions pinned to a ledger-consistent checkpoint.
 *
 * Client submission alone is never treated as settlement; only confirmed,
 * non-reverted transactions at or before the checkpoint ledger sequence count
 * toward confirmed totals.
 */
export function buildPayrollSettlementReport(
  input: PayrollReconciliationInput,
): PayrollSettlementReport {
  const { organizationId, batchId, checkpoint, plannedItems, observedTransactions } = input;

  // Filter out transactions beyond the checkpoint boundary or reverted by a fork
  const inWindowTx = observedTransactions.filter(
    (tx) => tx.ledgerSequence <= checkpoint.ledgerSequence && !tx.isReverted,
  );

  // Index observed transactions by obligationId if present, else by recipient+asset
  const txByObligation = new Map<string, ObservedStreamTransaction[]>();
  const txByRecipientAsset = new Map<string, ObservedStreamTransaction[]>();
  const consumedTxHashes = new Set<string>();

  for (const tx of inWindowTx) {
    if (tx.obligationId) {
      const list = txByObligation.get(tx.obligationId) ?? [];
      list.push(tx);
      txByObligation.set(tx.obligationId, list);
    }
    const key = `${tx.recipientAddress}::${tx.assetCode}`;
    const list = txByRecipientAsset.get(key) ?? [];
    list.push(tx);
    txByRecipientAsset.set(key, list);
  }

  const counts: Record<SettlementItemStatus, number> = {
    confirmed: 0,
    missing: 0,
    duplicate: 0,
    failed: 0,
    pending: 0,
  };

  let plannedTotal = 0n;
  let confirmedTotal = 0n;
  let missingTotal = 0n;
  let failedTotal = 0n;
  let pendingTotal = 0n;
  let duplicateExcessTotal = 0n;

  const lines: ReconciledPayrollLine[] = [];

  for (const item of plannedItems) {
    const plannedAmount = parseBaseUnits(item.plannedAmountBaseUnits, 'plannedAmountBaseUnits');
    plannedTotal += plannedAmount;

    const candidates =
      txByObligation.get(item.obligationId) ??
      (txByRecipientAsset.get(`${item.recipientAddress}::${item.assetCode}`) ?? []).filter(
        (tx) => !consumedTxHashes.has(tx.transactionHash),
      );

    // Deduplicate candidates by transactionHash
    const uniqueByHash = new Map<string, ObservedStreamTransaction>();
    for (const c of candidates) {
      uniqueByHash.set(c.transactionHash, c);
    }
    const matched = Array.from(uniqueByHash.values()).sort(
      (a, b) => a.ledgerSequence - b.ledgerSequence || a.transactionHash.localeCompare(b.transactionHash),
    );

    for (const m of matched) {
      consumedTxHashes.add(m.transactionHash);
    }

    const confirmedMatches = matched.filter((m) => m.status === 'confirmed');
    const failedMatches = matched.filter((m) => m.status === 'failed');
    const pendingMatches = matched.filter((m) => m.status === 'pending');

    const lineId = crypto
      .createHash('sha256')
      .update(`${organizationId}:${batchId}:${item.obligationId}:${checkpoint.ledgerSequence}`)
      .digest('hex')
      .slice(0, 24);

    if (confirmedMatches.length > 1) {
      const primary = confirmedMatches[0];
      const totalConfirmedForLine = confirmedMatches.reduce(
        (acc, tx) => acc + parseBaseUnits(tx.amountBaseUnits, 'amountBaseUnits'),
        0n,
      );
      const excess = totalConfirmedForLine - plannedAmount;
      confirmedTotal += parseBaseUnits(primary.amountBaseUnits, 'amountBaseUnits');
      if (excess > 0n) {
        duplicateExcessTotal += excess;
      }
      counts.duplicate += 1;

      lines.push({
        lineId,
        obligationId: item.obligationId,
        recipientAddress: item.recipientAddress,
        assetCode: item.assetCode,
        plannedAmountBaseUnits: plannedAmount.toString(),
        confirmedAmountBaseUnits: totalConfirmedForLine.toString(),
        varianceBaseUnits: (totalConfirmedForLine - plannedAmount).toString(),
        status: 'duplicate',
        streamId: primary.streamId,
        transactionHash: primary.transactionHash,
        ledgerSequence: primary.ledgerSequence,
        duplicateTransactionHashes: confirmedMatches.slice(1).map((m) => m.transactionHash),
        detail: `Observed ${confirmedMatches.length} confirmed on-chain settlements for a single obligation`,
      });
    } else if (confirmedMatches.length === 1) {
      const tx = confirmedMatches[0];
      const observedAmount = parseBaseUnits(tx.amountBaseUnits, 'amountBaseUnits');
      confirmedTotal += observedAmount;
      counts.confirmed += 1;

      lines.push({
        lineId,
        obligationId: item.obligationId,
        recipientAddress: item.recipientAddress,
        assetCode: item.assetCode,
        plannedAmountBaseUnits: plannedAmount.toString(),
        confirmedAmountBaseUnits: observedAmount.toString(),
        varianceBaseUnits: (observedAmount - plannedAmount).toString(),
        status: 'confirmed',
        streamId: tx.streamId,
        transactionHash: tx.transactionHash,
        ledgerSequence: tx.ledgerSequence,
        duplicateTransactionHashes: [],
        detail:
          observedAmount === plannedAmount
            ? 'Confirmed on-chain at or before checkpoint'
            : 'Confirmed on-chain with amount variance against planned obligation',
      });
    } else if (failedMatches.length > 0) {
      const tx = failedMatches[failedMatches.length - 1];
      failedTotal += plannedAmount;
      counts.failed += 1;

      lines.push({
        lineId,
        obligationId: item.obligationId,
        recipientAddress: item.recipientAddress,
        assetCode: item.assetCode,
        plannedAmountBaseUnits: plannedAmount.toString(),
        confirmedAmountBaseUnits: '0',
        varianceBaseUnits: (-plannedAmount).toString(),
        status: 'failed',
        streamId: tx.streamId || null,
        transactionHash: tx.transactionHash,
        ledgerSequence: tx.ledgerSequence,
        duplicateTransactionHashes: [],
        detail: tx.failureReason ?? 'Transaction failed on-chain',
      });
    } else if (pendingMatches.length > 0) {
      const tx = pendingMatches[pendingMatches.length - 1];
      pendingTotal += plannedAmount;
      counts.pending += 1;

      lines.push({
        lineId,
        obligationId: item.obligationId,
        recipientAddress: item.recipientAddress,
        assetCode: item.assetCode,
        plannedAmountBaseUnits: plannedAmount.toString(),
        confirmedAmountBaseUnits: '0',
        varianceBaseUnits: (-plannedAmount).toString(),
        status: 'pending',
        streamId: tx.streamId || null,
        transactionHash: tx.transactionHash,
        ledgerSequence: tx.ledgerSequence,
        duplicateTransactionHashes: [],
        detail: 'Observed pending transaction; not yet confirmed on-chain',
      });
    } else {
      missingTotal += plannedAmount;
      counts.missing += 1;

      lines.push({
        lineId,
        obligationId: item.obligationId,
        recipientAddress: item.recipientAddress,
        assetCode: item.assetCode,
        plannedAmountBaseUnits: plannedAmount.toString(),
        confirmedAmountBaseUnits: '0',
        varianceBaseUnits: (-plannedAmount).toString(),
        status: 'missing',
        streamId: null,
        transactionHash: null,
        ledgerSequence: null,
        duplicateTransactionHashes: [],
        detail: item.submittedTxHash
          ? `Client submitted ${item.submittedTxHash}, but no confirmed ledger event observed at checkpoint ${checkpoint.ledgerSequence}`
          : `No stream or transaction observed at checkpoint ${checkpoint.ledgerSequence}`,
      });
    }
  }

  const unmatchedObservedTransactions = inWindowTx.filter(
    (tx) => !consumedTxHashes.has(tx.transactionHash),
  );

  const unexplainedVariance = plannedTotal - confirmedTotal;

  let status: PayrollSettlementReport['status'];
  if (counts.duplicate > 0 || unmatchedObservedTransactions.length > 0) {
    status = 'discrepancy_detected';
  } else if (
    plannedItems.length > 0 &&
    counts.confirmed === plannedItems.length &&
    unexplainedVariance === 0n
  ) {
    status = 'fully_settled';
  } else if (counts.confirmed > 0) {
    status = 'partially_settled';
  } else {
    status = 'unsettled';
  }

  const reportPayload = {
    organizationId,
    batchId,
    checkpoint,
    status,
    counts,
    totals: {
      plannedBaseUnits: plannedTotal.toString(),
      confirmedBaseUnits: confirmedTotal.toString(),
      missingBaseUnits: missingTotal.toString(),
      failedBaseUnits: failedTotal.toString(),
      pendingBaseUnits: pendingTotal.toString(),
      duplicateExcessBaseUnits: duplicateExcessTotal.toString(),
      unexplainedVarianceBaseUnits: unexplainedVariance.toString(),
    },
    lines,
    unmatchedObservedTransactions,
  };

  const deterministicHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(reportPayload))
    .digest('hex');

  const reportId = `psr_${deterministicHash.slice(0, 20)}`;

  return {
    reportId,
    ...reportPayload,
    deterministicHash,
  };
}

import { Router, type Request, type Response } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { adminRateLimiter } from '../../middleware/admin-rate-limiter.middleware.js';
import { journalReconciliationService } from '../../integrations/accounting/reconciliation.service.js';
import { accountingSuspenseWorkflow } from '../../integrations/accounting/suspense-workflow.js';
import { accountingPeriodCloseService } from '../../integrations/accounting/period-close.js';
import { reconcileStreamRefundsAndCancellations } from '../../integrations/accounting/refund-reconciliation.js';

const router = Router();

router.use(requireAuth);
router.use(adminRateLimiter);

router.post('/reconciliations/journal', async (req: Request, res: Response) => {
  const { network, contractId, checkpointLedgerSequence, streamId } = req.body ?? {};

  if (typeof network !== 'string' || network.trim().length === 0) {
    res.status(400).json({ error: 'network is required' });
    return;
  }
  if (typeof contractId !== 'string' || contractId.trim().length === 0) {
    res.status(400).json({ error: 'contractId is required' });
    return;
  }
  const seq = Number(checkpointLedgerSequence);
  if (!Number.isInteger(seq) || seq < 0) {
    res.status(400).json({ error: 'checkpointLedgerSequence must be a non-negative integer' });
    return;
  }
  if (streamId !== undefined && (typeof streamId !== 'string' || !/^\d+$/.test(streamId))) {
    res.status(400).json({ error: 'streamId must be an integer string when provided' });
    return;
  }

  try {
    const result = await journalReconciliationService.reconcile({
      network: network.trim(),
      contractId: contractId.trim(),
      checkpointLedgerSequence: seq,
      ...(streamId ? { streamId } : {}),
    });
    res.status(201).json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to reconcile journal';
    if (message.includes('not found')) {
      res.status(404).json({ error: message });
      return;
    }
    if (message.includes('does not match')) {
      res.status(409).json({ error: message });
      return;
    }
    res.status(500).json({ error: 'Failed to reconcile journal' });
  }
});

router.get('/suspense', (req: Request, res: Response) => {
  const status = req.query.status === 'unclassified' || req.query.status === 'reclassified'
    ? req.query.status
    : undefined;
  res.status(200).json({
    items: accountingSuspenseWorkflow.listSuspenseEntries(status),
    settledTotals: accountingSuspenseWorkflow.getSettledTotals(),
  });
});

router.post('/suspense/:suspenseId/reclassify', (req: Request, res: Response) => {
  const { suspenseId } = req.params;
  const { targetCategory, amountBaseUnits, reviewerId, mappingDecisionNote } = req.body ?? {};
  try {
    const posting = accountingSuspenseWorkflow.reclassifySuspenseEntry({
      suspenseId,
      targetCategory,
      amountBaseUnits,
      reviewerId,
      mappingDecisionNote,
    });
    res.status(201).json(posting);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to reclassify suspense entry';
    res.status(message.includes('not found') ? 404 : 400).json({ error: message });
  }
});

router.post('/periods/:periodId/close', (req: Request, res: Response) => {
  const { periodId } = req.params;
  const { checkpoint, events, closedBy, reopenReason } = req.body ?? {};
  try {
    const snapshot = accountingPeriodCloseService.closePeriod({
      periodId,
      checkpoint,
      events: Array.isArray(events) ? events : [],
      closedBy,
      reopenReason,
    });
    res.status(201).json(snapshot);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to close period';
    res.status(message.includes('already closed') ? 409 : 400).json({ error: message });
  }
});

router.get('/periods/:periodId/snapshots', (req: Request, res: Response) => {
  res.status(200).json({ snapshots: accountingPeriodCloseService.listSnapshots(req.params.periodId) });
});

router.post('/reconciliations/refunds', (req: Request, res: Response) => {
  const { streamId, events } = req.body ?? {};
  if (typeof streamId !== 'string' || !Array.isArray(events)) {
    res.status(400).json({ error: 'streamId and events array are required' });
    return;
  }
  try {
    const result = reconcileStreamRefundsAndCancellations({ streamId, events });
    res.status(200).json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to reconcile stream refunds';
    res.status(400).json({ error: message });
  }
});

export default router;

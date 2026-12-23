import { Router, type Request, type Response } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { adminRateLimiter } from '../../middleware/admin-rate-limiter.middleware.js';
import { buildPayrollSettlementReport } from '../../services/payroll-settlement-reconciliation.js';

const router = Router();

router.use(requireAuth);
router.use(adminRateLimiter);

router.post('/reconciliations/settlement', (req: Request, res: Response) => {
  const { organizationId, batchId, checkpoint, plannedItems, observedTransactions } = req.body ?? {};

  if (typeof organizationId !== 'string' || !organizationId.trim()) {
    res.status(400).json({ error: 'organizationId is required' });
    return;
  }
  if (typeof batchId !== 'string' || !batchId.trim()) {
    res.status(400).json({ error: 'batchId is required' });
    return;
  }
  if (!checkpoint || typeof checkpoint.ledgerSequence !== 'number' || !Array.isArray(plannedItems)) {
    res.status(400).json({ error: 'checkpoint and plannedItems are required' });
    return;
  }

  try {
    const report = buildPayrollSettlementReport({
      organizationId: organizationId.trim(),
      batchId: batchId.trim(),
      checkpoint,
      plannedItems,
      observedTransactions: Array.isArray(observedTransactions) ? observedTransactions : [],
    });
    res.status(200).json(report);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to build payroll settlement report';
    res.status(400).json({ error: message });
  }
});

export default router;

import { Router, type Request, type Response } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { adminRateLimiter } from '../../middleware/admin-rate-limiter.middleware.js';
import { journalReconciliationService } from '../../integrations/accounting/reconciliation.service.js';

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

export default router;

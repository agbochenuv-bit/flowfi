import { Router, type Request, type Response } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { adminRateLimiter } from '../../middleware/admin-rate-limiter.middleware.js';
import { exportAcknowledgementService } from '../../services/export-acknowledgement.service.js';

const router = Router();

router.use(requireAuth);
router.use(adminRateLimiter);

router.post('/batches/:batchId/acknowledgements', (req: Request, res: Response) => {
  const { batchId } = req.params;
  const { consumerId, contentDigest, decision, rejectionReason, consumerReferenceId } = req.body ?? {};

  if (typeof consumerId !== 'string' || !consumerId.trim()) {
    res.status(400).json({ error: 'consumerId is required' });
    return;
  }
  if (typeof contentDigest !== 'string' || !contentDigest.trim()) {
    res.status(400).json({ error: 'contentDigest is required' });
    return;
  }
  if (decision !== 'acknowledged' && decision !== 'rejected') {
    res.status(400).json({ error: 'decision must be acknowledged or rejected' });
    return;
  }

  try {
    const result = exportAcknowledgementService.submitAcknowledgement({
      batchId,
      consumerId: consumerId.trim(),
      contentDigest: contentDigest.trim(),
      decision,
      rejectionReason,
      consumerReferenceId,
    });
    res.status(result.idempotentReplay ? 200 : 201).json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to record acknowledgement';
    if (message.includes('not found')) {
      res.status(404).json({ error: message });
      return;
    }
    if (message.includes('mismatch') || message.includes('already acknowledged') || message.includes('not finalized')) {
      res.status(409).json({ error: message });
      return;
    }
    res.status(400).json({ error: message });
  }
});

router.get('/reconciliations/deliveries', (req: Request, res: Response) => {
  const organizationId = typeof req.query.organizationId === 'string' ? req.query.organizationId : undefined;
  const status = req.query.status;
  const acknowledgementStatus =
    status === 'outstanding' || status === 'acknowledged' || status === 'rejected'
      ? status
      : undefined;

  const items = exportAcknowledgementService.listReconciliations({
    organizationId,
    acknowledgementStatus,
  });
  res.status(200).json({ items });
});

export default router;

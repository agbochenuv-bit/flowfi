import { Router, type Request, type Response } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { adminRateLimiter } from '../../middleware/admin-rate-limiter.middleware.js';
import { buildRealizedCashFlowStatement } from '../../services/realized-cashflow.service.js';
import { buildTreasuryLiabilityAgingReport } from '../../services/treasury-liability-aging.service.js';

const router = Router();

router.use(requireAuth);
router.use(adminRateLimiter);

router.post('/streams/:streamId/cash-flow', (req: Request, res: Response) => {
  const { streamId } = req.params;
  const {
    network,
    from,
    to,
    cursor,
    limit,
    events,
    projections,
    checkpointLedgerSequence,
    checkpointCapturedAt,
  } = req.body ?? {};

  if (typeof network !== 'string' || !network.trim()) {
    res.status(400).json({ error: 'network is required' });
    return;
  }
  if (!Array.isArray(events) || typeof checkpointLedgerSequence !== 'number') {
    res.status(400).json({ error: 'events array and checkpointLedgerSequence are required' });
    return;
  }

  try {
    const statement = buildRealizedCashFlowStatement({
      streamId,
      network: network.trim(),
      from,
      to,
      cursor,
      limit,
      events,
      projections,
      checkpointLedgerSequence,
      checkpointCapturedAt: checkpointCapturedAt ?? new Date().toISOString(),
    });
    res.status(200).json(statement);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to build cash-flow statement';
    res.status(400).json({ error: message });
  }
});

router.post('/treasury/liability-aging', (req: Request, res: Response) => {
  const { asOfTimestamp, staleThresholdSeconds, scheme, checkpoints, streams } = req.body ?? {};

  if (typeof asOfTimestamp !== 'string' || !Array.isArray(checkpoints) || !Array.isArray(streams)) {
    res.status(400).json({ error: 'asOfTimestamp, checkpoints, and streams are required' });
    return;
  }

  try {
    const report = buildTreasuryLiabilityAgingReport({
      asOfTimestamp,
      staleThresholdSeconds,
      scheme,
      checkpoints,
      streams,
    });
    res.status(200).json(report);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to build treasury liability aging report';
    res.status(400).json({ error: message });
  }
});

export default router;

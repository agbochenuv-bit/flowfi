import { Router, Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';

const router = Router();
const prisma = new PrismaClient();

/**
 * Variance categories used to explain period-over-period treasury movement.
 * Amounts are always returned in exact base units (stringified BigInt).
 */
type VarianceCategory =
  | 'new_stream'
  | 'withdrawal'
  | 'refund'
  | 'fee_change'
  | 'indexing_correction'
  | 'late_reverted_correction';

interface VarianceLine {
  category: VarianceCategory;
  asset: string;
  delta: string; // exact base units, signed
  eventIds: string[]; // stable references to backing ledger events
}

interface VarianceExplanation {
  fromCheckpointId: string;
  toCheckpointId: string;
  asset: string;
  totalDelta: string;
  lines: VarianceLine[];
  materialThreshold: string;
}

function toBigInt(value: unknown): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return BigInt(Math.trunc(value));
  if (typeof value === 'string' && value.trim() !== '') return BigInt(value);
  return 0n;
}

function classifyEvent(event: any): VarianceCategory {
  const type = String(event.type ?? event.eventType ?? '').toLowerCase();
  if (event.reverted === true || event.status === 'reverted' || type.includes('revert')) {
    return 'late_reverted_correction';
  }
  if (type.includes('index') || type.includes('correction')) return 'indexing_correction';
  if (type.includes('refund')) return 'refund';
  if (type.includes('fee')) return 'fee_change';
  if (type.includes('withdraw')) return 'withdrawal';
  return 'new_stream';
}

/**
 * GET /treasury/variance
 * Compare two explicit ledger checkpoints and decompose exact deltas by
 * lifecycle event and asset. Late/reverted events are reported as a separate
 * variance category. Returns stable references to events behind each delta.
 *
 * Query: fromCheckpointId, toCheckpointId, materialThreshold (optional, base units)
 */
router.get('/variance', async (req: Request, res: Response) => {
  try {
    const { fromCheckpointId, toCheckpointId } = req.query as {
      fromCheckpointId?: string;
      toCheckpointId?: string;
    };
    const materialThreshold = toBigInt(req.query.materialThreshold ?? '0');

    if (!fromCheckpointId || !toCheckpointId) {
      return res.status(400).json({
        error: 'fromCheckpointId and toCheckpointId are required',
      });
    }

    const [fromCheckpoint, toCheckpoint] = await Promise.all([
      prisma.ledgerCheckpoint.findUnique({ where: { id: fromCheckpointId } }),
      prisma.ledgerCheckpoint.findUnique({ where: { id: toCheckpointId } }),
    ]);

    if (!fromCheckpoint || !toCheckpoint) {
      return res.status(404).json({ error: 'Checkpoint not found' });
    }

    // Read ledger events strictly between the two explicit checkpoints.
    const events = await prisma.ledgerEvent.findMany({
      where: {
        createdAt: {
          gt: fromCheckpoint.createdAt,
          lte: toCheckpoint.createdAt,
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    // Group exact deltas by asset and variance category.
    const grouped = new Map<string, Map<VarianceCategory, { delta: bigint; eventIds: string[] }>>();

    for (const event of events) {
      const asset = String(event.asset ?? 'UNKNOWN');
      const category = classifyEvent(event);
      const delta = toBigInt(event.amount ?? event.delta ?? 0);

      if (!grouped.has(asset)) grouped.set(asset, new Map());
      const byCategory = grouped.get(asset)!;
      const existing = byCategory.get(category) ?? { delta: 0n, eventIds: [] };
      existing.delta += delta;
      if (event.id) existing.eventIds.push(String(event.id));
      byCategory.set(category, existing);
    }

    const explanations: VarianceExplanation[] = [];

    for (const [asset, byCategory] of grouped.entries()) {
      const lines: VarianceLine[] = [];
      let totalDelta = 0n;

      for (const [category, entry] of byCategory.entries()) {
        totalDelta += entry.delta;
        lines.push({
          category,
          asset,
          delta: entry.delta.toString(),
          eventIds: entry.eventIds,
        });
      }

      explanations.push({
        fromCheckpointId,
        toCheckpointId,
        asset,
        totalDelta: totalDelta.toString(),
        lines,
        materialThreshold: materialThreshold.toString(),
      });
    }

    return res.json({
      fromCheckpointId,
      toCheckpointId,
      explanations,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to compute treasury variance' });
  }
});

export default router;

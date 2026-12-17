import { Router, Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const router = Router();

interface CloseoutIdentity {
  network: string;
  contractId: string;
}

interface CloseoutSection {
  assetTotals: Array<{ assetCode: string; assetIssuer: string | null; amount: string }>;
  activeLiabilities: Array<{ assetCode: string; assetIssuer: string | null; amount: string }>;
  fees: Array<{ assetCode: string; assetIssuer: string | null; amount: string }>;
  freshnessCheckpoint: {
    lastIndexedAt: string | null;
    ledgerSequence: number | null;
    stale: boolean;
  };
}

function parseIdentity(body: any): CloseoutIdentity | null {
  const network = typeof body?.network === 'string' ? body.network.trim() : '';
  const contractId = typeof body?.contractId === 'string' ? body.contractId.trim() : '';
  if (!network || !contractId) return null;
  return { network, contractId };
}

function toBaseUnits(value: unknown): string {
  if (value === null || value === undefined) return '0';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Math.trunc(value).toString();
  return String(value);
}

async function buildCloseoutSection(identity: CloseoutIdentity): Promise<CloseoutSection> {
  const { network, contractId } = identity;

  const [assetRows, liabilityRows, feeRows, checkpoint] = await Promise.all([
    prisma.treasuryAssetBalance.findMany({
      where: { network, contractId },
      select: { assetCode: true, assetIssuer: true, balanceBaseUnits: true },
    }),
    prisma.treasuryLiability.findMany({
      where: { network, contractId, status: 'ACTIVE' },
      select: { assetCode: true, assetIssuer: true, amountBaseUnits: true },
    }),
    prisma.treasuryFeeRecord.findMany({
      where: { network, contractId },
      select: { assetCode: true, assetIssuer: true, feeBaseUnits: true },
    }),
    prisma.indexerCheckpoint.findFirst({
      where: { network, contractId },
      orderBy: { ledgerSequence: 'desc' },
      select: { ledgerSequence: true, updatedAt: true },
    }),
  ]);

  const assetTotals = assetRows.map((row) => ({
    assetCode: row.assetCode,
    assetIssuer: row.assetIssuer ?? null,
    amount: toBaseUnits(row.balanceBaseUnits),
  }));

  const activeLiabilities = liabilityRows.map((row) => ({
    assetCode: row.assetCode,
    assetIssuer: row.assetIssuer ?? null,
    amount: toBaseUnits(row.amountBaseUnits),
  }));

  const fees = feeRows.map((row) => ({
    assetCode: row.assetCode,
    assetIssuer: row.assetIssuer ?? null,
    amount: toBaseUnits(row.feeBaseUnits),
  }));

  const lastIndexedAt = checkpoint?.updatedAt ? checkpoint.updatedAt.toISOString() : null;
  const staleThresholdMs = 5 * 60 * 1000;
  const stale = !lastIndexedAt || Date.now() - new Date(lastIndexedAt).getTime() > staleThresholdMs;

  return {
    assetTotals,
    activeLiabilities,
    fees,
    freshnessCheckpoint: {
      lastIndexedAt,
      ledgerSequence: checkpoint?.ledgerSequence ?? null,
      stale,
    },
  };
}

router.post('/closeout', async (req: Request, res: Response) => {
  const identity = parseIdentity(req.body);
  if (!identity) {
    return res.status(400).json({
      error: 'network and contractId are required for closeout requests',
    });
  }

  try {
    const section = await buildCloseoutSection(identity);
    return res.json({
      identity,
      ...section,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to compute closeout totals' });
  }
});

router.post('/closeout/compare', async (req: Request, res: Response) => {
  const identities: CloseoutIdentity[] = Array.isArray(req.body?.identities)
    ? req.body.identities
        .map((item: any) => parseIdentity(item))
        .filter((item: CloseoutIdentity | null): item is CloseoutIdentity => item !== null)
    : [];

  if (identities.length === 0) {
    return res.status(400).json({
      error: 'identities array with network and contractId is required for comparison view',
    });
  }

  const uniqueKeys = new Set(identities.map((i) => `${i.network}:${i.contractId}`));
  if (uniqueKeys.size !== identities.length) {
    return res.status(400).json({
      error: 'Duplicate network/contract identities are not allowed in comparison view',
    });
  }

  try {
    const sections = await Promise.all(
      identities.map(async (identity) => ({
        identity,
        ...(await buildCloseoutSection(identity)),
      }))
    );
    return res.json({ comparison: true, sections });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to compute comparison closeout totals' });
  }
});

export default router;

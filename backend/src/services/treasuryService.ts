import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

export interface CloseoutIdentity {
  network: string;
  contractId: string;
}

export interface CloseoutRequest extends CloseoutIdentity {
  /** When true, allows aggregating across multiple identities for comparison only. */
  comparisonView?: boolean;
  /** Optional additional identities for comparison view. */
  comparisonIdentities?: CloseoutIdentity[];
}

export interface AssetTotal {
  assetCode: string;
  assetIssuer: string | null;
  /** Exact base-unit amount as a string to avoid floating-point loss. */
  totalBaseUnits: string;
}

export interface ActiveLiability {
  id: string;
  assetCode: string;
  assetIssuer: string | null;
  /** Exact base-unit amount as a string. */
  amountBaseUnits: string;
  status: string;
}

export interface FeeSummary {
  assetCode: string;
  assetIssuer: string | null;
  /** Exact base-unit amount as a string. */
  totalFeesBaseUnits: string;
}

export interface FreshnessCheckpoint {
  network: string;
  contractId: string;
  lastIndexedLedger: number | null;
  lastIndexedAt: string | null;
  isStale: boolean;
  staleThresholdSeconds: number;
}

export interface CloseoutTotals {
  identity: CloseoutIdentity;
  assetTotals: AssetTotal[];
  activeLiabilities: ActiveLiability[];
  fees: FeeSummary[];
  freshnessCheckpoint: FreshnessCheckpoint;
}

export interface CloseoutResponse {
  sections: CloseoutTotals[];
  comparisonView: boolean;
}

export class CloseoutValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CloseoutValidationError';
  }
}

const DEFAULT_STALE_THRESHOLD_SECONDS = 300;

function normalizeIdentity(identity: Partial<CloseoutIdentity> | undefined): CloseoutIdentity {
  const network = identity?.network?.trim();
  const contractId = identity?.contractId?.trim();
  if (!network) {
    throw new CloseoutValidationError('Closeout request requires an explicit network identity.');
  }
  if (!contractId) {
    throw new CloseoutValidationError('Closeout request requires an explicit contract identity.');
  }
  return { network, contractId };
}

function identityKey(identity: CloseoutIdentity): string {
  return `${identity.network}::${identity.contractId}`;
}

function resolveIdentities(request: CloseoutRequest): CloseoutIdentity[] {
  const primary = normalizeIdentity(request);
  const identities: CloseoutIdentity[] = [primary];

  if (request.comparisonIdentities && request.comparisonIdentities.length > 0) {
    if (!request.comparisonView) {
      throw new CloseoutValidationError(
        'Aggregation across incompatible identities requires an explicit comparison view request.'
      );
    }
    for (const candidate of request.comparisonIdentities) {
      identities.push(normalizeIdentity(candidate));
    }
  }

  const seen = new Set<string>();
  const unique: CloseoutIdentity[] = [];
  for (const identity of identities) {
    const key = identityKey(identity);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(identity);
    }
  }

  if (unique.length > 1 && !request.comparisonView) {
    throw new CloseoutValidationError(
      'Aggregation across incompatible identities requires an explicit comparison view request.'
    );
  }

  return unique;
}

async function computeIdentityTotals(identity: CloseoutIdentity): Promise<CloseoutTotals> {
  const { network, contractId } = identity;

  const balances = await prisma.treasuryBalance.findMany({
    where: { network, contractId },
  });

  const assetMap = new Map<string, AssetTotal>();
  for (const balance of balances) {
    const key = `${balance.assetCode}::${balance.assetIssuer ?? ''}`;
    const existing = assetMap.get(key);
    const amount = BigInt(balance.amountBaseUnits ?? '0');
    if (existing) {
      existing.totalBaseUnits = (BigInt(existing.totalBaseUnits) + amount).toString();
    } else {
      assetMap.set(key, {
        assetCode: balance.assetCode,
        assetIssuer: balance.assetIssuer ?? null,
        totalBaseUnits: amount.toString(),
      });
    }
  }

  const liabilities = await prisma.treasuryLiability.findMany({
    where: { network, contractId, status: 'ACTIVE' },
  });

  const activeLiabilities: ActiveLiability[] = liabilities.map((liability) => ({
    id: liability.id,
    assetCode: liability.assetCode,
    assetIssuer: liability.assetIssuer ?? null,
    amountBaseUnits: BigInt(liability.amountBaseUnits ?? '0').toString(),
    status: liability.status,
  }));

  const feeRecords = await prisma.treasuryFee.findMany({
    where: { network, contractId },
  });

  const feeMap = new Map<string, FeeSummary>();
  for (const fee of feeRecords) {
    const key = `${fee.assetCode}::${fee.assetIssuer ?? ''}`;
    const existing = feeMap.get(key);
    const amount = BigInt(fee.amountBaseUnits ?? '0');
    if (existing) {
      existing.totalFeesBaseUnits = (BigInt(existing.totalFeesBaseUnits) + amount).toString();
    } else {
      feeMap.set(key, {
        assetCode: fee.assetCode,
        assetIssuer: fee.assetIssuer ?? null,
        totalFeesBaseUnits: amount.toString(),
      });
    }
  }

  const checkpoint = await prisma.indexerCheckpoint.findFirst({
    where: { network, contractId },
    orderBy: { lastIndexedLedger: 'desc' },
  });

  const now = Date.now();
  const lastIndexedAt = checkpoint?.lastIndexedAt ? new Date(checkpoint.lastIndexedAt) : null;
  const isStale = lastIndexedAt
    ? now - lastIndexedAt.getTime() > DEFAULT_STALE_THRESHOLD_SECONDS * 1000
    : true;

  return {
    identity,
    assetTotals: Array.from(assetMap.values()),
    activeLiabilities,
    fees: Array.from(feeMap.values()),
    freshnessCheckpoint: {
      network,
      contractId,
      lastIndexedLedger: checkpoint?.lastIndexedLedger ?? null,
      lastIndexedAt: lastIndexedAt ? lastIndexedAt.toISOString() : null,
      isStale,
      staleThresholdSeconds: DEFAULT_STALE_THRESHOLD_SECONDS,
    },
  };
}

/**
 * Computes network-scoped closeout totals for treasury operators.
 *
 * Every request must carry an explicit network and contract identity. Totals are
 * never combined across networks or contract deployments unless the caller
 * explicitly requests a comparison view, in which case each identity is still
 * returned as its own isolated section. All amounts remain in exact base units.
 */
export async function getCloseoutTotals(request: CloseoutRequest): Promise<CloseoutResponse> {
  const identities = resolveIdentities(request);
  const sections: CloseoutTotals[] = [];
  for (const identity of identities) {
    sections.push(await computeIdentityTotals(identity));
  }
  return {
    sections,
    comparisonView: Boolean(request.comparisonView),
  };
}

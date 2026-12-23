import crypto from 'crypto';

export interface AgingBucketDefinition {
  id: string;
  label: string;
  minAgeDaysInclusive: number;
  /** Null indicates an unbounded upper bucket (e.g. 90+ days). */
  maxAgeDaysExclusive: number | null;
}

export interface AgingBucketScheme {
  version: string;
  buckets: AgingBucketDefinition[];
}

export const DEFAULT_AGING_BUCKET_SCHEME: AgingBucketScheme = {
  version: 'v1',
  buckets: [
    { id: '0_30d', label: '0-30 days', minAgeDaysInclusive: 0, maxAgeDaysExclusive: 30 },
    { id: '30_60d', label: '30-60 days', minAgeDaysInclusive: 30, maxAgeDaysExclusive: 60 },
    { id: '60_90d', label: '60-90 days', minAgeDaysInclusive: 60, maxAgeDaysExclusive: 90 },
    { id: '90d_plus', label: '90+ days', minAgeDaysInclusive: 90, maxAgeDaysExclusive: null },
  ],
};

export interface TreasuryStreamObligation {
  streamId: string;
  network: string;
  assetCode: string;
  assetDecimals: number;
  status: 'active' | 'paused' | 'completed' | 'cancelled';
  createdAt: string; // ISO-8601 UTC
  ledgerSequence: number;
  /** Exact remaining liability in base units. */
  remainingLiabilityBaseUnits: string;
  isReverted?: boolean;
}

export interface NetworkSnapshotCheckpoint {
  network: string;
  ledgerSequence: number;
  capturedAt: string;
}

export interface TreasuryLiabilityAgingInput {
  asOfTimestamp: string;
  staleThresholdSeconds?: number;
  scheme?: AgingBucketScheme;
  checkpoints: NetworkSnapshotCheckpoint[];
  streams: TreasuryStreamObligation[];
}

export interface AgingBucketAggregate {
  bucketId: string;
  label: string;
  streamCount: number;
  pausedStreamCount: number;
  totalLiabilityBaseUnits: string;
  pausedLiabilityBaseUnits: string;
}

export interface NetworkTokenAgingSummary {
  network: string;
  assetCode: string;
  assetDecimals: number;
  checkpointLedgerSequence: number;
  checkpointCapturedAt: string;
  checkpointAgeSeconds: number;
  isStale: boolean;
  totalActiveLiabilityBaseUnits: string;
  totalActiveStreams: number;
  buckets: AgingBucketAggregate[];
}

export interface TreasuryLiabilityAgingReport {
  schemeVersion: string;
  asOfTimestamp: string;
  staleThresholdSeconds: number;
  hasStaleCheckpoints: boolean;
  groups: NetworkTokenAgingSummary[];
  deterministicHash: string;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function validateBucketScheme(scheme: AgingBucketScheme): void {
  if (!scheme.version || scheme.buckets.length === 0) {
    throw new Error('Aging bucket scheme must have a version and at least one bucket');
  }
  for (let i = 0; i < scheme.buckets.length; i += 1) {
    const b = scheme.buckets[i];
    if (b.maxAgeDaysExclusive !== null && b.maxAgeDaysExclusive <= b.minAgeDaysInclusive) {
      throw new Error(`Invalid bucket bounds for ${b.id}`);
    }
    if (i > 0) {
      const prev = scheme.buckets[i - 1];
      if (prev.maxAgeDaysExclusive === null || prev.maxAgeDaysExclusive !== b.minAgeDaysInclusive) {
        throw new Error(`Aging buckets must be contiguous and non-overlapping at ${b.id}`);
      }
    }
  }
}

/**
 * Computes treasury liability aging buckets from a fixed ledger snapshot.
 *
 * - Only `active` and `paused` streams at or before each network's checkpoint are included.
 * - Completed, cancelled, and reverted streams are excluded.
 * - Each stream is counted at most once (deduplicated by network + streamId).
 * - All totals remain in exact base units (`BigInt`).
 */
export function buildTreasuryLiabilityAgingReport(
  input: TreasuryLiabilityAgingInput,
): TreasuryLiabilityAgingReport {
  const scheme = input.scheme ?? DEFAULT_AGING_BUCKET_SCHEME;
  validateBucketScheme(scheme);

  const asOfMs = Date.parse(input.asOfTimestamp);
  if (Number.isNaN(asOfMs)) {
    throw new Error('Invalid asOfTimestamp');
  }

  const staleThresholdSeconds = input.staleThresholdSeconds ?? 300;
  const checkpointByNetwork = new Map<string, NetworkSnapshotCheckpoint>();
  for (const cp of input.checkpoints) {
    checkpointByNetwork.set(cp.network, cp);
  }

  const seenStreams = new Set<string>();
  const groupMap = new Map<
    string,
    {
      network: string;
      assetCode: string;
      assetDecimals: number;
      checkpoint: NetworkSnapshotCheckpoint;
      totalLiability: bigint;
      totalStreams: number;
      buckets: Map<
        string,
        {
          def: AgingBucketDefinition;
          streamCount: number;
          pausedStreamCount: number;
          totalLiability: bigint;
          pausedLiability: bigint;
        }
      >;
    }
  >();

  for (const stream of input.streams) {
    if (stream.isReverted) continue;
    if (stream.status !== 'active' && stream.status !== 'paused') continue;

    const checkpoint = checkpointByNetwork.get(stream.network);
    if (!checkpoint) continue;
    if (stream.ledgerSequence > checkpoint.ledgerSequence) continue;

    const dedupeKey = `${stream.network}::${stream.streamId}`;
    if (seenStreams.has(dedupeKey)) continue;
    seenStreams.add(dedupeKey);

    if (!/^\d+$/.test(stream.remainingLiabilityBaseUnits)) {
      throw new Error(`Invalid remainingLiabilityBaseUnits for stream ${stream.streamId}`);
    }
    const liability = BigInt(stream.remainingLiabilityBaseUnits);
    if (liability === 0n) continue;

    const createdMs = Date.parse(stream.createdAt);
    if (Number.isNaN(createdMs)) {
      throw new Error(`Invalid createdAt for stream ${stream.streamId}`);
    }
    const ageDays = Math.max(0, (asOfMs - createdMs) / MS_PER_DAY);

    const matchedBucket = scheme.buckets.find(
      (b) =>
        ageDays >= b.minAgeDaysInclusive &&
        (b.maxAgeDaysExclusive === null || ageDays < b.maxAgeDaysExclusive),
    );
    if (!matchedBucket) continue;

    const groupKey = `${stream.network}::${stream.assetCode}`;
    let group = groupMap.get(groupKey);
    if (!group) {
      const buckets = new Map<
        string,
        {
          def: AgingBucketDefinition;
          streamCount: number;
          pausedStreamCount: number;
          totalLiability: bigint;
          pausedLiability: bigint;
        }
      >();
      for (const b of scheme.buckets) {
        buckets.set(b.id, {
          def: b,
          streamCount: 0,
          pausedStreamCount: 0,
          totalLiability: 0n,
          pausedLiability: 0n,
        });
      }
      group = {
        network: stream.network,
        assetCode: stream.assetCode,
        assetDecimals: stream.assetDecimals,
        checkpoint,
        totalLiability: 0n,
        totalStreams: 0,
        buckets,
      };
      groupMap.set(groupKey, group);
    }

    group.totalLiability += liability;
    group.totalStreams += 1;
    const bucketState = group.buckets.get(matchedBucket.id)!;
    bucketState.streamCount += 1;
    bucketState.totalLiability += liability;
    if (stream.status === 'paused') {
      bucketState.pausedStreamCount += 1;
      bucketState.pausedLiability += liability;
    }
  }

  let hasStaleCheckpoints = false;
  const groups: NetworkTokenAgingSummary[] = Array.from(groupMap.values())
    .sort((a, b) => a.network.localeCompare(b.network) || a.assetCode.localeCompare(b.assetCode))
    .map((group) => {
      const cpMs = Date.parse(group.checkpoint.capturedAt);
      const checkpointAgeSeconds = Number.isFinite(cpMs)
        ? Math.max(0, Math.floor((asOfMs - cpMs) / 1000))
        : Number.MAX_SAFE_INTEGER;
      const isStale = checkpointAgeSeconds > staleThresholdSeconds;
      if (isStale) {
        hasStaleCheckpoints = true;
      }

      return {
        network: group.network,
        assetCode: group.assetCode,
        assetDecimals: group.assetDecimals,
        checkpointLedgerSequence: group.checkpoint.ledgerSequence,
        checkpointCapturedAt: group.checkpoint.capturedAt,
        checkpointAgeSeconds,
        isStale,
        totalActiveLiabilityBaseUnits: group.totalLiability.toString(),
        totalActiveStreams: group.totalStreams,
        buckets: scheme.buckets.map((def) => {
          const b = group.buckets.get(def.id)!;
          return {
            bucketId: def.id,
            label: def.label,
            streamCount: b.streamCount,
            pausedStreamCount: b.pausedStreamCount,
            totalLiabilityBaseUnits: b.totalLiability.toString(),
            pausedLiabilityBaseUnits: b.pausedLiability.toString(),
          };
        }),
      };
    });

  const payload = {
    schemeVersion: scheme.version,
    asOfTimestamp: input.asOfTimestamp,
    staleThresholdSeconds,
    hasStaleCheckpoints,
    groups,
  };

  const deterministicHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex');

  return {
    ...payload,
    deterministicHash,
  };
}

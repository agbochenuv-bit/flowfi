import {
  getVerifiedTokenMetadataForAsset,
} from './token-metadata.js';

export interface StreamAmountRepresentation {
  raw: string;
  unit: 'base';
  asset: {
    network: string;
    contractAddress: string;
  };
  decimals: number | null;
  decimalsStatus: 'verified' | 'unavailable';
  decimalsSource: 'curated' | 'env_override' | null;
}

const STREAM_AMOUNT_FIELDS = [
  'depositedAmount',
  'withdrawnAmount',
  'ratePerSecond',
] as const;

interface StreamAmountSource {
  tokenAddress?: unknown;
  depositedAmount?: unknown;
  withdrawnAmount?: unknown;
  ratePerSecond?: unknown;
}

export function createStreamAmountRepresentation(
  raw: string,
  network: string,
  contractAddress: string,
): StreamAmountRepresentation {
  const metadata = getVerifiedTokenMetadataForAsset(network, contractAddress);

  return {
    raw,
    unit: 'base',
    asset: { network, contractAddress },
    decimals: metadata?.decimals ?? null,
    decimalsStatus: metadata ? 'verified' : 'unavailable',
    decimalsSource: metadata?.source ?? null,
  };
}

export function addStreamAmountRepresentations<T extends StreamAmountSource>(
  stream: T,
  network: string,
): T & { amounts?: Partial<Record<(typeof STREAM_AMOUNT_FIELDS)[number], StreamAmountRepresentation>> } {
  const contractAddress = stream.tokenAddress;
  if (typeof contractAddress !== 'string') return stream;

  const amounts: Partial<
    Record<(typeof STREAM_AMOUNT_FIELDS)[number], StreamAmountRepresentation>
  > = {};
  const rawValues = {
    depositedAmount: stream.depositedAmount,
    withdrawnAmount: stream.withdrawnAmount,
    ratePerSecond: stream.ratePerSecond,
  };
  for (const field of STREAM_AMOUNT_FIELDS) {
    const raw = rawValues[field];
    if (typeof raw === 'string') {
      amounts[field] = createStreamAmountRepresentation(
        raw,
        network,
        contractAddress,
      );
    }
  }

  return { ...stream, amounts };
}

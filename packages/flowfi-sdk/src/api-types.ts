/**
 * Stable REST wire types for the currently supported FlowFi API (`/v1`).
 *
 * These types describe JSON payloads; they are separate from the Soroban
 * transaction DTOs in `types.ts`. Enum-like strings intentionally remain
 * open-ended so newer server values do not break older TypeScript consumers.
 */

export interface ApiV1Stream {
  id: string;
  streamId: number;
  sender: string;
  recipient: string;
  tokenAddress: string;
  /** @deprecated Use amounts.depositedAmount for explicit asset units. */
  depositedAmount?: string;
  /** @deprecated Use amounts.withdrawnAmount for explicit asset units. */
  withdrawnAmount?: string;
  /** @deprecated Use amounts.ratePerSecond for explicit asset units. */
  ratePerSecond: string;
  amounts?: ApiV1StreamAmounts;
  endTime?: number | null;
  isActive?: boolean;
  isPaused?: boolean;
  lastUpdateTime?: number;
  pausedAt?: number | null;
  startTime?: number;
  totalPausedDuration?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface ApiV1AmountRepresentation {
  /** Exact integer in the asset's base units; never a decimal display value. */
  raw: string;
  unit: 'base';
  asset: {
    network: string;
    contractAddress: string;
  };
  /** Null unless fresh metadata is verified for this exact network and contract. */
  decimals: number | null;
  decimalsStatus: 'verified' | 'unavailable';
  decimalsSource: 'curated' | 'env_override' | null;
}

export interface ApiV1StreamAmounts {
  depositedAmount?: ApiV1AmountRepresentation;
  withdrawnAmount?: ApiV1AmountRepresentation;
  ratePerSecond?: ApiV1AmountRepresentation;
}

export interface ApiV1StreamListResponse {
  data: ApiV1Stream[];
  total: number;
  hasMore: boolean;
  limit: number;
  offset: number;
}

export interface ApiV1StreamEvent {
  id: string;
  streamId: number;
  /** Open string for forward compatibility with newly introduced event values. */
  eventType: string;
  transactionHash: string;
  ledgerSequence: number;
  timestamp: number;
  /** @deprecated Use amountValue for explicit asset units. */
  amount?: string | null;
  amountValue?: ApiV1AmountRepresentation;
  createdAt?: string;
  metadata?: string | null;
}

export interface ApiV1StreamEventListResponse {
  data: ApiV1StreamEvent[];
  total: number;
  hasMore: boolean;
}

export interface ApiV1ErrorDetail {
  field: string;
  message: string;
  code?: string;
}

export interface ApiV1ErrorEnvelope {
  error: {
    /** Open string; clients should handle unknown codes as generic failures. */
    code: string;
    message: string;
    requestId: string;
    version: 1;
    details?: ApiV1ErrorDetail[];
  };
}

/** Validate the stable v1 error envelope while tolerating future error codes. */
export function isApiV1ErrorEnvelope(value: unknown): value is ApiV1ErrorEnvelope {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false;
  const error = (value as { error: unknown }).error;
  if (typeof error !== 'object' || error === null) return false;

  const payload = error as Record<string, unknown>;
  if (
    typeof payload.code !== 'string' ||
    typeof payload.message !== 'string' ||
    typeof payload.requestId !== 'string' ||
    payload.version !== 1
  ) {
    return false;
  }

  if (payload.details === undefined) return true;
  return (
    Array.isArray(payload.details) &&
    payload.details.every((detail) => {
      if (typeof detail !== 'object' || detail === null) return false;
      const item = detail as Record<string, unknown>;
      return (
        typeof item.field === 'string' &&
        typeof item.message === 'string' &&
        (item.code === undefined || typeof item.code === 'string')
      );
    })
  );
}

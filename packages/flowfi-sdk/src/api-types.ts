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
  ratePerSecond: string;
  depositedAmount?: string;
  endTime?: number | null;
  isActive?: boolean;
  isPaused?: boolean;
  lastUpdateTime?: number;
  pausedAt?: number | null;
  startTime?: number;
  totalPausedDuration?: number;
  withdrawnAmount?: string;
  createdAt?: string;
  updatedAt?: string;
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
  amount?: string | null;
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

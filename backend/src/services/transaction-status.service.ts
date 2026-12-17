/**
 * Transaction status service.
 *
 * Exposes a monotonic payment state model that distinguishes client
 * submission from chain evidence:
 *
 *   submitted -> indexed -> finalized -> settled
 *
 * A transaction is NEVER marked `settled` solely from a client submission or
 * an SSE event. Settlement requires canonical confirmation evidence.
 *
 * Terminal non-success outcomes (`failed`, `expired`, `reverted`, `unknown`)
 * are represented explicitly and are never mapped to success.
 */

export type PaymentState =
  | 'submitted'
  | 'indexed'
  | 'finalized'
  | 'settled'
  | 'failed'
  | 'expired'
  | 'reverted'
  | 'unknown';

export type TransitionSource =
  | 'client_submission'
  | 'sse_event'
  | 'indexer'
  | 'chain_evidence'
  | 'reconciliation';

export interface StateTransition {
  state: PaymentState;
  timestamp: string;
  source: TransitionSource;
  /** Optional chain evidence (block number, tx hash, confirmations). */
  evidence?: {
    txHash?: string;
    blockNumber?: number;
    confirmations?: number;
  };
}

export interface PaymentStatusRecord {
  transactionId: string;
  currentState: PaymentState;
  /** Ordered, monotonic history of transitions with timestamps and source. */
  transitions: StateTransition[];
  /** Ledger amount kept in exact base units (string to avoid precision loss). */
  amountBaseUnits: string;
  updatedAt: string;
}

/** Monotonic ordering of success states. */
const SUCCESS_ORDER: Record<PaymentState, number> = {
  submitted: 0,
  indexed: 1,
  finalized: 2,
  settled: 3,
  failed: -1,
  expired: -1,
  reverted: -1,
  unknown: -1,
};

const TERMINAL_FAILURE_STATES: ReadonlySet<PaymentState> = new Set([
  'failed',
  'expired',
  'reverted',
]);

/**
 * Sources that are allowed to advance a transaction to `settled`.
 * Client submission and SSE events are explicitly excluded.
 */
const SETTLEMENT_SOURCES: ReadonlySet<TransitionSource> = new Set([
  'chain_evidence',
  'reconciliation',
]);

export class TransactionStatusService {
  private readonly records = new Map<string, PaymentStatusRecord>();

  /**
   * Record a client submission. This only ever establishes `submitted` and
   * can never advance a transaction to `settled`.
   */
  recordSubmission(
    transactionId: string,
    amountBaseUnits: string,
    evidence?: StateTransition['evidence'],
  ): PaymentStatusRecord {
    return this.transition(transactionId, 'submitted', 'client_submission', {
      amountBaseUnits,
      evidence,
    });
  }

  /**
   * Record an SSE event. SSE events may advance to `indexed` at most; they
   * are never sufficient to mark a transaction `settled`.
   */
  recordSseEvent(
    transactionId: string,
    state: Extract<PaymentState, 'indexed' | 'failed' | 'reverted' | 'unknown'>,
    evidence?: StateTransition['evidence'],
  ): PaymentStatusRecord {
    return this.transition(transactionId, state, 'sse_event', { evidence });
  }

  /**
   * Record canonical chain evidence (e.g. finalized block). Required before a
   * transaction can be considered settled.
   */
  recordChainEvidence(
    transactionId: string,
    state: Extract<PaymentState, 'indexed' | 'finalized' | 'settled' | 'reverted' | 'failed'>,
    evidence?: StateTransition['evidence'],
  ): PaymentStatusRecord {
    return this.transition(transactionId, state, 'chain_evidence', { evidence });
  }

  /**
   * Record a reconciliation outcome. Reconciliation may settle a transaction
   * when backed by chain evidence.
   */
  recordReconciliation(
    transactionId: string,
    state: PaymentState,
    evidence?: StateTransition['evidence'],
  ): PaymentStatusRecord {
    return this.transition(transactionId, state, 'reconciliation', { evidence });
  }

  getStatus(transactionId: string): PaymentStatusRecord | undefined {
    return this.records.get(transactionId);
  }

  private transition(
    transactionId: string,
    nextState: PaymentState,
    source: TransitionSource,
    opts: {
      amountBaseUnits?: string;
      evidence?: StateTransition['evidence'];
    } = {},
  ): PaymentStatusRecord {
    const existing = this.records.get(transactionId);
    const now = new Date().toISOString();

    // Guard: settlement requires chain evidence or reconciliation, never a
    // client submission or SSE event.
    if (nextState === 'settled' && !SETTLEMENT_SOURCES.has(source)) {
      throw new Error(
        `Cannot mark transaction ${transactionId} as settled from source '${source}'; ` +
          'settlement requires chain evidence or reconciliation.',
      );
    }

    // Guard: monotonic progression. Do not regress a success state, and do
    // not advance out of a terminal failure state.
    if (existing) {
      const current = existing.currentState;
      if (TERMINAL_FAILURE_STATES.has(current)) {
        throw new Error(
          `Transaction ${transactionId} is in terminal state '${current}' and cannot transition to '${nextState}'.`,
        );
      }
      if (
        SUCCESS_ORDER[nextState] >= 0 &&
        SUCCESS_ORDER[nextState] < SUCCESS_ORDER[current]
      ) {
        throw new Error(
          `Transaction ${transactionId} cannot regress from '${current}' to '${nextState}'.`,
        );
      }
    }

    const transition: StateTransition = {
      state: nextState,
      timestamp: now,
      source,
      ...(opts.evidence ? { evidence: opts.evidence } : {}),
    };

    const record: PaymentStatusRecord = {
      transactionId,
      currentState: nextState,
      transitions: existing ? [...existing.transitions, transition] : [transition],
      amountBaseUnits:
        opts.amountBaseUnits ?? existing?.amountBaseUnits ?? '0',
      updatedAt: now,
    };

    this.records.set(transactionId, record);
    return record;
  }
}

export const transactionStatusService = new TransactionStatusService();

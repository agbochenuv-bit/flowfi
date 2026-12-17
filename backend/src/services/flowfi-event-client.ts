/**
 * FlowFiEventClient
 *
 * Consumes FlowFi indexer/SSE events and maps them onto a monotonic payment
 * state model. A client wallet submission or an SSE event is never treated as
 * proof of on-chain settlement: settlement requires canonical finality
 * evidence from the indexer.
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

export type PaymentStateSource =
  | 'client_submission'
  | 'sse_event'
  | 'indexer'
  | 'reconciliation';

export interface PaymentStateTransition {
  state: PaymentState;
  timestamp: string;
  source: PaymentStateSource;
  /** Optional chain evidence (tx hash, block number, confirmations). */
  evidence?: {
    txHash?: string;
    blockNumber?: number;
    confirmations?: number;
    canonical?: boolean;
  };
}

export interface PaymentStateRecord {
  paymentId: string;
  /** Monotonic ordered history of transitions. */
  transitions: PaymentStateTransition[];
  /** Current state, derived from the last transition. */
  state: PaymentState;
}

/**
 * Monotonic ordering of states. Terminal failure states are not ordered
 * relative to success states; they are handled explicitly.
 */
const STATE_ORDER: Record<PaymentState, number> = {
  unknown: 0,
  submitted: 1,
  indexed: 2,
  finalized: 3,
  settled: 4,
  failed: 4,
  expired: 4,
  reverted: 4,
};

const TERMINAL_FAILURE_STATES: ReadonlySet<PaymentState> = new Set([
  'failed',
  'expired',
  'reverted',
]);

/**
 * States that may only be entered with canonical chain evidence. Client
 * submission and raw SSE events can never advance a payment into these.
 */
const EVIDENCE_REQUIRED_STATES: ReadonlySet<PaymentState> = new Set([
  'finalized',
  'settled',
]);

export interface FlowFiEvent {
  type: string;
  paymentId: string;
  txHash?: string;
  blockNumber?: number;
  confirmations?: number;
  canonical?: boolean;
  timestamp?: string;
}

export class FlowFiEventClient {
  private readonly records = new Map<string, PaymentStateRecord>();

  /**
   * Record a client wallet submission. This only ever advances a payment to
   * `submitted`; it is never sufficient to mark a payment settled.
   */
  recordSubmission(paymentId: string, txHash?: string): PaymentStateRecord {
    return this.applyTransition(paymentId, {
      state: 'submitted',
      timestamp: new Date().toISOString(),
      source: 'client_submission',
      evidence: txHash ? { txHash } : undefined,
    });
  }

  /**
   * Handle an incoming FlowFi SSE/indexer event. SSE events alone cannot
   * finalize or settle a payment; they may only advance to `indexed` or
   * record a terminal failure outcome.
   */
  handleEvent(event: FlowFiEvent): PaymentStateRecord {
    const state = this.mapEventToState(event);
    const source: PaymentStateSource =
      state === 'indexed' ? 'sse_event' : 'indexer';

    return this.applyTransition(event.paymentId, {
      state,
      timestamp: event.timestamp ?? new Date().toISOString(),
      source,
      evidence: {
        txHash: event.txHash,
        blockNumber: event.blockNumber,
        confirmations: event.confirmations,
        canonical: event.canonical,
      },
    });
  }

  /**
   * Record canonical finality evidence from the indexer/reconciliation. This
   * is the only path that may advance a payment to `finalized` or `settled`.
   */
  recordCanonicalConfirmation(
    paymentId: string,
    evidence: {
      txHash?: string;
      blockNumber?: number;
      confirmations?: number;
      canonical: boolean;
    },
    settled = false,
  ): PaymentStateRecord {
    return this.applyTransition(paymentId, {
      state: settled ? 'settled' : 'finalized',
      timestamp: new Date().toISOString(),
      source: 'reconciliation',
      evidence,
    });
  }

  /**
   * Record a reorg rollback. A previously finalized/settled payment that is
   * no longer canonical must not remain in a success state.
   */
  recordReorgRollback(paymentId: string, txHash?: string): PaymentStateRecord {
    return this.applyTransition(paymentId, {
      state: 'reverted',
      timestamp: new Date().toISOString(),
      source: 'reconciliation',
      evidence: { txHash, canonical: false },
    });
  }

  getRecord(paymentId: string): PaymentStateRecord | undefined {
    return this.records.get(paymentId);
  }

  private mapEventToState(event: FlowFiEvent): PaymentState {
    switch (event.type) {
      case 'payment.indexed':
        return 'indexed';
      case 'payment.failed':
        return 'failed';
      case 'payment.expired':
        return 'expired';
      case 'payment.reverted':
        return 'reverted';
      default:
        // Unknown event types must never be mapped to success.
        return 'unknown';
    }
  }

  private applyTransition(
    paymentId: string,
    transition: PaymentStateTransition,
  ): PaymentStateRecord {
    const existing = this.records.get(paymentId);
    const currentState = existing?.state ?? 'unknown';

    // Enforce evidence requirements: finalized/settled require canonical
    // chain evidence and cannot come from client submission or SSE events.
    if (EVIDENCE_REQUIRED_STATES.has(transition.state)) {
      const hasCanonicalEvidence =
        transition.source === 'reconciliation' &&
        transition.evidence?.canonical === true;
      if (!hasCanonicalEvidence) {
        return existing ?? this.createRecord(paymentId, currentState);
      }
    }

    // Enforce monotonic progression. Terminal failure states may be entered
    // from any non-terminal state, but success states cannot regress.
    const isTerminalFailure = TERMINAL_FAILURE_STATES.has(transition.state);
    const isRegression =
      !isTerminalFailure &&
      STATE_ORDER[transition.state] < STATE_ORDER[currentState];

    if (isRegression) {
      return existing ?? this.createRecord(paymentId, currentState);
    }

    const record: PaymentStateRecord = existing ?? {
      paymentId,
      transitions: [],
      state: currentState,
    };

    record.transitions.push(transition);
    record.state = transition.state;
    this.records.set(paymentId, record);
    return record;
  }

  private createRecord(
    paymentId: string,
    state: PaymentState,
  ): PaymentStateRecord {
    const record: PaymentStateRecord = {
      paymentId,
      transitions: [],
      state,
    };
    this.records.set(paymentId, record);
    return record;
  }
}

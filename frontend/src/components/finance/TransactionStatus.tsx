import React from 'react';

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
  | 'chain_finality'
  | 'settlement_reconciliation';

export interface PaymentStateTransition {
  state: PaymentState;
  timestamp: string;
  source: PaymentStateSource;
  txHash?: string;
  blockNumber?: number;
  reason?: string;
}

export interface PaymentStateModel {
  currentState: PaymentState;
  transitions: PaymentStateTransition[];
  amountBaseUnits: string;
  assetSymbol?: string;
  decimals?: number;
}

const STATE_ORDER: Record<PaymentState, number> = {
  submitted: 1,
  indexed: 2,
  finalized: 3,
  settled: 4,
  failed: 5,
  expired: 5,
  reverted: 5,
  unknown: 0,
};

const TERMINAL_FAILURE_STATES: PaymentState[] = ['failed', 'expired', 'reverted'];

const STATE_LABELS: Record<PaymentState, string> = {
  submitted: 'Submitted',
  indexed: 'Indexed',
  finalized: 'Finalized',
  settled: 'Settled',
  failed: 'Failed',
  expired: 'Expired',
  reverted: 'Reverted',
  unknown: 'Unknown',
};

const STATE_STYLES: Record<PaymentState, string> = {
  submitted: 'bg-blue-50 text-blue-700 border-blue-200',
  indexed: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  finalized: 'bg-purple-50 text-purple-700 border-purple-200',
  settled: 'bg-green-50 text-green-700 border-green-200',
  failed: 'bg-red-50 text-red-700 border-red-200',
  expired: 'bg-amber-50 text-amber-700 border-amber-200',
  reverted: 'bg-red-50 text-red-700 border-red-200',
  unknown: 'bg-gray-50 text-gray-700 border-gray-200',
};

/**
 * A client submission or SSE event can never advance a payment to settled.
 * Settlement requires chain finality plus reconciliation evidence.
 */
export function canTransition(
  from: PaymentState,
  to: PaymentState,
  source: PaymentStateSource,
): boolean {
  if (from === to) return false;
  if (TERMINAL_FAILURE_STATES.includes(from)) return false;
  if (to === 'settled' && source !== 'settlement_reconciliation') return false;
  if (to === 'finalized' && source === 'client_submission') return false;
  if (to === 'indexed' && source === 'client_submission') return false;
  return STATE_ORDER[to] > STATE_ORDER[from];
}

/**
 * Applies a transition only when it is monotonic and backed by a valid source.
 * Returns the original model when the transition is rejected.
 */
export function applyTransition(
  model: PaymentStateModel,
  transition: PaymentStateTransition,
): PaymentStateModel {
  if (!canTransition(model.currentState, transition.state, transition.source)) {
    return model;
  }
  return {
    ...model,
    currentState: transition.state,
    transitions: [...model.transitions, transition],
  };
}

/**
 * Formats exact base units for display only. Never use this for ledger math.
 */
export function formatBaseUnits(
  amountBaseUnits: string,
  decimals: number,
  assetSymbol?: string,
): string {
  const negative = amountBaseUnits.startsWith('-');
  const digits = negative ? amountBaseUnits.slice(1) : amountBaseUnits;
  const padded = digits.padStart(decimals + 1, '0');
  const whole = padded.slice(0, padded.length - decimals);
  const fraction = padded.slice(padded.length - decimals).replace(/0+$/, '');
  const formatted = fraction ? `${whole}.${fraction}` : whole;
  return `${negative ? '-' : ''}${formatted}${assetSymbol ? ` ${assetSymbol}` : ''}`;
}

interface TransactionStatusProps {
  model: PaymentStateModel;
  className?: string;
}

export const TransactionStatus: React.FC<TransactionStatusProps> = ({
  model,
  className = '',
}) => {
  const { currentState, transitions, amountBaseUnits, assetSymbol, decimals } = model;
  const latest = transitions[transitions.length - 1];
  const isFailure = TERMINAL_FAILURE_STATES.includes(currentState);

  return (
    <div className={`rounded-lg border p-4 ${className}`}>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-wide text-gray-500">Payment status</p>
          <span
            className={`mt-1 inline-flex items-center rounded-full border px-2.5 py-0.5 text-sm font-medium ${STATE_STYLES[currentState]}`}
          >
            {STATE_LABELS[currentState]}
          </span>
        </div>
        <div className="text-right">
          <p className="text-xs uppercase tracking-wide text-gray-500">Amount</p>
          <p className="font-mono text-sm text-gray-900">
            {decimals !== undefined
              ? formatBaseUnits(amountBaseUnits, decimals, assetSymbol)
              : `${amountBaseUnits}${assetSymbol ? ` ${assetSymbol}` : ''}`}
          </p>
        </div>
      </div>

      {isFailure && latest?.reason && (
        <p className="mt-3 text-sm text-red-700">{latest.reason}</p>
      )}

      {currentState === 'submitted' && (
        <p className="mt-3 text-xs text-gray-500">
          Submitted to wallet. Awaiting indexer confirmation.
        </p>
      )}

      {currentState === 'indexed' && (
        <p className="mt-3 text-xs text-gray-500">
          Indexed by the backend. Awaiting network finality.
        </p>
      )}

      {currentState === 'finalized' && (
        <p className="mt-3 text-xs text-gray-500">
          Finalized on-chain. Awaiting settlement reconciliation.
        </p>
      )}

      {transitions.length > 0 && (
        <ol className="mt-4 space-y-2 border-t pt-3">
          {transitions.map((transition, index) => (
            <li key={`${transition.state}-${transition.timestamp}-${index}`} className="flex items-start justify-between gap-4 text-xs">
              <div>
                <span className="font-medium text-gray-900">
                  {STATE_LABELS[transition.state]}
                </span>
                <span className="ml-2 text-gray-500">via {transition.source}</span>
                {transition.txHash && (
                  <span className="ml-2 font-mono text-gray-500">
                    {transition.txHash.slice(0, 10)}…
                  </span>
                )}
              </div>
              <time className="whitespace-nowrap text-gray-500" dateTime={transition.timestamp}>
                {new Date(transition.timestamp).toLocaleString()}
              </time>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
};

export default TransactionStatus;

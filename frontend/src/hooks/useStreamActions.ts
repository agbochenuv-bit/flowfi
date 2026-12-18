import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { StreamAction, StreamActionKind } from '../types/stream';

export type PreparedTransactionStatus =
  | 'prepared'
  | 'revalidated'
  | 'submitted'
  | 'rejected';

export interface PreparedTransaction {
  id: string;
  kind: StreamActionKind;
  payload: Record<string, unknown>;
  streamId: string;
  network: string;
  networkPassphrase: string;
  contractId: string;
  simulationVersion: string;
  account: string;
  streamVersion: number;
  preparedAt: number;
  expiresAt: number;
  status: PreparedTransactionStatus;
}

export interface PrepareTransactionInput {
  kind: StreamActionKind;
  payload: Record<string, unknown>;
  streamId: string;
  network: string;
  networkPassphrase: string;
  contractId: string;
  simulationVersion: string;
  account: string;
  streamVersion: number;
  ttlMs?: number;
}

export interface RevalidationContext {
  network: string;
  networkPassphrase: string;
  contractId: string;
  simulationVersion: string;
  account: string;
  streamVersion: number;
  now?: number;
}

export type RevalidationResult =
  | { ok: true; transaction: PreparedTransaction }
  | { ok: false; reason: RevalidationFailureReason; message: string };

export type RevalidationFailureReason =
  | 'expired'
  | 'stale-stream'
  | 'network-mismatch'
  | 'network-passphrase-mismatch'
  | 'contract-mismatch'
  | 'simulation-changed'
  | 'account-mismatch'
  | 'already-submitted';

export const DEFAULT_PREPARED_TTL_MS = 5 * 60 * 1000;

let preparedCounter = 0;

function nextPreparedId(): string {
  preparedCounter += 1;
  return `prepared-${Date.now()}-${preparedCounter}`;
}

export function revalidatePreparedTransaction(
  transaction: PreparedTransaction,
  context: RevalidationContext,
): RevalidationResult {
  const now = context.now ?? Date.now();

  if (transaction.status === 'submitted') {
    return {
      ok: false,
      reason: 'already-submitted',
      message: 'This transaction has already been submitted.',
    };
  }

  if (now >= transaction.expiresAt) {
    return {
      ok: false,
      reason: 'expired',
      message: 'Prepared transaction has expired. Please prepare it again.',
    };
  }

  if (transaction.network !== context.network) {
    return {
      ok: false,
      reason: 'network-mismatch',
      message: 'Active network changed since this transaction was prepared.',
    };
  }

  if (transaction.networkPassphrase !== context.networkPassphrase) {
    return {
      ok: false,
      reason: 'network-passphrase-mismatch',
      message: 'Network passphrase changed since this transaction was prepared.',
    };
  }

  if (transaction.contractId !== context.contractId) {
    return {
      ok: false,
      reason: 'contract-mismatch',
      message: 'Active contract changed since this transaction was prepared.',
    };
  }

  if (transaction.simulationVersion !== context.simulationVersion) {
    return {
      ok: false,
      reason: 'simulation-changed',
      message: 'Transaction simulation changed. Review a fresh simulation before continuing.',
    };
  }

  if (transaction.account !== context.account) {
    return {
      ok: false,
      reason: 'account-mismatch',
      message: 'Active account changed since this transaction was prepared.',
    };
  }

  if (transaction.streamVersion !== context.streamVersion) {
    return {
      ok: false,
      reason: 'stale-stream',
      message: 'Stream state changed since this transaction was prepared.',
    };
  }

  return {
    ok: true,
    transaction: { ...transaction, status: 'revalidated' },
  };
}

export interface UseStreamActionsOptions {
  network: string;
  networkPassphrase: string;
  contractId: string;
  simulationVersion: string;
  account: string | null;
  streamVersion: number;
  submit: (action: StreamAction) => Promise<void>;
  sign: (transaction: PreparedTransaction) => Promise<void>;
}

export function useStreamActions({
  network,
  networkPassphrase,
  contractId,
  simulationVersion,
  account,
  streamVersion,
  submit,
  sign,
}: UseStreamActionsOptions) {
  const [prepared, setPrepared] = useState<PreparedTransaction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const submissionGenerationRef = useRef(0);
  const contextRef = useRef({
    network,
    networkPassphrase,
    contractId,
    simulationVersion,
    account: account ?? '',
    streamVersion,
  });
  const [isSubmitting, setIsSubmitting] = useState(false);

  useLayoutEffect(() => {
    contextRef.current = {
      network,
      networkPassphrase,
      contractId,
      simulationVersion,
      account: account ?? '',
      streamVersion,
    };
  }, [network, networkPassphrase, contractId, simulationVersion, account, streamVersion]);

  // Discard prepared payloads whenever any input that authorized simulation changes.
  useEffect(() => {
    submissionGenerationRef.current += 1;
    setPrepared((current) => {
      if (!current) return current;
      const currentContext = contextRef.current;
      if (
        current.account !== currentContext.account ||
        current.network !== currentContext.network ||
        current.networkPassphrase !== currentContext.networkPassphrase ||
        current.contractId !== currentContext.contractId ||
        current.simulationVersion !== currentContext.simulationVersion ||
        current.streamVersion !== currentContext.streamVersion
      ) {
        return null;
      }
      return current;
    });
  }, [account, network, networkPassphrase, contractId, simulationVersion, streamVersion]);

  useEffect(
    () => () => {
      submissionGenerationRef.current += 1;
    },
    [],
  );

  const prepare = useCallback(
    (input: PrepareTransactionInput): PreparedTransaction => {
      const currentContext = contextRef.current;
      if (
        !input.network.trim() ||
        !input.networkPassphrase.trim() ||
        !input.contractId.trim() ||
        !input.simulationVersion.trim() ||
        !input.account.trim() ||
        input.network !== currentContext.network ||
        input.networkPassphrase !== currentContext.networkPassphrase ||
        input.contractId !== currentContext.contractId ||
        input.simulationVersion !== currentContext.simulationVersion ||
        input.account !== currentContext.account ||
        input.streamVersion !== currentContext.streamVersion
      ) {
        throw new Error('Transaction context changed. Run a fresh simulation before preparing.');
      }

      submissionGenerationRef.current += 1;
      const preparedAt = Date.now();
      const transaction: PreparedTransaction = {
        id: nextPreparedId(),
        kind: input.kind,
        payload: input.payload,
        streamId: input.streamId,
        network: input.network,
        networkPassphrase: input.networkPassphrase,
        contractId: input.contractId,
        simulationVersion: input.simulationVersion,
        account: input.account,
        streamVersion: input.streamVersion,
        preparedAt,
        expiresAt: preparedAt + (input.ttlMs ?? DEFAULT_PREPARED_TTL_MS),
        status: 'prepared',
      };
      setError(null);
      setPrepared(transaction);
      return transaction;
    },
    [],
  );

  const discard = useCallback(() => {
    submissionGenerationRef.current += 1;
    setPrepared(null);
    setError(null);
  }, []);

  const submitPrepared = useCallback(async () => {
    if (!prepared) {
      setError('No prepared transaction to submit.');
      return;
    }
    if (submittingRef.current) {
      setError('A submission is already in progress.');
      return;
    }

    const submissionGeneration = ++submissionGenerationRef.current;
    const result = revalidatePreparedTransaction(prepared, contextRef.current);

    if (!result.ok) {
      setError(result.message);
      setPrepared((current) =>
        current && current.id === prepared.id
          ? { ...current, status: 'rejected' }
          : current,
      );
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);
    setError(null);
    setPrepared(result.transaction);

    try {
      await sign(result.transaction);
      if (submissionGeneration !== submissionGenerationRef.current) return;

      const postApproval = revalidatePreparedTransaction(
        result.transaction,
        contextRef.current,
      );
      if (!postApproval.ok) {
        setError(postApproval.message);
        setPrepared((current) =>
          current?.id === result.transaction.id ? null : current,
        );
        return;
      }

      await submit({
        kind: postApproval.transaction.kind,
        payload: postApproval.transaction.payload,
        streamId: postApproval.transaction.streamId,
      } as StreamAction);
      setPrepared((current) =>
        current &&
        current.id === result.transaction.id &&
        submissionGeneration === submissionGenerationRef.current
          ? { ...current, status: 'submitted' }
          : current,
      );
    } catch (err) {
      if (submissionGeneration === submissionGenerationRef.current) {
        setError(err instanceof Error ? err.message : 'Submission failed.');
      }
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  }, [prepared, sign, submit]);

  return {
    prepared,
    error,
    isSubmitting,
    prepare,
    discard,
    submitPrepared,
  };
}

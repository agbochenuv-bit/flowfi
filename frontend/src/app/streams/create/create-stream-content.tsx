"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useWallet } from "@/context/wallet-context";
import { useNetwork } from "@/context/NetworkContext";
import { useTokenMetadata, getTokenDecimals } from "@/hooks/useTokenMetadata";
import { logger } from "@/lib/logger";
import { getNetworkConfig, type NetworkId } from "@/lib/stellar-config";
import { fingerprintContextScope } from "@/lib/context-scope";
import {
  createStream,
  getTokenAddress,
  toBaseUnits,
  toDurationSeconds,
  toSorobanErrorMessage,
} from "@/lib/soroban";
import { validateRecipient } from "@/lib/stream-validation";

const STORAGE_KEY_PREFIX = "flowfi.create-stream.draft.v1";
const LEGACY_STORAGE_KEY = STORAGE_KEY_PREFIX;
const MAX_DRAFT_AGE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DURATION = "30";

type DurationUnit = "days" | "weeks" | "months";

interface StreamDraft {
  recipient: string;
  token: string;
  amount: string;
  duration: string;
  durationUnit: DurationUnit;
  ownerWallet: string | null;
  network: NetworkId;
  scopeId: string;
  savedAt: number;
}

interface ReviewContext {
  wallet: string;
  network: NetworkId;
  tokenAddress: string;
  recipient: string;
  token: string;
  amount: string;
  duration: string;
  durationUnit: DurationUnit;
  decimals: number;
}

function isNonEmptyDraft(draft: Pick<StreamDraft, "recipient" | "amount">): boolean {
  return Boolean(draft.recipient.trim() || draft.amount.trim());
}

export default function CreateStreamContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { session, organization, authToken, isHydrated: walletHydrated } = useWallet();
  const { networkId: network, isHydrated: networkHydrated } = useNetwork();
  const { data: tokens = [] } = useTokenMetadata();
  const [recipient, setRecipient] = useState("");
  const [token, setToken] = useState("XLM");
  const [amount, setAmount] = useState("");
  const [duration, setDuration] = useState(DEFAULT_DURATION);
  const [durationUnit, setDurationUnit] = useState<DurationUnit>("days");
  const [hydratedDraft, setHydratedDraft] = useState(false);
  const [draftScope, setDraftScope] = useState<string | null>(null);
  const [draftRestored, setDraftRestored] = useState(false);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reviewContext, setReviewContext] = useState<ReviewContext | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [createdTxHash, setCreatedTxHash] = useState<string | null>(null);
  const contextHydrated = walletHydrated && networkHydrated;
  const currentDraftScope = JSON.stringify([
    session?.publicKey ?? null,
    organization ?? null,
    network,
    authToken ? fingerprintContextScope(authToken) : null,
  ]);
  const currentDraftScopeId = fingerprintContextScope(currentDraftScope);
  const draftStorageKey = `${STORAGE_KEY_PREFIX}:${currentDraftScopeId}`;

  const decimals = getTokenDecimals(token, tokens);
  const tokenAddress = useMemo(() => {
    try {
      return getTokenAddress(token);
    } catch {
      return null;
    }
  }, [token]);

  useEffect(() => {
    if (!contextHydrated) {
      setHydratedDraft(false);
      return;
    }

    let restored = false;
    setHydratedDraft(false);
    setDraftScope(null);
    setRecipient("");
    setToken("XLM");
    setAmount("");
    setDuration(DEFAULT_DURATION);
    setDurationUnit("days");
    setDraftRestored(false);
    try {
      sessionStorage.removeItem(LEGACY_STORAGE_KEY);
      const raw = sessionStorage.getItem(draftStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StreamDraft>;
        const savedAt = parsed.savedAt;
        const ownerWallet = parsed.ownerWallet;
        const boundToCurrentContext =
          (ownerWallet === session?.publicKey ||
            ((ownerWallet === null || ownerWallet === undefined) && !session)) &&
          (parsed.network === network || (parsed.network === undefined && !session));
        const valid =
          typeof parsed.recipient === "string" &&
          typeof parsed.token === "string" &&
          typeof parsed.amount === "string" &&
          typeof parsed.duration === "string" &&
          parsed.scopeId === currentDraftScopeId &&
          (parsed.durationUnit === undefined ||
            parsed.durationUnit === "days" ||
            parsed.durationUnit === "weeks" ||
            parsed.durationUnit === "months") &&
          typeof savedAt === "number" &&
          Number.isFinite(savedAt) &&
          Date.now() - savedAt <= MAX_DRAFT_AGE_MS &&
          savedAt <= Date.now() &&
          boundToCurrentContext;

        if (valid) {
          const draft = parsed as StreamDraft;
          if (isNonEmptyDraft(draft)) {
            setRecipient(draft.recipient);
            setToken(draft.token);
            setAmount(draft.amount);
            setDuration(draft.duration);
            setDurationUnit(draft.durationUnit ?? "days");
            setDraftRestored(true);
            restored = true;
          }
        } else {
          sessionStorage.removeItem(draftStorageKey);
        }
      }
    } catch (storageError) {
      logger.warn("Unable to restore the stream creation draft:", storageError);
      setStorageWarning("The saved draft could not be read and was discarded.");
      try {
        sessionStorage.removeItem(draftStorageKey);
      } catch (removeError) {
        logger.warn("Unable to remove the unreadable stream creation draft:", removeError);
      }
    } finally {
      if (!restored) {
        const queryRecipient = searchParams.get("recipient");
        if (queryRecipient) setRecipient(queryRecipient);
      }
      setHydratedDraft(true);
      setDraftScope(currentDraftScope);
    }
  }, [contextHydrated, currentDraftScope, currentDraftScopeId, draftStorageKey, network, searchParams, session?.publicKey]);

  useEffect(() => {
    if (!hydratedDraft || draftScope !== currentDraftScope || createdTxHash) return;
    const draft: StreamDraft = {
      recipient,
      token,
      amount,
      duration,
      durationUnit,
      ownerWallet: session?.publicKey ?? null,
      network,
      scopeId: currentDraftScopeId,
      savedAt: Date.now(),
    };
    if (!isNonEmptyDraft(draft)) return;

    const timeout = window.setTimeout(() => {
      try {
        sessionStorage.setItem(draftStorageKey, JSON.stringify(draft));
        setStorageWarning(null);
      } catch (storageError) {
        logger.warn("Unable to save the stream creation draft:", storageError);
        setStorageWarning("Draft saving is unavailable in this browser session.");
      }
    }, 500);
    return () => window.clearTimeout(timeout);
  }, [amount, createdTxHash, currentDraftScope, currentDraftScopeId, draftScope, draftStorageKey, duration, durationUnit, hydratedDraft, network, recipient, session?.publicKey, token]);

  useEffect(() => {
    if (
      reviewContext &&
      (reviewContext.wallet !== session?.publicKey || reviewContext.network !== network)
    ) {
      setReviewContext(null);
      setError("Your wallet or network changed. Review the stream again before continuing.");
    }
  }, [network, reviewContext, session?.publicKey]);

  const discardDraft = useCallback(() => {
    try {
      sessionStorage.removeItem(draftStorageKey);
    } catch (storageError) {
      logger.warn("Unable to discard the stream creation draft:", storageError);
      setStorageWarning("The saved draft could not be removed from this browser session.");
    }
    setRecipient("");
    setToken("XLM");
    setAmount("");
    setDuration(DEFAULT_DURATION);
    setDurationUnit("days");
    setDraftRestored(false);
    setError(null);
    setReviewContext(null);
  }, [draftStorageKey]);

  const openReview = () => {
    setError(null);
    if (!session) {
      setError("Connect your wallet before continuing.");
      return;
    }
    if (!validateRecipient(recipient)) {
      setError("Enter a valid Stellar recipient public key.");
      return;
    }
    if (!tokenAddress) {
      setError("Select a supported token.");
      return;
    }
    try {
      if (!amount.trim()) throw new Error("Enter a total amount greater than zero.");
      toBaseUnits(amount, decimals);
      toDurationSeconds(duration, durationUnit);
      setReviewContext({
        wallet: session.publicKey,
        network,
        tokenAddress,
        recipient: recipient.trim(),
        token,
        amount,
        duration,
        durationUnit,
        decimals,
      });
    } catch (validationError) {
      setError(validationError instanceof Error ? validationError.message : "Check the amount and duration.");
    }
  };

  const confirmCreate = async () => {
    if (!session || !reviewContext) {
      setError("The wallet session changed. Review the stream before confirming.");
      setReviewContext(null);
      return;
    }
    if (
      session.publicKey !== reviewContext.wallet ||
      network !== reviewContext.network ||
      getTokenAddress(token) !== reviewContext.tokenAddress ||
      recipient.trim() !== reviewContext.recipient ||
      token !== reviewContext.token ||
      amount !== reviewContext.amount ||
      duration !== reviewContext.duration ||
      durationUnit !== reviewContext.durationUnit ||
      decimals !== reviewContext.decimals
    ) {
      setError("The wallet, network, or token changed. Review the stream again.");
      setReviewContext(null);
      return;
    }

    const expectedPassphrase = getNetworkConfig(network).passphrase.toLowerCase();
    const walletNetwork = session.network.toLowerCase();
    if (
      walletNetwork !== expectedPassphrase &&
      !walletNetwork.includes(network) &&
      !(network === "testnet" && walletNetwork.includes("test"))
    ) {
      setError("Your wallet is connected to a different network. Switch networks and review again.");
      setReviewContext(null);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const result = await createStream(session, {
        recipient: recipient.trim(),
        tokenAddress: reviewContext.tokenAddress,
        amount: toBaseUnits(amount, decimals),
        durationSeconds: toDurationSeconds(duration, durationUnit),
      });
      try {
        sessionStorage.removeItem(draftStorageKey);
      } catch (storageError) {
        logger.warn("Unable to clear the completed stream creation draft:", storageError);
      }
      setDraftRestored(false);
      setCreatedTxHash(result.txHash);
      setReviewContext(null);
    } catch (createError) {
      setError(toSorobanErrorMessage(createError));
    } finally {
      setSubmitting(false);
    }
  };

  if (draftScope !== currentDraftScope) {
    return (
      <main className="mx-auto max-w-2xl p-6 text-white" role="status">
        Loading this wallet and network&apos;s saved draft…
      </main>
    );
  }

  if (createdTxHash) {
    return (
      <main className="mx-auto max-w-2xl p-6 text-white">
        <section className="glass-card space-y-4 p-6" aria-live="polite">
          <h1 className="text-2xl font-semibold">Stream submitted</h1>
          <p>Your wallet submitted the transaction. Confirmation and indexing may take a moment.</p>
          <p className="break-all font-mono text-sm text-slate-400">{createdTxHash}</p>
          <button type="button" onClick={() => router.push("/dashboard")} className="rounded-lg bg-accent px-4 py-2 font-semibold">
            Go to dashboard
          </button>
        </section>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-2xl p-6 text-white">
      <section className="glass-card space-y-6 p-6">
        <header>
          <h1 className="text-2xl font-semibold">Create a payment stream</h1>
          <p className="mt-2 text-sm text-slate-400">
            Your unsigned form draft is stored in this tab for up to 24 hours. Signed transactions and wallet secrets are never saved.
          </p>
        </header>

        {draftRestored && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-400/30 bg-amber-400/10 p-3 text-sm" role="status">
            <span>Resumed a saved draft. Review current wallet and token details before submitting.</span>
            <button type="button" onClick={discardDraft} className="underline">Discard Draft</button>
          </div>
        )}
        {storageWarning && <p role="status" className="text-sm text-amber-300">{storageWarning}</p>}
        {error && <p role="alert" className="text-sm text-red-400">{error}</p>}

        <div className="space-y-4">
          <div>
            <label htmlFor="recipient" className="mb-2 block text-sm font-medium">Recipient</label>
            <input id="recipient" value={recipient} onChange={(event) => { setRecipient(event.target.value); setReviewContext(null); }} autoComplete="off" spellCheck={false} className="w-full rounded-lg border border-white/10 bg-black/40 px-4 py-3" />
          </div>
          <div>
            <label htmlFor="token" className="mb-2 block text-sm font-medium">Token</label>
            <select id="token" value={token} onChange={(event) => { setToken(event.target.value); setReviewContext(null); }} className="w-full rounded-lg border border-white/10 bg-black/40 px-4 py-3">
              <option value="XLM">XLM</option>
              <option value="USDC">USDC</option>
              <option value="EURC">EURC</option>
            </select>
          </div>
          <div>
            <label htmlFor="amount" className="mb-2 block text-sm font-medium">Total amount</label>
            <input id="amount" inputMode="decimal" value={amount} onChange={(event) => { setAmount(event.target.value); setReviewContext(null); }} className="w-full rounded-lg border border-white/10 bg-black/40 px-4 py-3" />
          </div>
          <div>
            <label htmlFor="duration" className="mb-2 block text-sm font-medium">Duration</label>
            <div className="flex gap-3">
              <input id="duration" type="number" min="1" value={duration} onChange={(event) => { setDuration(event.target.value); setReviewContext(null); }} className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/40 px-4 py-3" />
              <select aria-label="Duration unit" value={durationUnit} onChange={(event) => { setDurationUnit(event.target.value as DurationUnit); setReviewContext(null); }} className="rounded-lg border border-white/10 bg-black/40 px-4 py-3">
                <option value="days">Days</option>
                <option value="weeks">Weeks</option>
                <option value="months">Months</option>
              </select>
            </div>
          </div>
        </div>

        {!reviewContext ? (
          <button type="button" onClick={openReview} disabled={!hydratedDraft} className="rounded-lg bg-accent px-4 py-3 font-semibold disabled:opacity-50">
            Review stream
          </button>
        ) : (
          <section className="space-y-4 rounded-lg border border-white/10 bg-black/30 p-4" aria-label="Review stream before wallet confirmation">
            <h2 className="text-lg font-semibold">Review before confirming in your wallet</h2>
            <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
              <dt className="text-slate-400">Recipient</dt><dd className="break-all font-mono">{recipient.trim()}</dd>
              <dt className="text-slate-400">Amount</dt><dd>{amount} {token}</dd>
              <dt className="text-slate-400">Duration</dt><dd>{duration} {durationUnit}</dd>
              <dt className="text-slate-400">Network</dt><dd>{getNetworkConfig(reviewContext.network).name}</dd>
              <dt className="text-slate-400">Token contract</dt><dd className="break-all font-mono">{reviewContext.tokenAddress}</dd>
              <dt className="text-slate-400">Wallet</dt><dd className="break-all font-mono">{reviewContext.wallet}</dd>
            </dl>
            <p className="text-xs text-slate-400">The amount used for the transaction is converted to exact base units; displayed text is not used as a rounded transaction amount.</p>
            <div className="flex flex-wrap gap-3">
              <button type="button" onClick={() => setReviewContext(null)} disabled={submitting} className="rounded-lg border border-white/20 px-4 py-2">Back to edit</button>
              <button type="button" onClick={() => void confirmCreate()} disabled={submitting} className="rounded-lg bg-accent px-4 py-2 font-semibold disabled:opacity-50">{submitting ? "Waiting for wallet…" : "Confirm in wallet"}</button>
            </div>
          </section>
        )}
      </section>
    </main>
  );
}
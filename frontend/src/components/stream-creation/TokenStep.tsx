"use client";
import React, { useEffect, useRef, useState } from "react";

export type AssetVerificationStatus =
  | "configured"
  | "verified"
  | "deprecated"
  | "unverified"
  | "unknown"
  | "stale"
  | "quarantined"
  | "blocked";

export interface TokenAssetMetadata {
  /** Raw on-chain identifier (e.g. issuer:asset or contract address). Always displayed. */
  id: string;
  name?: string;
  symbol?: string;
  description?: string;
  /** Where the metadata came from, e.g. "asset-list", "issuer-toml", "user-input". */
  provenance?: string | {
    source?: string;
    trustLevel?: string;
    fetchedAt?: string | null;
    staleAt?: string | null;
    stale?: boolean;
    malformed?: boolean;
  };
  /** Network-specific contract / issuer address. */
  address?: string;
  network?: string;
  verification?: AssetVerificationStatus;
  /** Source-provided metadata timestamps. */
  updatedAt?: string;
  staleAt?: string;
  /** Reason supplied by the API when an asset is blocked. */
  blockedReason?: string;
}

interface TokenStepProps {
  value: string;
  onChange: (value: string) => void;
  error?: string;
  /** Assets resolved from the API. Falls back to the built-in list when omitted. */
  assets?: TokenAssetMetadata[];
  /** Lets the owning workflow invalidate its review when asset identity changes. */
  onReviewChange: (reviewed: boolean, identity: string | null) => void;
}

const DEFAULT_TOKENS: TokenAssetMetadata[] = [
  {
    id: "USDC",
    name: "USDC",
    symbol: "USDC",
    description: "USD Coin",
    provenance: "asset-list",
    verification: "unknown",
  },
  {
    id: "XLM",
    name: "Stellar Lumens",
    symbol: "XLM",
    description: "Native Stellar token",
    provenance: "asset-list",
    verification: "configured",
  },
  {
    id: "EURC",
    name: "EURC",
    symbol: "EURC",
    description: "Euro Coin",
    provenance: "asset-list",
    verification: "unknown",
  },
];

const STATUS_STYLES: Record<AssetVerificationStatus, string> = {
  configured: "bg-sky-500/15 text-sky-300 border-sky-500/40",
  verified: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
  deprecated: "bg-amber-500/15 text-amber-300 border-amber-500/40",
  unverified: "bg-slate-500/15 text-slate-300 border-slate-500/40",
  unknown: "bg-slate-500/15 text-slate-300 border-slate-500/40",
  stale: "bg-amber-500/15 text-amber-300 border-amber-500/40",
  quarantined: "bg-red-500/15 text-red-300 border-red-500/40",
  blocked: "bg-red-500/15 text-red-300 border-red-500/40",
};

const STATUS_LABELS: Record<AssetVerificationStatus, string> = {
  configured: "Configured",
  verified: "Verified",
  deprecated: "Deprecated",
  unverified: "Unverified",
  unknown: "Unknown",
  stale: "Stale",
  quarantined: "Quarantined",
  blocked: "Blocked",
};

function assetIdentity(asset: TokenAssetMetadata): string {
  return `${asset.network ?? "unknown"}:${asset.address ?? asset.id}`;
}

function assetStatus(asset: TokenAssetMetadata): AssetVerificationStatus {
  if (asset.verification === "blocked" || asset.verification === "quarantined") {
    return asset.verification;
  }
  if (asset.provenance && typeof asset.provenance === "object") {
    if (asset.provenance.malformed) return "quarantined";
  }
  if (isStale(asset)) return "stale";
  if (typeof asset.provenance === "object" && asset.provenance.trustLevel === "verified") {
    return "verified";
  }
  return asset.verification ?? "unknown";
}

function isStale(asset: TokenAssetMetadata): boolean {
  if (asset.verification === "stale") return true;
  if (typeof asset.provenance === "object" && asset.provenance.stale) return true;
  const staleAt =
    asset.staleAt ??
    (typeof asset.provenance === "object" ? asset.provenance.staleAt ?? undefined : undefined);
  if (!staleAt) return false;
  const staleTimestamp = Date.parse(staleAt);
  return Number.isNaN(staleTimestamp) || staleTimestamp <= Date.now();
}

function isBlocked(asset: TokenAssetMetadata): boolean {
  const status = assetStatus(asset);
  return status === "blocked" || status === "quarantined";
}

function getProvenanceSource(asset: TokenAssetMetadata): string | undefined {
  if (typeof asset.provenance === "string") return asset.provenance;
  return asset.provenance?.source;
}

function getMetadataUpdatedAt(asset: TokenAssetMetadata): string | undefined {
  if (asset.updatedAt) return asset.updatedAt;
  if (typeof asset.provenance === "object") {
    return asset.provenance.fetchedAt ?? undefined;
  }
  return undefined;
}

export const TokenStep: React.FC<TokenStepProps> = ({
  value,
  onChange,
  error,
  assets,
  onReviewChange,
}) => {
  const tokens = assets && assets.length > 0 ? assets : DEFAULT_TOKENS;
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [reviewedIdentity, setReviewedIdentity] = useState<string | null>(null);
  const onReviewChangeRef = useRef(onReviewChange);

  useEffect(() => {
    onReviewChangeRef.current = onReviewChange;
  }, [onReviewChange]);

  const selectedId = pendingId ?? value;
  const selectedAsset = tokens.find((token) => token.id === selectedId);
  const selectedIdentity = selectedAsset ? assetIdentity(selectedAsset) : null;
  const selectedBlocked = selectedAsset ? isBlocked(selectedAsset) : false;
  const hasReviewedSelection =
    selectedIdentity !== null && reviewedIdentity === selectedIdentity;

  useEffect(() => {
    onReviewChangeRef.current(false, selectedIdentity);
  }, [selectedIdentity]);

  return (
    <div className="space-y-4">
      <div>
        <h3 id="token-group-label" className="text-xl font-semibold mb-2">Select Token</h3>
        <p className="text-sm text-slate-400 mb-4">
          Choose the token you want to stream to the recipient.
        </p>
      </div>

      <div 
        className="grid grid-cols-1 md:grid-cols-3 gap-4"
        role="radiogroup"
        aria-labelledby="token-group-label"
        aria-describedby={error ? "token-error" : undefined}
      >
        {tokens.map((token) => {
          const isSelected = selectedId === token.id;
          const blocked = isBlocked(token);
          const status = assetStatus(token);
          const identity = assetIdentity(token);
          const source = getProvenanceSource(token);
          const updatedAt = getMetadataUpdatedAt(token);
          return (
            <button
              key={identity}
              type="button"
              role="radio"
              aria-checked={isSelected}
              aria-disabled={blocked || undefined}
              disabled={blocked}
              tabIndex={isSelected ? 0 : -1}
              data-token-id={token.id}
              data-asset-identity={identity}
              data-verification={status}
              onKeyDown={(event) => {
                const direction = ["ArrowRight", "ArrowDown"].includes(event.key)
                  ? 1
                  : ["ArrowLeft", "ArrowUp"].includes(event.key)
                    ? -1
                    : event.key === "Home"
                      ? -tokens.length
                      : event.key === "End"
                        ? tokens.length
                        : 0;
                if (!direction) return;
                event.preventDefault();
                const options = Array.from(
                  event.currentTarget.closest('[role="radiogroup"]')?.querySelectorAll<HTMLButtonElement>('[role="radio"]:not([disabled])') ?? [],
                );
                const currentIndex = options.indexOf(event.currentTarget);
                const nextIndex = direction === tokens.length
                  ? options.length - 1
                  : direction === -tokens.length
                    ? 0
                    : (currentIndex + direction + options.length) % options.length;
                const nextOption = options[nextIndex];
                if (nextOption) {
                  nextOption.focus();
                  setPendingId(nextOption.dataset.tokenId ?? "");
                }
              }}
              onClick={() => {
                if (blocked) return;
                setPendingId(token.id);
                setReviewedIdentity(null);
                if (assetIdentity(token) !== selectedIdentity) onChange("");
              }}
              className={`p-4 rounded-lg border-2 transition-all text-left ${
                blocked
                  ? "border-red-500/40 bg-red-500/5 opacity-70 cursor-not-allowed"
                  : isSelected
                    ? "border-accent bg-accent/10 shadow-lg shadow-accent/10"
                    : "border-glass-border bg-glass hover:border-glass-highlight"
              }`}
            >
              <div className="flex items-center justify-between mb-2">
                <span className="font-semibold text-lg">
                  {token.symbol ?? token.id}
                </span>
                {isSelected && !blocked && (
                  <svg
                    className="w-5 h-5 text-accent"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M5 13l4 4L19 7"
                    />
                  </svg>
                )}
              </div>
              <p className="text-sm text-slate-400">
                {token.name ?? "Unknown asset"}
              </p>
              {token.description && (
                <p className="text-xs text-slate-500 mt-1">{token.description}</p>
              )}

              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span
                  className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLES[status]}`}
                  data-testid={`token-status-${token.id}`}
                >
                  {STATUS_LABELS[status]}
                </span>
                {source && (
                  <span
                    className="inline-flex items-center rounded-full border border-glass-border px-2 py-0.5 text-[11px] text-slate-400"
                    data-testid={`token-provenance-${token.id}`}
                  >
                    Source: {source}
                  </span>
                )}
              </div>

              <dl className="mt-2 space-y-0.5 text-[11px] text-slate-500">
                <div className="flex gap-1">
                  <dt className="shrink-0">Asset ID:</dt>
                  <dd
                    className="font-mono break-all"
                    data-testid={`token-raw-id-${token.id}`}
                  >
                    {token.id}
                  </dd>
                </div>
                <div className="flex gap-1">
                  <dt className="shrink-0">
                    {token.network ? `${token.network} contract:` : "Contract:"}
                  </dt>
                  <dd
                    className="font-mono break-all"
                    data-testid={`token-address-${token.id}`}
                  >
                    {token.address ?? token.id}
                  </dd>
                </div>
                {updatedAt && (
                  <div className="flex gap-1">
                    <dt className="shrink-0">Metadata refreshed:</dt>
                    <dd>
                      <time dateTime={updatedAt}>{updatedAt}</time>
                    </dd>
                  </div>
                )}
              </dl>

              {blocked && (
                <p
                  className="mt-2 text-xs text-red-300"
                  role="note"
                  data-testid={`token-blocked-reason-${token.id}`}
                >
                  {token.blockedReason ??
                    (token.verification === "quarantined"
                      ? "This asset is quarantined and cannot be streamed."
                      : "This asset is blocked and cannot be streamed.")}
                </p>
              )}
            </button>
          );
        })}
      </div>

      {selectedBlocked && (
        <p
          id="token-blocked-error"
          className="mt-2 text-sm text-red-400"
          role="alert"
        >
          The selected asset is blocked. Choose a different token to continue.
        </p>
      )}

      {selectedAsset && !selectedBlocked && (
        <label className="flex items-start gap-2 text-sm text-slate-300">
          <input
            type="checkbox"
            checked={hasReviewedSelection}
            onChange={(event) => {
              const reviewed = event.currentTarget.checked;
              setReviewedIdentity(reviewed ? selectedIdentity : null);
              onReviewChange(reviewed, selectedIdentity);
              onChange(reviewed ? selectedId : "");
              if (reviewed) setPendingId(null);
            }}
            aria-describedby="token-review-details"
          />
          <span id="token-review-details">
            I reviewed this asset&apos;s network, contract address, and verification details.
          </span>
        </label>
      )}

      {error && (
        <p
          id="token-error"
          className="mt-2 text-sm text-red-400 flex items-center gap-1"
          role="alert"
        >
          <svg
            className="w-4 h-4"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
            />
          </svg>
          {error}
        </p>
      )}
    </div>
  );
};

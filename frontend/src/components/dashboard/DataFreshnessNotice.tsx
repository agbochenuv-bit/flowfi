"use client";

import type { FinancialDataFreshness } from "@/lib/financial-freshness";
import {
  formatFreshnessTimestamp,
  isFinancialDataStale,
} from "@/lib/financial-freshness";

interface DataFreshnessNoticeProps {
  freshness?: FinancialDataFreshness | null;
  refreshing?: boolean;
  onRefresh?: () => void;
}

export function DataFreshnessNotice({
  freshness,
  refreshing = false,
  onRefresh,
}: DataFreshnessNoticeProps) {
  const stale = isFinancialDataStale(freshness);
  const observedAt = freshness?.indexedAt ?? freshness?.evaluatedAt ?? null;

  return (
    <div
      className={`mt-4 rounded-lg border p-3 text-xs ${
        stale
          ? "border-amber-500/30 bg-amber-500/10 text-amber-100"
          : "border-emerald-500/20 bg-emerald-500/5 text-slate-300"
      }`}
      role="status"
      aria-live="polite"
    >
      <p className="font-semibold">
        {stale ? "Source data may be stale" : "Source data is fresh"}
      </p>
      <p className="mt-1">
        Each displayed value is derived from {freshness?.source ?? "an unknown source"} data
        observed at {formatFreshnessTimestamp(observedAt)}. This projection is not a fresh
        transaction simulation.
      </p>
      {freshness?.verifiedCheckpointLedger !== null &&
        freshness?.verifiedCheckpointLedger !== undefined && (
          <p className="mt-1">
            Verified checkpoint: ledger {freshness.verifiedCheckpointLedger}
            {freshness.indexedLedger !== null &&
              freshness.indexedLedger !== freshness.verifiedCheckpointLedger &&
              ` · indexed ledger ${freshness.indexedLedger}`}
            {` · ${freshness.finality.replace(/_/g, " ")}`}
          </p>
        )}
      {onRefresh && (
        <button
          type="button"
          className="mt-2 rounded border border-current/30 px-2 py-1 font-medium disabled:opacity-60"
          onClick={onRefresh}
          disabled={refreshing}
        >
          {refreshing ? "Refreshing…" : "Refresh source data"}
        </button>
      )}
    </div>
  );
}

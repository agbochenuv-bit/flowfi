export type FinancialFreshnessState = "fresh" | "stale" | "degraded" | "unknown";

export interface FinancialDataFreshness {
  source: string;
  freshness: FinancialFreshnessState;
  stale: boolean;
  indexedAt: string | null;
  evaluatedAt: string;
  indexedLedger: number | null;
  verifiedCheckpointLedger: number | null;
  finality: string;
  staleThresholdSeconds?: number;
}

export function isFinancialDataStale(
  freshness: FinancialDataFreshness | null | undefined,
): boolean {
  if (!freshness || freshness.stale || freshness.freshness !== "fresh") return true;

  const observedAt =
    freshness.indexedAt ??
    (freshness.source === "chain" ? freshness.evaluatedAt : null);
  if (!observedAt) return true;
  const observedAtMs = new Date(observedAt).getTime();
  if (!Number.isFinite(observedAtMs)) return true;

  return (
    Date.now() - observedAtMs >
    (freshness.staleThresholdSeconds ?? 30) * 1000
  );
}

export function formatFreshnessTimestamp(value: string | null | undefined): string {
  if (!value) return "Unknown";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleString();
}

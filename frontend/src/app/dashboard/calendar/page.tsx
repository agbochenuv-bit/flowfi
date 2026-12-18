"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import { ArrowLeft, Calendar as CalendarIcon, Filter } from "lucide-react";
import { useWallet } from "@/context/wallet-context";
import { getApiBaseUrl } from "@/lib/api/_shared";
import { logger } from "@/lib/logger";
import { CalendarView } from "@/components/dashboard/CalendarView";
import { CashflowChart } from "@/components/dashboard/CashflowChart";
import type { FinancialDataFreshness, FinancialFreshnessState } from "@/lib/financial-freshness";

interface Stream {
  id: string;
  streamId: number;
  sender: string;
  recipient: string;
  tokenSymbol: string;
  ratePerSecond: number;
  depositedAmount: string;
  withdrawnAmount: string;
  startTime: number;
  endTime?: number;
  isActive: boolean;
  isPaused?: boolean;
  status: string;
}

const API_BASE_URL = `${getApiBaseUrl()}/v1`;

function parseFreshness(value: unknown): FinancialDataFreshness | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const states: FinancialFreshnessState[] = ["fresh", "stale", "degraded", "unknown"];
  if (
    typeof record.source !== "string" ||
    !states.includes(record.freshness as FinancialFreshnessState) ||
    typeof record.stale !== "boolean" ||
    typeof record.evaluatedAt !== "string" ||
    typeof record.finality !== "string"
  ) {
    return null;
  }
  return {
    source: record.source,
    freshness: record.freshness as FinancialFreshnessState,
    stale: record.stale,
    indexedAt: typeof record.indexedAt === "string" ? record.indexedAt : null,
    evaluatedAt: record.evaluatedAt,
    indexedLedger: typeof record.indexedLedger === "number" ? record.indexedLedger : null,
    verifiedCheckpointLedger:
      typeof record.verifiedCheckpointLedger === "number"
        ? record.verifiedCheckpointLedger
        : null,
    finality: record.finality,
    staleThresholdSeconds:
      typeof record.staleThresholdSeconds === "number"
        ? record.staleThresholdSeconds
        : undefined,
  };
}

export default function DashboardCalendarPage() {
  const { session, isHydrated } = useWallet();
  const publicKey = session?.publicKey;
  const [streams, setStreams] = useState<Stream[]>([]);
  const [freshness, setFreshness] = useState<FinancialDataFreshness | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const activeRequest = useRef<AbortController | null>(null);

  // Filters
  const [selectedToken, setSelectedToken] = useState("all");
  const [direction, setDirection] = useState<"all" | "incoming" | "outgoing">("all");
  const [projectionDays, setProjectionDays] = useState<7 | 30 | 90>(30);

  const loadStreams = useCallback(async () => {
    activeRequest.current?.abort();
    if (!publicKey) {
      setStreams([]);
      setFreshness(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    activeRequest.current = controller;
    setLoading(true);
    setError(null);

    try {
      const response = await fetch(
        `${API_BASE_URL}/streams?user=${encodeURIComponent(publicKey)}`,
        { signal: controller.signal },
      );
      if (!response.ok) throw new Error("Failed to fetch streams");

      const data: unknown = await response.json();
      const payload =
        data && typeof data === "object" && !Array.isArray(data)
          ? (data as Record<string, unknown>)
          : null;
      const streamList = Array.isArray(data)
        ? data
        : Array.isArray(payload?.data)
          ? payload.data
          : [];

      const mappedStreams: Stream[] = streamList.map((value: unknown) => {
        const stream = value as Record<string, unknown>;
        return {
          id: String(stream.id ?? ""),
          streamId: Number(stream.streamId) || 0,
          sender: String(stream.sender ?? ""),
          recipient: String(stream.recipient ?? ""),
          tokenSymbol: String(stream.tokenSymbol ?? "USDC"),
          ratePerSecond: Number(stream.ratePerSecond) || 0,
          depositedAmount: String(stream.depositedAmount ?? "0"),
          withdrawnAmount: String(stream.withdrawnAmount ?? "0"),
          startTime: Number(stream.startTime) || 0,
          endTime: typeof stream.endTime === "number" ? stream.endTime : undefined,
          isActive: stream.isActive === true,
          isPaused: stream.isPaused === true,
          status: String(stream.status ?? "unknown"),
        };
      });

      setStreams(mappedStreams);
      setFreshness(parseFreshness(payload?.freshness));
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      logger.error("Failed to fetch streams:", err);
      setError(err instanceof Error ? err.message : "Failed to load streams");
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        setLoading(false);
      }
    }
  }, [publicKey]);

  useEffect(() => {
    if (!isHydrated) return;
    const timer = window.setTimeout(() => void loadStreams(), 0);
    return () => {
      window.clearTimeout(timer);
      activeRequest.current?.abort();
    };
  }, [isHydrated, loadStreams]);

  // Get unique tokens from streams
  const uniqueTokens = React.useMemo(() => {
    const tokens = new Set(streams.map((s) => s.tokenSymbol));
    return ["all", ...Array.from(tokens)];
  }, [streams]);

  if (!isHydrated) {
    return (
      <main className="min-h-screen p-4 md:p-8 bg-gradient-to-br from-zinc-950 via-zinc-900 to-black">
        <div className="max-w-6xl mx-auto space-y-6">
          <div className="flex items-center gap-4">
            <div className="h-9 w-9 rounded-lg bg-slate-800/60 animate-pulse" />
            <div className="space-y-2">
              <div className="h-3 w-24 rounded-full bg-slate-800/60 animate-pulse" />
              <div className="h-6 w-40 rounded-md bg-slate-800/60 animate-pulse" />
            </div>
          </div>
          <div className="glass-card p-6 h-96 animate-pulse" />
        </div>
      </main>
    );
  }

  if (loading) {
    return (
      <main className="min-h-screen p-4 md:p-8 bg-gradient-to-br from-zinc-950 via-zinc-900 to-black">
        <div className="max-w-6xl mx-auto space-y-6">
          <div className="flex items-center gap-4">
            <div className="h-9 w-9 rounded-lg bg-slate-800/60 animate-pulse" />
            <div className="space-y-2">
              <div className="h-3 w-24 rounded-full bg-slate-800/60 animate-pulse" />
              <div className="h-6 w-40 rounded-md bg-slate-800/60 animate-pulse" />
            </div>
          </div>
          <div className="glass-card p-6 h-96 animate-pulse" />
          <div className="glass-card p-6 h-64 animate-pulse" />
        </div>
      </main>
    );
  }

  if (error) {
    return (
      <main className="min-h-screen p-4 md:p-8 bg-gradient-to-br from-zinc-950 via-zinc-900 to-black">
        <div className="max-w-6xl mx-auto">
          <div className="glass-card p-8 text-center">
            <CalendarIcon className="h-12 w-12 text-red-400 mx-auto mb-4" />
            <p className="text-red-400 mb-4">{error}</p>
            <button
              type="button"
              className="mb-4 rounded-lg border border-white/10 px-3 py-2 text-sm"
              onClick={() => void loadStreams()}
            >
              Retry refresh
            </button>
            <Link href="/dashboard" className="text-accent hover:underline">
              ← Back to Dashboard
            </Link>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen p-4 md:p-8 bg-gradient-to-br from-zinc-950 via-zinc-900 to-black">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex items-center gap-4">
          <Link
            href="/dashboard"
            className="p-2 rounded-lg hover:bg-white/5 transition-colors"
          >
            <ArrowLeft className="h-5 w-5" />
          </Link>
          <div>
            <h1 className="text-2xl font-bold">Cashflow Calendar</h1>
            <p className="text-slate-400 text-sm">
              Visualize your stream timelines and project net cashflow
            </p>
          </div>
          <button
            type="button"
            className="rounded-lg border border-white/10 px-3 py-2 text-sm disabled:opacity-60"
            onClick={() => void loadStreams()}
            disabled={loading}
          >
            {loading ? "Refreshing…" : "Refresh data"}
          </button>
        </div>

        {/* Filters */}
        <div className="glass-card rounded-2xl border-slate-800 p-4">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2">
              <Filter className="h-4 w-4 text-slate-400" />
              <span className="text-sm text-slate-400">Filters:</span>
            </div>

            {/* Token filter */}
            <select
              value={selectedToken}
              onChange={(e) => setSelectedToken(e.target.value)}
              className="px-3 py-1.5 text-sm rounded-lg bg-slate-800/50 border border-slate-700 outline-none focus:border-accent"
            >
              {uniqueTokens.map((token) => (
                <option key={token} value={token}>
                  {token === "all" ? "All Tokens" : token}
                </option>
              ))}
            </select>

            {/* Direction filter */}
            <select
              value={direction}
              onChange={(e) => setDirection(e.target.value as typeof direction)}
              className="px-3 py-1.5 text-sm rounded-lg bg-slate-800/50 border border-slate-700 outline-none focus:border-accent"
            >
              <option value="all">All Directions</option>
              <option value="incoming">Incoming</option>
              <option value="outgoing">Outgoing</option>
            </select>
          </div>
        </div>

        {/* Calendar View */}
        <CalendarView
          streams={streams}
          selectedToken={selectedToken}
          direction={direction}
          userPublicKey={session?.publicKey}
        />

        {/* Cashflow Chart */}
        <CashflowChart
          streams={streams}
          userPublicKey={session?.publicKey}
          days={projectionDays}
          onDaysChange={setProjectionDays}
          tokenFilter={selectedToken}
          directionFilter={direction}
          freshness={freshness}
          refreshing={loading}
          onRefresh={() => void loadStreams()}
        />
      </div>
    </main>
  );
}

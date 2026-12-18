"use client";

import { useMemo, useState } from "react";
import { TrendingUp, TrendingDown, Minus } from "lucide-react";
import { DataFreshnessNotice } from "@/components/dashboard/DataFreshnessNotice";
import { downloadCSV } from "@/utils/csvExport";
import type { FinancialDataFreshness } from "@/lib/financial-freshness";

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

interface CashflowChartProps {
  streams: Stream[];
  userPublicKey?: string;
  days?: 7 | 30 | 90;
  onDaysChange?: (days: 7 | 30 | 90) => void;
  tokenFilter?: string;
  directionFilter?: "all" | "incoming" | "outgoing";
  freshness?: FinancialDataFreshness | null;
  refreshing?: boolean;
  onRefresh?: () => void;
}

interface DailyFlow {
  date: Date;
  incoming: number;
  outgoing: number;
  net: number;
  cumulativeNet: number;
}

export function CashflowChart({
  streams,
  userPublicKey,
  days = 30,
  onDaysChange,
  tokenFilter = "all",
  directionFilter = "all",
  freshness,
  refreshing = false,
  onRefresh,
}: CashflowChartProps) {
  const [sortDescending, setSortDescending] = useState(false);

  // Calculate daily flows
  const dailyFlows = useMemo(() => {
    const flows: DailyFlow[] = [];
    const now = new Date();
    now.setHours(0, 0, 0, 0);

    for (let i = 0; i < days; i++) {
      const date = new Date(now);
      date.setDate(date.getDate() + i);

      let incoming = 0;
      let outgoing = 0;

      streams.forEach((stream) => {
        // Skip if token filter doesn't match
        if (tokenFilter !== "all" && stream.tokenSymbol !== tokenFilter) {
          return;
        }

        const streamStart = new Date(stream.startTime * 1000);
        const streamEnd = stream.endTime ? new Date(stream.endTime * 1000) : null;
        const isOutgoing = stream.sender === userPublicKey;
        if (
          (directionFilter === "incoming" && isOutgoing) ||
          (directionFilter === "outgoing" && !isOutgoing)
        ) {
          return;
        }

        // Check if stream is active on this date
        if (streamStart <= date && (!streamEnd || streamEnd >= date)) {
          const dailyAmount = stream.ratePerSecond * 86400;

          if (isOutgoing) {
            outgoing += dailyAmount;
          } else {
            incoming += dailyAmount;
          }
        }
      });

      flows.push({
        date,
        incoming,
        outgoing,
        net: incoming - outgoing,
        cumulativeNet: 0, // Will be calculated below
      });
    }

    // Calculate cumulative net flow
    let cumulative = 0;
    flows.forEach((flow) => {
      cumulative += flow.net;
      flow.cumulativeNet = cumulative;
    });

    return flows;
  }, [streams, days, userPublicKey, tokenFilter, directionFilter]);

  // Calculate summary statistics
  const summary = useMemo(() => {
    const totalIncoming = dailyFlows.reduce((sum, f) => sum + f.incoming, 0);
    const totalOutgoing = dailyFlows.reduce((sum, f) => sum + f.outgoing, 0);
    const totalNet = totalIncoming - totalOutgoing;
    const avgDailyNet = totalNet / days;
    const netFlowPerDay = avgDailyNet;

    return {
      totalIncoming,
      totalOutgoing,
      totalNet,
      netFlowPerDay,
      isPositive: totalNet >= 0,
    };
  }, [dailyFlows, days]);

  // Find min/max for chart scaling
  const { minCumulative, maxCumulative } = useMemo(() => {
    const cumulatives = dailyFlows.map((f) => f.cumulativeNet);

    return {
      minCumulative: Math.min(...cumulatives, 0),
      maxCumulative: Math.max(...cumulatives, 0),
    };
  }, [dailyFlows]);

  // Normalize values for chart rendering (0-100)
  const normalize = (value: number, min: number, max: number) => {
    const range = max - min || 1;
    return ((value - min) / range) * 100;
  };

  // Generate SVG path for cumulative line
  const cumulativePath = useMemo(() => {
    if (dailyFlows.length === 0) return "";

    const points = dailyFlows.map((flow, i) => {
      const x = (i / (dailyFlows.length - 1)) * 100;
      const y = 100 - normalize(flow.cumulativeNet, minCumulative, maxCumulative);
      return `${x},${y}`;
    });

    return `M ${points.join(" L ")}`;
  }, [dailyFlows, minCumulative, maxCumulative]);

  const sortedFlows = useMemo(
    () => (sortDescending ? [...dailyFlows].reverse() : dailyFlows),
    [dailyFlows, sortDescending],
  );
  const assetSymbols = useMemo(
    () => Array.from(new Set(streams.map((stream) => stream.tokenSymbol))),
    [streams],
  );
  const unitLabel =
    tokenFilter !== "all"
      ? tokenFilter
      : assetSymbols.length === 1
        ? assetSymbols[0]
        : "asset units (not converted)";

  const exportTable = () => {
    downloadCSV(
      sortedFlows.map((flow) => ({
        "Date (ISO)": flow.date.toISOString(),
        [`Incoming (${unitLabel}/day)`]: flow.incoming,
        [`Outgoing (${unitLabel}/day)`]: flow.outgoing,
        [`Net flow (${unitLabel}/day)`]: flow.net,
        [`Cumulative net flow (${unitLabel})`]: flow.cumulativeNet,
        "Unit": unitLabel,
        "Asset filter": tokenFilter,
        "Direction filter": directionFilter,
        "Horizon (days)": days,
        "Source": freshness?.source ?? "unknown",
        "Freshness": freshness?.freshness ?? "unknown",
        "Finality": freshness?.finality ?? "unknown",
        "Observed at (ISO)": freshness?.indexedAt ?? "",
        "Verified checkpoint ledger": freshness?.verifiedCheckpointLedger ?? "",
      })),
      `cashflow-${tokenFilter}-${days}-days.csv`,
    );
  };

  // Generate SVG area for cumulative line
  const cumulativeArea = useMemo(() => {
    if (dailyFlows.length === 0) return "";

    const points = dailyFlows.map((flow, i) => {
      const x = (i / (dailyFlows.length - 1)) * 100;
      const y = 100 - normalize(flow.cumulativeNet, minCumulative, maxCumulative);
      return `${x},${y}`;
    });

    return `M 0,100 L ${points.join(" L ")} L 100,100 Z`;
  }, [dailyFlows, minCumulative, maxCumulative]);

  return (
    <div className="financial-view glass-card rounded-2xl border-slate-800 p-6">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h3 className="text-lg font-semibold">Cashflow Projection</h3>
          <p className="text-sm text-slate-400 mt-1">
            Net flow over the next {days} days · {unitLabel}
          </p>
        </div>
        <div className="flex gap-2">
          {[7, 30, 90].map((d) => (
            <button
              key={d}
              aria-pressed={days === d}
              onClick={() => onDaysChange?.(d as 7 | 30 | 90)}
              className={`px-3 py-1.5 text-sm rounded-lg transition-colors ${
                days === d
                  ? "bg-accent/20 text-accent"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              {d}d
            </button>
          ))}
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <div className="rounded-xl bg-slate-800/50 p-4">
          <p className="text-xs text-slate-400 mb-1">Total Incoming</p>
          <p className="text-lg font-bold text-green-400">
            {summary.totalIncoming.toFixed(2)} {unitLabel}
          </p>
        </div>
        <div className="rounded-xl bg-slate-800/50 p-4">
          <p className="text-xs text-slate-400 mb-1">Total Outgoing</p>
          <p className="text-lg font-bold text-red-400">
            {summary.totalOutgoing.toFixed(2)} {unitLabel}
          </p>
        </div>
        <div className="rounded-xl bg-slate-800/50 p-4">
          <p className="text-xs text-slate-400 mb-1">Net Flow</p>
          <p className={`text-lg font-bold ${summary.isPositive ? "text-green-400" : "text-red-400"}`}>
            {summary.isPositive ? "+" : ""}{summary.totalNet.toFixed(2)} {unitLabel}
          </p>
        </div>
        <div className="rounded-xl bg-slate-800/50 p-4">
          <p className="text-xs text-slate-400 mb-1">Avg Daily Net</p>
          <div className="flex items-center gap-2">
            {summary.isPositive ? (
              <TrendingUp className="h-4 w-4 text-green-400" />
            ) : summary.netFlowPerDay < 0 ? (
              <TrendingDown className="h-4 w-4 text-red-400" />
            ) : (
              <Minus className="h-4 w-4 text-slate-400" />
            )}
            <p className={`text-lg font-bold ${summary.isPositive ? "text-green-400" : "text-red-400"}`}>
              {Math.abs(summary.netFlowPerDay).toFixed(2)} {unitLabel}/day
            </p>
          </div>
        </div>
      </div>

      {/* Chart */}
      <div className="relative h-64 bg-slate-900/30 rounded-xl p-4">
        {/* Y-axis labels */}
        <div className="absolute left-4 top-4 bottom-4 flex flex-col justify-between text-xs text-slate-500">
          <span>{maxCumulative.toFixed(0)} {unitLabel}</span>
          <span>{((maxCumulative + minCumulative) / 2).toFixed(0)} {unitLabel}</span>
          <span>{minCumulative.toFixed(0)} {unitLabel}</span>
        </div>

        {/* Chart area */}
        <div className="ml-12 h-full relative">
          {/* Grid lines */}
          <div className="absolute inset-0 flex flex-col justify-between">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="border-t border-slate-800/50" />
            ))}
          </div>

          {/* Zero line */}
          <div
            className="absolute left-0 right-0 border-t border-slate-600 border-dashed"
            style={{
              top: `${100 - normalize(0, minCumulative, maxCumulative)}%`,
            }}
          />

          {/* SVG Chart */}
          <svg
            role="img"
            aria-label={`Cumulative net cashflow over ${days} days: ${summary.totalNet.toFixed(2)} ${unitLabel}`}
            className="absolute inset-0 w-full h-full"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            {/* Area fill */}
            <path
              d={cumulativeArea}
              fill="url(#areaGradient)"
              opacity="0.3"
            />

            {/* Line */}
            <path
              d={cumulativePath}
              fill="none"
              stroke={summary.isPositive ? "#22c55e" : "#ef4444"}
              strokeWidth="0.5"
              vectorEffect="non-scaling-stroke"
            />

            {/* Gradient definition */}
            <defs>
              <linearGradient id="areaGradient" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="0%"
                  stopColor={summary.isPositive ? "#22c55e" : "#ef4444"}
                  stopOpacity="0.4"
                />
                <stop
                  offset="100%"
                  stopColor={summary.isPositive ? "#22c55e" : "#ef4444"}
                  stopOpacity="0"
                />
              </linearGradient>
            </defs>
          </svg>

          {/* X-axis labels */}
          <div className="absolute -bottom-6 left-0 right-0 flex justify-between text-xs text-slate-500">
            <span>Today</span>
            <span>{days > 7 ? `${Math.floor(days / 2)}d` : ""}</span>
            <span>{days}d</span>
          </div>
        </div>
      </div>

      {/* Burn rate indicator */}
      <div className="mt-8 p-4 rounded-xl bg-slate-800/30">
        <div className="flex items-center justify-between">
          <span className="text-sm text-slate-400">Net Flow</span>
          <span className={`text-lg font-bold ${summary.isPositive ? "text-green-400" : "text-red-400"}`}>
            {summary.isPositive ? "+" : ""}{summary.netFlowPerDay.toFixed(2)} {unitLabel} / day
          </span>
        </div>
      </div>

      <DataFreshnessNotice
        freshness={freshness}
        refreshing={refreshing}
        onRefresh={onRefresh}
      />

      <details className="mt-4 rounded-xl border border-slate-700/70 bg-slate-900/30 p-4">
        <summary className="cursor-pointer font-medium">
          View accessible cashflow data table
        </summary>
        <p className="mt-2 text-xs text-slate-400">
          {days}-day projection · asset filter: {tokenFilter} · direction filter: {directionFilter} · values in {unitLabel}.
          Cumulative net flow is the plotted series.
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <caption className="sr-only">
              Daily incoming, outgoing, net, and cumulative net cashflow for the selected
              {` ${days}-day horizon, ${tokenFilter} asset filter, and ${directionFilter} direction filter`}
            </caption>
            <thead>
              <tr className="border-b border-slate-700 text-xs uppercase text-slate-400">
                <th scope="col" aria-sort={sortDescending ? "descending" : "ascending"}>
                  <button
                    type="button"
                    className="py-2 pr-4 text-left"
                    onClick={() => setSortDescending((value) => !value)}
                  >
                    Date {sortDescending ? "↓" : "↑"}
                  </button>
                </th>
                <th scope="col" className="px-3 py-2">Incoming ({unitLabel}/day)</th>
                <th scope="col" className="px-3 py-2">Outgoing ({unitLabel}/day)</th>
                <th scope="col" className="px-3 py-2">Net ({unitLabel}/day)</th>
                <th scope="col" className="px-3 py-2">Cumulative net ({unitLabel})</th>
                <th scope="col" className="px-3 py-2">Source observation</th>
              </tr>
            </thead>
            <tbody>
              {sortedFlows.map((flow) => (
                <tr key={flow.date.toISOString()} className="border-b border-slate-800">
                  <th scope="row" className="whitespace-nowrap py-2 pr-4 font-medium">
                    {flow.date.toLocaleDateString()}
                  </th>
                  <td className="px-3 py-2 tabular-nums">{flow.incoming.toFixed(7)}</td>
                  <td className="px-3 py-2 tabular-nums">{flow.outgoing.toFixed(7)}</td>
                  <td className="px-3 py-2 tabular-nums">{flow.net.toFixed(7)}</td>
                  <td className="px-3 py-2 tabular-nums">{flow.cumulativeNet.toFixed(7)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-400">
                    {freshness?.indexedAt
                      ? new Date(freshness.indexedAt).toLocaleString()
                      : "Unknown"}
                    {freshness?.freshness ? ` · ${freshness.freshness}` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button
          type="button"
          className="mt-3 rounded border border-white/15 px-3 py-1.5 text-sm hover:bg-white/5"
          onClick={exportTable}
        >
          Export displayed data as CSV
        </button>
      </details>
    </div>
  );
}

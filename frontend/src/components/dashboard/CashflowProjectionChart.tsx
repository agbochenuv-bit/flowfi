"use client";

import React, { useMemo, useState } from "react";
import {
  estimateRunwayDate,
  getCliffDates,
  projectCashflow,
  type ProjectionStream,
} from "@/utils/cashflowCalculations";
import { DataFreshnessNotice } from "@/components/dashboard/DataFreshnessNotice";
import { downloadCSV } from "@/utils/csvExport";
import type { FinancialDataFreshness } from "@/lib/financial-freshness";

const horizons = [7, 30, 90, 180, 365] as const;
export function CashflowProjectionChart({
  streams,
  freshness,
  refreshing = false,
  onRefresh,
}: {
  streams: ProjectionStream[];
  freshness?: FinancialDataFreshness | null;
  refreshing?: boolean;
  onRefresh?: () => void;
}) {
  const [horizon, setHorizon] = useState<number>(30);
  const [hovered, setHovered] = useState<number | null>(null);
  const [sortDescending, setSortDescending] = useState(false);
  const points = useMemo(
    () => projectCashflow(streams, horizon),
    [streams, horizon],
  );
  const runway = useMemo(() => estimateRunwayDate(streams), [streams]);
  const cliffs = useMemo(() => getCliffDates(streams), [streams]);
  const tokenSymbols = useMemo(
    () => Array.from(new Set(streams.map((stream) => stream.token))),
    [streams],
  );
  const unitLabel =
    tokenSymbols.length === 1 ? tokenSymbols[0] : "asset units (not converted)";
  const sortedPoints = useMemo(
    () => (sortDescending ? [...points].reverse() : points),
    [points, sortDescending],
  );
  const max = Math.max(
    1,
    ...points.map((point) => Math.max(point.projected, point.actual)),
  );
  const path = points
    .map(
      (point, index) =>
        `${(index / Math.max(1, points.length - 1)) * 100},${100 - (point.projected / max) * 90}`,
    )
    .join(" L ");
  const area = `M 0,100 L ${path} L 100,100 Z`;
  return (
    <section className="financial-view dashboard-panel mt-8">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h3>Cashflow projection</h3>
          <p className="text-sm text-slate-400">
            Actual accrual and projected balance
          </p>
        </div>
        <div className="flex gap-1">
          {horizons.map((value) => (
            <button
              key={value}
              aria-pressed={value === horizon}
              onClick={() => setHorizon(value)}
              className={`rounded px-2 py-1 text-xs ${horizon === value ? "bg-accent/20 text-accent" : "text-slate-400"}`}
            >
              {value === 365 ? "1Y" : `${value}D`}
            </button>
          ))}
        </div>
      </div>
      <div className="relative mt-6 h-64 rounded-xl bg-slate-950/40 p-4">
        <svg
          role="img"
          aria-label={`Projected balance over ${horizon} days, in ${unitLabel}`}
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="h-full w-full"
          onMouseMove={(event) =>
            setHovered(
              Math.round(
                (event.nativeEvent.offsetX / event.currentTarget.clientWidth) *
                  (points.length - 1),
              ),
            )
          }
        >
          <path d={area} fill="currentColor" className="text-emerald-400/10" />
          <path
            d={`M ${path}`}
            fill="none"
            stroke="currentColor"
            strokeWidth="0.8"
            className="text-emerald-300"
          />
          {runway && (
            <line
              x1={`${Math.min(100, Math.max(0, ((runway.getTime() - points[0]!.date.getTime()) / (points[points.length - 1]!.date.getTime() - points[0]!.date.getTime())) * 100))}`}
              x2={`${Math.min(100, Math.max(0, ((runway.getTime() - points[0]!.date.getTime()) / (points[points.length - 1]!.date.getTime() - points[0]!.date.getTime())) * 100))}`}
              y1="0"
              y2="100"
              stroke="#fb7185"
              strokeDasharray="3 2"
            />
          )}
          {cliffs.map((cliff) => (
            <line
              key={cliff.toISOString()}
              x1={`${Math.min(100, Math.max(0, ((cliff.getTime() - points[0]!.date.getTime()) / (points[points.length - 1]!.date.getTime() - points[0]!.date.getTime())) * 100))}`}
              x2={`${Math.min(100, Math.max(0, ((cliff.getTime() - points[0]!.date.getTime()) / (points[points.length - 1]!.date.getTime() - points[0]!.date.getTime())) * 100))}`}
              y1="0"
              y2="100"
              stroke="#4ade80"
            />
          ))}
        </svg>
        {hovered !== null && points[hovered] && (
          <div className="absolute right-4 top-4 rounded bg-slate-900/90 px-3 py-2 text-xs text-slate-200">
            {points[hovered].date.toLocaleDateString()}
            <br />
            Daily net: {points[hovered].dailyRate.toFixed(7)} {unitLabel}/day
            <br />
            Balance: {points[hovered].balance.toFixed(7)} {unitLabel}
          </div>
        )}
      </div>
      <div className="mt-3 flex gap-5 text-xs text-slate-400">
        <span>
          <i className="mr-1 inline-block h-2 w-2 rounded-full bg-rose-400" />
          Runway {runway ? runway.toLocaleDateString() : "not estimated"}
        </span>
        <span>
          <i className="mr-1 inline-block h-2 w-2 rounded-full bg-green-400" />
          Cliff unlocks
        </span>
      </div>
      <label>
        Inspect projection day{" "}
        <input
          type="range"
          min={0}
          max={Math.max(0, points.length - 1)}
          value={hovered ?? 0}
          onChange={(event) => setHovered(Number(event.target.value))}
          aria-valuetext={
            points[hovered ?? 0]
              ? `${points[hovered ?? 0]!.date.toLocaleDateString()}, balance ${points[hovered ?? 0]!.balance.toFixed(7)} ${unitLabel}, daily net ${points[hovered ?? 0]!.dailyRate.toFixed(7)} ${unitLabel} per day`
              : "No projection"
          }
        />
      </label>

      <DataFreshnessNotice
        freshness={freshness}
        refreshing={refreshing}
        onRefresh={onRefresh}
      />

      <details className="mt-4 rounded-xl border border-white/10 bg-slate-950/30 p-4">
        <summary className="cursor-pointer font-medium">
          View accessible projection data table
        </summary>
        <p className="mt-2 text-xs text-slate-400">
          {horizon}-day horizon · values in {unitLabel}. Balance and projected values are
          estimates based on indexed stream data.
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <caption className="sr-only">
              Daily actual and projected balance, remaining balance, and net daily rate
              for a {horizon}-day horizon in {unitLabel}
            </caption>
            <thead>
              <tr className="border-b border-white/10 text-xs uppercase text-slate-400">
                <th scope="col" aria-sort={sortDescending ? "descending" : "ascending"}>
                  <button
                    type="button"
                    className="py-2 pr-4 text-left"
                    onClick={() => setSortDescending((value) => !value)}
                  >
                    Date {sortDescending ? "↓" : "↑"}
                  </button>
                </th>
                <th scope="col" className="px-3 py-2">Realized ({unitLabel})</th>
                <th scope="col" className="px-3 py-2">Currently accrued ({unitLabel})</th>
                <th scope="col" className="px-3 py-2">Projected ({unitLabel})</th>
                <th scope="col" className="px-3 py-2">Balance ({unitLabel})</th>
                <th scope="col" className="px-3 py-2">Daily net ({unitLabel}/day)</th>
                <th scope="col" className="px-3 py-2">Source observation</th>
              </tr>
            </thead>
            <tbody>
              {sortedPoints.map((point) => (
                <tr key={point.date.toISOString()} className="border-b border-white/5">
                  <th scope="row" className="whitespace-nowrap py-2 pr-4 font-medium">
                    {point.date.toLocaleDateString()}
                  </th>
                  <td className="px-3 py-2 tabular-nums">{point.realized.toFixed(7)}</td>
                  <td className="px-3 py-2 tabular-nums">{point.accrued.toFixed(7)}</td>
                  <td className="px-3 py-2 tabular-nums">{point.projected.toFixed(7)}</td>
                  <td className="px-3 py-2 tabular-nums">{point.balance.toFixed(7)}</td>
                  <td className="px-3 py-2 tabular-nums">{point.dailyRate.toFixed(7)}</td>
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
          onClick={() =>
            downloadCSV(
              sortedPoints.map((point) => ({
                "Date (ISO)": point.date.toISOString(),
                [`Realized (${unitLabel})`]: point.realized,
                [`Currently accrued (${unitLabel})`]: point.accrued,
                [`Projected (${unitLabel})`]: point.projected,
                [`Balance (${unitLabel})`]: point.balance,
                [`Daily net (${unitLabel}/day)`]: point.dailyRate,
                "Unit": unitLabel,
                "Horizon (days)": horizon,
                "Source": freshness?.source ?? "unknown",
                "Freshness": freshness?.freshness ?? "unknown",
                "Finality": freshness?.finality ?? "unknown",
                "Observed at (ISO)": freshness?.indexedAt ?? "",
                "Verified checkpoint ledger": freshness?.verifiedCheckpointLedger ?? "",
              })),
              `cashflow-projection-${horizon}-days.csv`,
            )
          }
        >
          Export displayed data as CSV
        </button>
      </details>
    </section>
  );
}

import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { CashflowProjectionChart } from "./CashflowProjectionChart";

it("exposes the active horizon and projection values through a native range", () => {
  render(<CashflowProjectionChart streams={[]} />);
  const week = screen.getByRole("button", { name: "7D" });
  fireEvent.click(week);
  expect(week).toHaveAttribute("aria-pressed", "true");
  const days = screen.getByRole("slider", { name: "Inspect projection day" });
  expect(days).toHaveAttribute("max", "7");
  fireEvent.change(days, { target: { value: "7" } });
  expect(days.getAttribute("aria-valuetext")).toContain("balance 0.0000");
  expect(screen.getByRole("img")).toHaveAccessibleName(/Projected balance over 7 days/);
});

it("exposes the selected projection as a sortable, freshness-labeled table", () => {
  render(
    <CashflowProjectionChart
      streams={[]}
      freshness={{
        source: "indexer",
        freshness: "stale",
        stale: true,
        indexedAt: "2026-01-01T00:00:00.000Z",
        evaluatedAt: "2026-01-01T00:01:00.000Z",
        indexedLedger: 20,
        verifiedCheckpointLedger: 19,
        finality: "indexed_unverified",
      }}
    />,
  );

  fireEvent.click(screen.getByText("View accessible projection data table"));
  const table = screen.getByRole("table");
  expect(within(table).getByRole("columnheader", { name: /projected/i })).toBeInTheDocument();
  expect(within(table).getAllByRole("row")).toHaveLength(32);
  expect(screen.getByText(/source data may be stale/i)).toBeInTheDocument();
  expect(screen.getByText(/Verified checkpoint: ledger 19/i)).toBeInTheDocument();

  const dateHeader = within(table).getByRole("columnheader", { name: /date/i });
  fireEvent.click(within(dateHeader).getByRole("button"));
  expect(dateHeader).toHaveAttribute("aria-sort", "descending");
});

import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CashflowChart } from "./CashflowChart";

afterEach(() => {
  vi.useRealTimers();
});

it("shows the selected cashflow horizon, asset units, and matching table rows", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-18T12:00:00.000Z"));

  const { rerender } = render(
    <CashflowChart
      days={7}
      userPublicKey="G-SENDER"
      tokenFilter="USDC"
      directionFilter="incoming"
      streams={[
        {
          id: "stream-1",
          streamId: 1,
          sender: "G-OTHER",
          recipient: "G-SENDER",
          tokenSymbol: "USDC",
          ratePerSecond: 1 / 86_400,
          depositedAmount: "7",
          withdrawnAmount: "0",
          startTime: 1,
          isActive: true,
          status: "active",
        },
        {
          id: "stream-2",
          streamId: 2,
          sender: "G-SENDER",
          recipient: "G-OTHER",
          tokenSymbol: "USDC",
          ratePerSecond: 2 / 86_400,
          depositedAmount: "14",
          withdrawnAmount: "0",
          startTime: 1,
          isActive: true,
          status: "active",
        },
      ]}
    />,
  );

  expect(screen.getByText("7.00 USDC")).toBeInTheDocument();
  fireEvent.click(screen.getByText("View accessible cashflow data table"));

  const table = screen.getByRole("table");
  expect(within(table).getByRole("columnheader", { name: /incoming \(usdc\/day\)/i })).toBeInTheDocument();
  const rows = within(table).getAllByRole("row");
  expect(rows).toHaveLength(8);
  expect(rows[1]).toHaveTextContent("1.0000000");

  const dateHeader = within(table).getByRole("columnheader", { name: /date/i });
  fireEvent.click(within(dateHeader).getByRole("button"));
  expect(dateHeader).toHaveAttribute("aria-sort", "descending");

  rerender(
    <CashflowChart
      days={7}
      userPublicKey="G-SENDER"
      tokenFilter="USDC"
      directionFilter="outgoing"
      streams={[
        {
          id: "stream-1",
          streamId: 1,
          sender: "G-OTHER",
          recipient: "G-SENDER",
          tokenSymbol: "USDC",
          ratePerSecond: 1 / 86_400,
          depositedAmount: "7",
          withdrawnAmount: "0",
          startTime: 1,
          isActive: true,
          status: "active",
        },
        {
          id: "stream-2",
          streamId: 2,
          sender: "G-SENDER",
          recipient: "G-OTHER",
          tokenSymbol: "USDC",
          ratePerSecond: 2 / 86_400,
          depositedAmount: "14",
          withdrawnAmount: "0",
          startTime: 1,
          isActive: true,
          status: "active",
        },
      ]}
    />,
  );
  expect(screen.getByText("14.00 USDC")).toBeInTheDocument();
});

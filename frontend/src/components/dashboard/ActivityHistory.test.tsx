import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { BackendStreamEvent } from "@/lib/api-types";

vi.mock("@/utils/csvExport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/csvExport")>();
  return {
    ...actual,
    downloadCSV: vi.fn(),
  };
});

import { ActivityHistory } from "./ActivityHistory";
import { convertArrayToCSV, downloadCSV } from "@/utils/csvExport";

const makeEvent = (
  overrides: Partial<BackendStreamEvent> = {}
): BackendStreamEvent => ({
  id: "evt-1",
  streamId: 12345,
  eventType: "CREATED",
  amount: "10000000000",
  transactionHash: "",
  ledgerSequence: 1000,
  timestamp: 1700000000,
  metadata: null,
  createdAt: "2026-01-01T00:00:00Z",
  ...overrides,
});

describe("ActivityHistory CSV export", () => {
  beforeEach(() => {
    vi.mocked(downloadCSV).mockClear();
  });

  it("exports via the shared downloadCSV utility with a timestamped filename", () => {
    render(<ActivityHistory events={[makeEvent()]} />);

    fireEvent.click(screen.getByRole("button", { name: /export csv/i }));

    expect(downloadCSV).toHaveBeenCalledTimes(1);
    const [data, filename] = vi.mocked(downloadCSV).mock.calls[0]!;
    expect(filename).toMatch(/^flowfi_activity_\d+\.csv$/);
    expect(data).toEqual([
      {
        "Stream ID": 12345,
        "Event Type": "CREATED",
        "Amount (raw)": "10000000000",
        "Timestamp (unix)": 1700000000,
        "Timestamp (ISO)": "2023-11-14T22:13:20.000Z",
        "Tx Hash": "",
        "Canonicality": "canonical",
        "Replacement Event ID": "",
        "Note": "",
      },
    ]);
  });

  it("produces a correctly escaped, spreadsheet-safe CSV for fields containing commas and quotes", () => {
    const events = [
      makeEvent({
        id: "evt-1",
        streamId: 1,
        eventType: "CREATED",
        transactionHash: "",
      }),
      makeEvent({
        id: "evt-2",
        streamId: 2,
        eventType: "TOPPED_UP",
        transactionHash: 'abc,def"ghi',
      }),
    ];

    render(<ActivityHistory events={events} />);

    fireEvent.click(screen.getByRole("button", { name: /export csv/i }));

    const [data] = vi.mocked(downloadCSV).mock.calls[0]!;
    const csv = convertArrayToCSV(data);

    const lines = csv.split("\n");
    expect(lines[0]).toBe(
      [
        "Stream ID",
        "Event Type",
        "Amount (raw)",
        "Timestamp (unix)",
        "Timestamp (ISO)",
        "Tx Hash",
        "Canonicality",
        "Replacement Event ID",
        "Note",
      ].join(","),
    );
    // Second row's Tx Hash contains a comma and double-quote and must be quoted + escaped.
    expect(lines[2]).toContain('"abc,def""ghi"');
    expect(csv).not.toContain(
      'abc,def"ghi"'
    );
  });

  it("disables the export button when there are no events", () => {
    render(<ActivityHistory events={[]} />);

    expect(
      screen.getByRole("button", { name: /export csv/i })
    ).toBeDisabled();
    expect(downloadCSV).not.toHaveBeenCalled();
  });

  it("preserves an event node when an earlier event is prepended", () => {
    const retainedEvent = makeEvent({ id: "evt-retained" });
    const { container, rerender } = render(<ActivityHistory events={[retainedEvent]} />);
    const retainedNode = container.querySelector('[data-event-id="evt-retained"]');

    rerender(
      <ActivityHistory
        events={[makeEvent({ id: "evt-new" }), retainedEvent]}
      />,
    );

    expect(container.querySelector('[data-event-id="evt-retained"]')).toBe(
      retainedNode,
    );
  });

  it("keeps large timelines bounded and keyboard-focusable", () => {
    const events = Array.from({ length: 60 }, (_, index) =>
      makeEvent({ id: `evt-${index}`, streamId: index + 1 }),
    );
    render(<ActivityHistory events={events} />);

    const timeline = screen.getByRole("list", { name: "Activity timeline" });
    expect(timeline).toHaveAttribute("tabindex", "0");
    expect(timeline.querySelectorAll('[role="listitem"]').length).toBeLessThan(60);
  });

  it("labels reverted events, links replacements, and never shows them as settled transactions", () => {
    const reverted = makeEvent({
      id: "evt-reverted",
      transactionHash: "orphaned-hash",
      canonicality: "reverted",
      replacementEventId: "evt-canonical",
    });
    const replacement = makeEvent({
      id: "evt-canonical",
      transactionHash: "canonical-hash",
    });
    const { container } = render(
      <ActivityHistory events={[reverted, replacement]} />,
    );

    expect(screen.getByTestId("activity-correction-notice")).toHaveTextContent(
      "1 event was reverted",
    );
    expect(screen.getByTestId("event-reverted-evt-reverted")).toHaveTextContent(
      "not settled",
    );
    expect(
      screen.getByRole("link", { name: "View replacement canonical event" }),
    ).toHaveAttribute(
      "href",
      "#activity-event-evt-canonical",
    );
    expect(
      container.querySelector('[data-event-id="evt-reverted"] a[target="_blank"]'),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /export csv/i }));
    const [rows] = vi.mocked(downloadCSV).mock.calls[0]!;
    expect(rows[0]).toMatchObject({
      Canonicality: "reverted",
      "Replacement Event ID": "evt-canonical",
    });
  });

  it("explains when a reverted event has no replacement", () => {
    render(
      <ActivityHistory
        events={[makeEvent({ canonicality: "reverted", replacementEventId: null })]}
      />,
    );

    expect(
      screen.getByText("No replacement canonical event is available yet."),
    ).toBeInTheDocument();
  });
});

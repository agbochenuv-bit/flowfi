import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { TokenStep, type TokenAssetMetadata } from "./TokenStep";

const assets: TokenAssetMetadata[] = [
  {
    id: "USDCA",
    symbol: "USDC",
    name: "USD Coin A",
    address: "C111",
    network: "testnet",
    provenance: "issuer-registry",
    verification: "verified",
    updatedAt: "2026-12-01T10:00:00Z",
  },
  {
    id: "USDCB",
    symbol: "USDC",
    name: "USD Coin B",
    address: "C222",
    network: "mainnet",
    provenance: "asset-list",
    verification: "unknown",
  },
  {
    id: "USDCQ",
    symbol: "USDC",
    address: "C333",
    network: "testnet",
    verification: "quarantined",
  },
];

describe("TokenStep", () => {
  it("distinguishes duplicate tickers by network and contract and requires review after selection changes", () => {
    const onChange = vi.fn();
    const onReviewChange = vi.fn();
    const ControlledTokenStep = () => {
      const [value, setValue] = useState("USDCA");
      return (
        <TokenStep
          value={value}
          assets={assets}
          onChange={(next) => {
            onChange(next);
            setValue(next);
          }}
          onReviewChange={onReviewChange}
        />
      );
    };
    render(<ControlledTokenStep />);

    expect(screen.getByText("C111")).toBeInTheDocument();
    expect(screen.getByText("C222")).toBeInTheDocument();
    expect(screen.getByText("issuer-registry")).toBeInTheDocument();
    expect(screen.getByText("2026-12-01T10:00:00Z")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: /USD Coin B/i }));
    expect(onChange).toHaveBeenLastCalledWith("");

    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /reviewed this asset's network, contract address, and verification details/i,
      }),
    );
    expect(onChange).toHaveBeenLastCalledWith("USDCB");
    expect(onReviewChange).toHaveBeenLastCalledWith(
      true,
      "mainnet:C222",
    );
  });

  it("shows stale metadata explicitly and prevents selecting quarantined assets", () => {
    render(
      <TokenStep
        value=""
        assets={[
          { ...assets[0]!, id: "STALE", staleAt: "2000-01-01T00:00:00Z" },
          assets[2]!,
        ]}
        onChange={vi.fn()}
        onReviewChange={vi.fn()}
      />,
    );

    expect(screen.getByTestId("token-status-STALE")).toHaveTextContent("Stale");
    expect(screen.getByTestId("token-status-USDCQ")).toHaveTextContent("Quarantined");
    expect(screen.getByTestId("token-address-USDCQ").closest("button")).toBeDisabled();
  });
});

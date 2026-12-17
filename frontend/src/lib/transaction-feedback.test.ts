import { describe, expect, it } from "vitest";
import { getTransactionRecoveryGuidance } from "./transaction-feedback";

describe("getTransactionRecoveryGuidance", () => {
  it("gives action-specific recovery for a known retry-safe failure", () => {
    expect(getTransactionRecoveryGuidance("INSUFFICIENT_BALANCE")).toEqual({
      message: "Add funds to the connected wallet, then retry this action.",
      retrySafe: true,
    });
  });

  it("requires reconciliation before retry after an uncertain submission", () => {
    const guidance = getTransactionRecoveryGuidance("SUBMISSION_OUTCOME_UNKNOWN");

    expect(guidance.message).toMatch(/Reconcile its status before starting another transaction/);
    expect(guidance.retrySafe).toBe(false);
  });

  it("uses a safe fallback for missing and unknown error codes", () => {
    expect(getTransactionRecoveryGuidance("UNRECOGNIZED")).toEqual(
      getTransactionRecoveryGuidance(),
    );
    expect(getTransactionRecoveryGuidance("UNRECOGNIZED").retrySafe).toBe(false);
  });
});

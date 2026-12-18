import { describe, expect, it } from "vitest";
import {
  prepareTransaction,
  revalidateTransaction,
  type RevalidationFailure,
  type TransactionContext,
} from "./transactions";

const context: TransactionContext = {
  account: "GACCOUNT",
  network: "testnet",
  networkPassphrase: "Test SDF Network ; September 2015",
  contractId: "CCONTRACT",
  simulationVersion: "simulation-1",
  streamState: "stream-version-1",
};

const transaction = prepareTransaction({ amount: "10" }, context, {
  now: () => 1_000,
  generateId: () => "transaction-1",
});

const changedBindings: Array<[string, Partial<TransactionContext>, RevalidationFailure]> = [
  ["account", { account: "GOTHER" }, "account-changed"],
  ["network", { network: "mainnet" }, "network-mismatch"],
  ["network passphrase", { networkPassphrase: "another passphrase" }, "network-passphrase-mismatch"],
  ["contract", { contractId: "CANOTHER" }, "contract-mismatch"],
  ["simulation", { simulationVersion: "simulation-2" }, "simulation-changed"],
  ["stream state", { streamState: "stream-version-2" }, "stale-stream-state"],
];

describe("revalidateTransaction context binding", () => {
  it.each(changedBindings)(
    "rejects a changed %s binding",
    (_binding, changedContext, reason) => {
      const result = revalidateTransaction(
        transaction,
        { ...context, ...changedContext },
        () => 2_000,
      );

      expect(result).toMatchObject({ ok: false, reason });
    },
  );

  it("allows submission only while every captured binding is unchanged", () => {
    const result = revalidateTransaction(transaction, context, () => 2_000);

    expect(result).toMatchObject({ ok: true, transaction: { status: "revalidated" } });
  });
});

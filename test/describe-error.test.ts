import { describe, expect, it } from "vitest";
import { describeError, PENDING_HINT } from "../src/describe-error.js";

describe("describeError", () => {
  it("adds a hint when a wallet refuses because its last transaction is still pending", () => {
    const cause = new Error("Error: A transaction is already pending. Wait for it to confirm or expire before requesting another.");
    const lines = describeError(new Error("balanceTx rejected the transaction (circuit 'increment')", { cause }));
    expect(lines.at(-1)).toBe(PENDING_HINT);
    expect(lines.filter((text) => text === PENDING_HINT)).toHaveLength(1);
  });

  it("adds no hint to another failure", () => {
    const lines = describeError(new Error("the user refused"), [{ seq: 1, method: "balanceUnsealedTransaction", code: "Rejected", reason: "refused", message: "refused" }]);
    expect(lines).not.toContain(PENDING_HINT);
    expect(lines.at(-1)).toBe("wallet balanceUnsealedTransaction: Rejected: refused");
  });
});

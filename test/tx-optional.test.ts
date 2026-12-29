// The installed midnight-js packages let a finalized-transaction record leave `tx` out, as those of
// https://github.com/midnight-experiments/midnight-js do, and still refuse a record whose handle is of the other era.
// Driven through midnight-js's own `submitTx`, which checks the record `watchForTxData` gives after a submission.

import { EraInvariantViolationError, submitTx } from "@midnight-ntwrk/midnight-js-contracts";
import { LEDGER_TRANSACTION_TAGS, type LedgerEra, type TransactionStage } from "@midnight-ntwrk/midnight-js-protocol/version";
import {
  type FinalizedTxRead,
  type FinalizedTxRecord,
  type Ledger8FinalizedTxData,
  type Ledger9FinalizedTxData,
  LedgerTransaction,
  type MidnightProviders,
  SucceedEntirely,
} from "@midnight-ntwrk/midnight-js-types";
import { describe, expect, it, vi } from "vitest";

const handle = <S extends TransactionStage, E extends LedgerEra>(era: E, stage: S): LedgerTransaction<S, E> =>
  LedgerTransaction.fromBytes(era, stage, new TextEncoder().encode(`${LEDGER_TRANSACTION_TAGS[era][stage]}:\u0000`));

const metadata: FinalizedTxRecord = {
  status: SucceedEntirely,
  txId: "",
  identifiers: [],
  txHash: "ab".repeat(32),
  blockHash: "cd".repeat(32),
  blockHeight: 10,
  blockTimestamp: 1_765_700_000_000,
  blockAuthor: null,
  indexerId: 10 * 2 ** 21,
  protocolVersion: 2_001_100,
  fees: { paidFees: "0", estimatedFees: "0" },
  segmentStatusMap: undefined,
  unshielded: { created: [], spent: [] },
};

const recordWithoutTx: Ledger9FinalizedTxData = { ...metadata, era: "v9" };

// The type declarations allow a v8 record without `tx` too.
const v8WithoutTx: Ledger8FinalizedTxData = { ...metadata, era: "v8", protocolVersion: 1_000_000 };

const providersAnswering = (record: FinalizedTxRead) => {
  const submit = vi.fn(async () => "00" + "11".repeat(32));
  const providers = {
    config: { networkId: "undeployed", ttlSeconds: 600 },
    proofProvider: { supportedEras: ["v9"], proveTx: async () => handle("v9", "Unbound") },
    walletProvider: {
      supportedEras: ["v9"],
      balanceTx: async () => handle("v9", "Finalized"),
      getCoinPublicKey: () => "00".repeat(32),
      getEncryptionPublicKey: () => "00".repeat(32),
    },
    midnightProvider: { supportedEras: ["v9"], submitTx: submit },
    publicDataProvider: {
      queryLatestProtocolVersion: async () => 2_001_100,
      watchForTxData: async () => record,
    },
  } as unknown as MidnightProviders;
  return { providers, submit };
};

describe("the installed midnight-js: tx optional in finalized-transaction records", () => {
  it("accepts a record without tx after a submission", async () => {
    const { providers, submit } = providersAnswering(recordWithoutTx);
    const record = await submitTx(providers, { unprovenTx: handle("v9", "Unproven") });
    expect(submit).toHaveBeenCalledOnce();
    expect(record.tx).toBeUndefined();
    expect(record.txHash).toBe(recordWithoutTx.txHash);
    expect(v8WithoutTx.tx).toBeUndefined();
  });

  it("accepts a record whose tx is a handle of its own era", async () => {
    const tx = handle("v9", "Finalized");
    const { providers } = providersAnswering({ ...recordWithoutTx, tx });
    const record = await submitTx(providers, { unprovenTx: handle("v9", "Unproven") });
    expect(record.tx).toBe(tx);
  });

  it("still refuses a record whose tx is a handle of the other era", async () => {
    const wrongEra = { ...recordWithoutTx, tx: handle("v8", "Finalized") } as unknown as FinalizedTxRead;
    const { providers } = providersAnswering(wrongEra);
    await expect(submitTx(providers, { unprovenTx: handle("v9", "Unproven") })).rejects.toBeInstanceOf(EraInvariantViolationError);
  });

  it("still refuses a record whose tx is not a handle", async () => {
    const notAHandle = { ...recordWithoutTx, tx: { era: "v9" } } as unknown as FinalizedTxRead;
    const { providers } = providersAnswering(notAHandle);
    await expect(submitTx(providers, { unprovenTx: handle("v9", "Unproven") })).rejects.toThrow(/handle/i);
  });
});

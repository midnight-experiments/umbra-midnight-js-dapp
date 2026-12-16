// A DApp Connector 4.1 wallet that answers in-process, for tests: it records every call, asks the dApp's key material
// provider for each circuit it proves, "proves" with empty proof bytes, balances as the Umbra web client does (an intent
// of its own merged in at the lowest segment the transaction leaves free, where the real wallet puts its Dust fee; here
// the intent is empty), binds, and hands each submitted transaction to a callback that plays the chain. Each method can
// be made to fail once with a connector error.

import { type Binding, CostModel, Intent, type Proof, type SignatureEnabled, Transaction, ZswapSecretKeys } from "@midnight-ntwrk/midnight-js-protocol/v9";
import type { APIError, ConnectedAPI, ErrorCode, InitialAPI, KeyMaterialProvider, ProvingProvider } from "@midnightntwrk/dapp-connector-api";
import { ShieldedAddress, ShieldedCoinPublicKey, ShieldedEncryptionPublicKey } from "@midnightntwrk/wallet-sdk-address-format";

export type FinalTransaction = Transaction<SignatureEnabled, Proof, Binding>;

export type WalletCall = { readonly method: string; readonly args: readonly unknown[] };

const toHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (hex: string): Uint8Array => Uint8Array.from({ length: hex.length / 2 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
/** The wallet takes hex with or without `0x`, and answers without. */
const fromWalletHex = (hex: string): Uint8Array => fromHex(hex.startsWith("0x") ? hex.slice(2) : hex);

/** The lowest segment from 1 up that the transaction's intents leave free. */
export const lowestFreeSegment = (tx: { intents?: Map<number, unknown> | undefined }): number => {
  let segment = 1;
  while (tx.intents?.has(segment) === true) segment += 1;
  return segment;
};

/**
 * The wallet's own intent at `segment`, proven: an empty intent stands for the Dust fee intent the real wallet adds.
 * It holds no proof, so proving it asks the provider nothing.
 */
const feeIntentAt = async (networkId: string, segment: number) => {
  const unproven = Transaction.fromParts(networkId, undefined, undefined, Intent.new(new Date(Date.now() + 3_600_000)));
  const intent = unproven.intents?.get(1);
  if (intent === undefined) throw new Error("Transaction.fromParts made no intent");
  unproven.intents = new Map([[segment, intent]]);
  const refuse = async (): Promise<never> => {
    throw new Error("an empty intent has nothing to prove");
  };
  return unproven.prove({ check: refuse, prove: refuse, lookupKey: refuse }, CostModel.initialCostModel());
};

/** `Proof(vec![])` serialized with its tag, as the ledger reads a prover's answer. */
const EMPTY_PROOF = new Uint8Array([...new TextEncoder().encode("midnight:proof[v5]:"), 0]);

/**
 * Balances a proven, unbound transaction (hex, with or without `0x`) as the wallet does, without the Dust: its own
 * intent at the lowest free segment, merged, then bound. Answers hex without `0x`.
 */
export const balanceLikeTheWallet = async (networkId: string, hex: string) => {
  const unbound = Transaction.deserialize("signature", "proof", "pre-binding", fromWalletHex(hex));
  const feeSegment = lowestFreeSegment(unbound);
  const merged = unbound.merge(await feeIntentAt(networkId, feeSegment)).bind();
  return { tx: toHex(merged.serialize()), feeSegment, identifiers: merged.identifiers(), dappIdentifiers: unbound.identifiers() };
};

/** A submitted transaction (hex, with or without `0x`) as the chain takes it. */
export const finalTransaction = (hex: string): FinalTransaction => Transaction.deserialize("signature", "proof", "binding", fromWalletHex(hex));

export const connectorError =(code: ErrorCode, reason: string): APIError =>
  Object.assign(new Error(reason), { type: "DAppConnectorAPIError" as const, code, reason });

export class StandInWallet {
  readonly calls: WalletCall[] = [];
  /** Key material the wallet asked the dApp for, as `call(location)`. */
  readonly asks: string[] = [];
  /** Per balanced transaction: the segment of the wallet's intent and the balanced transaction's identifiers. */
  readonly balanced: { readonly feeSegment: number; readonly identifiers: readonly string[]; readonly dappIdentifiers: readonly string[] }[] = [];
  readonly #failures = new Map<string, APIError>();
  readonly #keys = ZswapSecretKeys.fromSeed(new Uint8Array(32).fill(7));
  #networkId: string | undefined;

  constructor(
    /** Called with each transaction `submitTransaction` receives; a throw is the node's refusal. */
    readonly onSubmit: (tx: FinalTransaction) => void,
    readonly identity: { name: string; icon: string; rdns: string; apiVersion: string } = {
      name: "Stand-in wallet",
      icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E",
      rdns: "test.stand-in",
      apiVersion: "4.1.0",
    },
  ) {}

  /** The next call of `method` fails with this connector error. */
  failNext(method: string, code: ErrorCode, reason: string): void {
    this.#failures.set(method, connectorError(code, reason));
  }

  methods(): string[] {
    return this.calls.map((c) => c.method);
  }

  #enter(method: string, args: readonly unknown[]): void {
    this.calls.push({ method, args });
    const failure = this.#failures.get(method);
    if (failure !== undefined) {
      this.#failures.delete(method);
      throw failure;
    }
  }

  #provingProvider(keyMaterial: KeyMaterialProvider): ProvingProvider {
    // What a real prover needs: the ZKIR to check, the keys and the ZKIR to prove.
    const material = async (location: string, calls: readonly ("getZKIR" | "getProverKey" | "getVerifierKey")[]): Promise<void> => {
      for (const call of calls) {
        const bytes = await keyMaterial[call](location);
        if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw connectorError("InternalError", `no ${call} for ${location}`);
        this.asks.push(`${call}(${location})`);
      }
    };
    return {
      // The ledger reads one entry per transcript operation: `undefined` keeps the operation, a number inserts that
      // many no-ops before it. Every operation is kept; entries past the last operation are not read, and a preimage
      // holds fewer operations than bytes.
      check: async (preimage, keyLocation) => {
        this.#enter("check", [preimage, keyLocation]);
        await material(keyLocation, ["getZKIR"]);
        return Array.from({ length: preimage.length }, () => undefined);
      },
      // An empty proof in the ledger's tagged encoding; it is accepted as a proof, and would not verify.
      prove: async (preimage, keyLocation, overwriteBindingInput) => {
        this.#enter("prove", [preimage, keyLocation, overwriteBindingInput]);
        await material(keyLocation, ["getProverKey", "getVerifierKey", "getZKIR"]);
        return EMPTY_PROOF.slice();
      },
    };
  }

  readonly initialAPI = (): InitialAPI => ({
    ...this.identity,
    connect: async (networkId: string): Promise<ConnectedAPI> => {
      this.#enter("connect", [networkId]);
      this.#networkId = networkId;
      return this.#connected();
    },
  });

  #connected(): ConnectedAPI {
    const networkId = this.#networkId as string;
    const refuse = (method: string) => async (...args: unknown[]): Promise<never> => {
      this.#enter(method, args);
      throw connectorError("InvalidRequest", `${method} is not implemented by the stand-in wallet`);
    };
    const coin = ShieldedCoinPublicKey.fromHexString(this.#keys.coinPublicKey);
    const encryption = ShieldedEncryptionPublicKey.fromHexString(this.#keys.encryptionPublicKey);
    return {
      getShieldedAddresses: async () => {
        this.#enter("getShieldedAddresses", []);
        return {
          shieldedAddress: ShieldedAddress.codec.encode(networkId, new ShieldedAddress(coin, encryption)).asString(),
          shieldedCoinPublicKey: ShieldedCoinPublicKey.codec.encode(networkId, coin).asString(),
          shieldedEncryptionPublicKey: ShieldedEncryptionPublicKey.codec.encode(networkId, encryption).asString(),
        };
      },
      getProvingProvider: async (keyMaterial) => {
        this.#enter("getProvingProvider", [keyMaterial]);
        return this.#provingProvider(keyMaterial);
      },
      balanceUnsealedTransaction: async (tx, options) => {
        this.#enter("balanceUnsealedTransaction", [tx, options]);
        const balanced = await balanceLikeTheWallet(networkId, tx);
        this.balanced.push(balanced);
        return { tx: balanced.tx };
      },
      submitTransaction: async (tx) => {
        this.#enter("submitTransaction", [tx]);
        this.onSubmit(finalTransaction(tx));
      },
      getConfiguration: async () => {
        this.#enter("getConfiguration", []);
        // An official indexer: a page that read it would not reach the test's UmbraDB.
        return { indexerUri: "https://indexer.example.org/api/v4/graphql", indexerWsUri: "wss://indexer.example.org/api/v4/graphql/ws", substrateNodeUri: "wss://node.example.org", networkId };
      },
      getConnectionStatus: async () => {
        this.#enter("getConnectionStatus", []);
        return { status: "connected", networkId };
      },
      hintUsage: async (methods) => {
        this.#enter("hintUsage", [methods]);
      },
      getShieldedBalances: refuse("getShieldedBalances"),
      getUnshieldedBalances: refuse("getUnshieldedBalances"),
      getDustBalance: refuse("getDustBalance"),
      getUnshieldedAddress: refuse("getUnshieldedAddress"),
      getDustAddress: refuse("getDustAddress"),
      getTxHistory: refuse("getTxHistory"),
      balanceSealedTransaction: refuse("balanceSealedTransaction"),
      makeTransfer: refuse("makeTransfer"),
      makeIntent: refuse("makeIntent"),
      signData: refuse("signData"),
    };
  }
}

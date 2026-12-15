// OpenZeppelin's confidential fungible token (CFT) as `contracts/cft/CftToken.compact` wraps it: circuits `register`,
// `mint` (one minter, fixed at deploy), `transfer`, `sweep`, `clearMemos` and `publishMetadata` (MIP-0018).
//
// An account is two secrets: `secretKey` (its account id is persistentHash(secretKey)) and `encryptionKey` (its
// ElGamal key). The page makes them at random and keeps them as the account's private state in the private state
// store, so the witnesses read them from the private state of the account a call runs as. Balances are ElGamal
// ciphertexts in the contract's state; the page decrypts them with the account's key.

import { CompiledContract } from "@midnight-ntwrk/midnight-js-protocol/v9/compact-js";
import {
  CompactTypeBytes,
  CompactTypeVector,
  ContractState,
  type JubjubPoint,
  persistentHash,
  type WitnessContext,
} from "@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime";
import type { PublicDataProvider } from "@midnight-ntwrk/midnight-js-types";

import { Contract, type Ledger, ledger } from "../../../contracts/cft/managed/contract/index.js";
import { decryptToPoint, discreteLog, secretToScalar } from "./oz-cft/decrypt.js";
import { type CftHoldings, holdingsOf } from "./oz-cft/holdings.js";
import { pointOf } from "./oz-cft/jubjub.js";
import { type CftState, readCftState } from "./oz-cft/state.js";

/** Where the page serves the CFT's compiler output (keys, ZKIR, manifest), relative to its origin. */
export const CFT_ZK_PATH = "/zk/cft/";

export const CFT_CIRCUITS = ["register", "mint", "publishMetadata", "transfer", "sweep", "clearMemos"] as const;
export type CftCircuit = (typeof CFT_CIRCUITS)[number];

export type CftAccountName = "A" | "B";

/** An account's private state: its secrets as hex, and the amounts the page last knew (decimal), as hints. */
export type CftPrivateState = {
  readonly secretKey: string;
  readonly encryptionKey: string;
  readonly known?: { readonly spendable?: string; readonly pending?: string };
};

export const privateStateIdOf = (account: CftAccountName): string => `cft-account-${account.toLowerCase()}`;

const toHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export const fromHex = (hex: string): Uint8Array => {
  if (!/^([0-9a-f]{2})*$/.test(hex)) throw new Error(`not lowercase hex: ${hex.slice(0, 16)}…`);
  return Uint8Array.from({ length: hex.length / 2 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
};

/** A new account: two secrets from the platform's random source. */
export const newAccount = (): CftPrivateState => ({
  secretKey: toHex(crypto.getRandomValues(new Uint8Array(32))),
  encryptionKey: toHex(crypto.getRandomValues(new Uint8Array(32))),
});

/** `Utils.computeAccountId`: persistentHash<Vector<1, Bytes<32>>>([sk]), as lowercase hex. */
export const accountIdOf = (state: CftPrivateState): string =>
  toHex(persistentHash(new CompactTypeVector(1, new CompactTypeBytes(32)), [fromHex(state.secretKey)]));

export const scalarOf = (state: CftPrivateState): bigint => secretToScalar(fromHex(state.encryptionKey));

const ctKey = (ct: { c1: JubjubPoint; c2: JubjubPoint }): string => [ct.c1.x, ct.c1.y, ct.c2.x, ct.c2.y].map((n) => n.toString(16)).join(":");

/** Plaintexts the page already knows, by account encryption key, then by ciphertext. */
const plaintexts = new Map<string, Map<string, bigint>>();

/** Tells the balance witness the plaintext of a ciphertext of this account, so it needs no search. */
export const rememberPlaintext = (state: CftPrivateState, ct: { c1: JubjubPoint; c2: JubjubPoint }, value: bigint): void => {
  let known = plaintexts.get(state.encryptionKey);
  if (known === undefined) {
    known = new Map();
    plaintexts.set(state.encryptionKey, known);
  }
  known.set(ctKey(ct), value);
};

/** The plaintext of one of the account's balance ciphertexts: remembered, a known amount, or a search up to 2^32. */
const plaintextOf = (state: CftPrivateState, ct: { c1: JubjubPoint; c2: JubjubPoint }): bigint => {
  const remembered = plaintexts.get(state.encryptionKey)?.get(ctKey(ct));
  if (remembered !== undefined) return remembered;
  const hints = [state.known?.spendable, state.known?.pending].filter((v): v is string => v !== undefined).map(BigInt);
  const value = discreteLog(decryptToPoint({ c1: pointOf(ct.c1), c2: pointOf(ct.c2) }, scalarOf(state)), { candidates: hints });
  if (value === null) throw new Error("wit_PlaintextBalance: the balance is past the 2^32 search");
  rememberPlaintext(state, ct, value);
  return value;
};

type Ctx = WitnessContext<Ledger, CftPrivateState>;

const witnesses = {
  wit_ConfidentialTokenSK: ({ privateState }: Ctx): [CftPrivateState, Uint8Array] => [privateState, fromHex(privateState.secretKey)],
  wit_ConfidentialTokenEK: ({ privateState }: Ctx): [CftPrivateState, Uint8Array] => [privateState, fromHex(privateState.encryptionKey)],
  wit_MinterSK: ({ privateState }: Ctx): [CftPrivateState, Uint8Array] => [privateState, fromHex(privateState.secretKey)],
  wit_PlaintextBalance: ({ privateState }: Ctx, ct: { c1: JubjubPoint; c2: JubjubPoint }): [CftPrivateState, bigint] => [
    privateState,
    plaintextOf(privateState, ct),
  ],
  // Fresh for every call: a reused seed leaks amounts.
  wit_RandomnessSeed: ({ privateState }: Ctx): [CftPrivateState, Uint8Array] => [privateState, crypto.getRandomValues(new Uint8Array(32))],
};

/** The compiled CFT. The asset path is required by the type; in a page the keys come from the zk config provider. */
export const compiledCft = CompiledContract.make<Contract<CftPrivateState>>("CftToken", Contract<CftPrivateState>).pipe(
  CompiledContract.withWitnesses(witnesses),
  CompiledContract.withCompiledFileAssets(CFT_ZK_PATH),
);

export type TokenRead = { readonly ledger: Ledger; readonly cft: CftState };

/** The token's state as the public data provider reads it now, or `undefined` when it finds no such contract. */
export const readToken = async (publicData: PublicDataProvider, address: string): Promise<TokenRead | undefined> => {
  const read = await publicData.queryContractState(address);
  if (read === null) return undefined;
  const state = read.contractState.deserialize({ v9: ContractState });
  // The CFT's fields start the contract's state; the wrapper's own field follows them.
  return { ledger: ledger(state.data), cft: readCftState(state.data.state, 0) };
};

/** The account's amounts decrypted with its key, trying its last known amounts first; null when not registered. */
export const holdingsOfAccount = (token: TokenRead, state: CftPrivateState): CftHoldings | null =>
  holdingsOf(token.cft, scalarOf(state), {
    spendableHints: state.known?.spendable === undefined ? [] : [BigInt(state.known.spendable)],
    pendingHints: state.known?.pending === undefined ? [] : [BigInt(state.known.pending)],
  });

export { type CftHoldings };

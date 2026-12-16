// The CFT's actions as the page runs them, for two accounts A and B whose secrets the private state store keeps: A
// deploys the token and is its minter. Each action checks what the contract would refuse first, with a plain message,
// and records the account's amounts afterwards as hints for the next decryption.

import { deployContract, findDeployedContract } from "@midnight-ntwrk/midnight-js-contracts";
import type { ContractEventQueryFilter, MidnightProviders, PublicDataProvider } from "@midnight-ntwrk/midnight-js-types";

import { getAllContractEvents } from "../../umbradb-provider/index.js";
import { type Classified, classifyEvent, type CommonFields, commonFieldRecords, commonFields, type Decoded, encodePayload, KIND } from "./mip0018.js";
import {
  accountIdOf,
  type CftAccountName,
  type CftCircuit,
  type CftHoldings,
  type CftPrivateState,
  compiledCft,
  fromHex,
  holdingsOfAccount,
  newAccount,
  privateStateIdOf,
  readToken,
  rememberPlaintext,
  type TokenRead,
} from "./token.js";

export type CftProviders = MidnightProviders<CftCircuit, string, CftPrivateState>;

/** `pad(32, "cft-client:token")`: the MIP-0018 identity of a CftToken's one token. */
export const TOKEN_DOMAIN = (() => {
  const out = new Uint8Array(32);
  out.set(new TextEncoder().encode("cft-client:token"));
  return out;
})();

export type TokenMetadata = { readonly name: string; readonly symbol: string; readonly decimals: number };

/** The MIP-0018 payload of the token's identity; throws naming the rule a field breaks. */
export const metadataPayload = ({ name, symbol, decimals }: TokenMetadata): Uint8Array => {
  try {
    return encodePayload(TOKEN_DOMAIN, KIND.contractToken, commonFieldRecords(name, symbol, decimals));
  } catch (error) {
    throw new Error(`MIP-0018 metadata: ${error instanceof Error ? error.message : String(error)}`);
  }
};

type Accepted = Extract<Decoded, { result: "accept" }>;
export type MetadataEvent = { readonly id: number; readonly payload: Uint8Array; readonly decoded: Classified };
export type MetadataRead = {
  readonly events: readonly MetadataEvent[];
  /** Each identity's fields, from its accepted payloads in chain order. */
  readonly identities: readonly { readonly domainSep: string; readonly kind: number; readonly fields: CommonFields }[];
};

/** The contract's MIP-0018 events, from its `Misc` events, optionally of one transaction, read through `events`. */
export const readMetadata = async (events: Pick<PublicDataProvider, "queryContractEvents">, address: string, transactionHash?: string): Promise<MetadataRead> => {
  const filter: ContractEventQueryFilter = { contractAddress: address, types: ["Misc"], ...(transactionHash === undefined ? {} : { transactionHash }) };
  const found: MetadataEvent[] = [];
  for await (const e of getAllContractEvents(events, filter)) {
    if (e.eventType !== "Misc") continue;
    const payload = fromHex(e.payload);
    const decoded = classifyEvent(e.eventType, fromHex(e.name), payload);
    if (decoded.result !== "ignore") found.push({ id: e.id, payload, decoded });
  }
  const byIdentity = new Map<string, Accepted[]>();
  for (const { decoded } of found) {
    if (decoded.result !== "accept") continue;
    const key = `${Array.from(decoded.domainSep, (b) => b.toString(16).padStart(2, "0")).join("")}:${decoded.kind}`;
    byIdentity.set(key, [...(byIdentity.get(key) ?? []), decoded]);
  }
  const identities: MetadataRead["identities"][number][] = [];
  for (const [key, payloads] of byIdentity) {
    const fields = commonFields(payloads);
    const [domainSep, kind] = key.split(":") as [string, string];
    if (fields !== null) identities.push({ domainSep, kind: Number(kind), fields });
  }
  return { events: found, identities };
};

const deploy = (providers: CftProviders, metadata: TokenMetadata, minter: CftPrivateState) =>
  deployContract(providers, {
    compiledContract: compiledCft,
    args: [metadata.name, metadata.symbol, BigInt(metadata.decimals), fromHex(accountIdOf(minter))],
    privateStateId: privateStateIdOf("A"),
    initialPrivateState: minter,
  });

const attach = (providers: CftProviders, contractAddress: string, account: CftAccountName, initialPrivateState?: CftPrivateState) =>
  findDeployedContract(providers, {
    compiledContract: compiledCft,
    contractAddress,
    privateStateId: privateStateIdOf(account),
    ...(initialPrivateState === undefined ? {} : { initialPrivateState }),
  });

type Handle = Awaited<ReturnType<typeof deploy>> | Awaited<ReturnType<typeof attach>>;

/** What a call left on chain. */
export type CallResult = { readonly circuit: CftCircuit; readonly account: CftAccountName; readonly txHash: string; readonly blockHeight: number };

export type Balance = { readonly account: CftAccountName; readonly accountId: string; readonly holdings: CftHoldings | null };

const checkMetadata = ({ name, symbol, decimals }: TokenMetadata): void => {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) throw new Error("decimals is a whole number from 0 to 18");
  metadataPayload({ name, symbol, decimals });
};

export const checkAmount = (value: bigint): bigint => {
  if (value <= 0n || value >= 1n << 128n) throw new Error("an amount is between 1 and 2^128 - 1 of the token's smallest unit");
  return value;
};

/** One deployed CFT and the page's two accounts on it. */
export class CftClient {
  readonly #handles = new Map<CftAccountName, Handle>();

  private constructor(
    readonly providers: CftProviders,
    readonly publicData: PublicDataProvider,
    readonly address: string,
    readonly deployTxHash: string,
  ) {}

  /** Deploys a token with a new account A, kept in the private state store, as its minter. */
  static async deploy(providers: CftProviders, publicData: PublicDataProvider, metadata: TokenMetadata): Promise<CftClient> {
    checkMetadata(metadata);
    const deployed = await deploy(providers, metadata, newAccount());
    const client = new CftClient(providers, publicData, deployed.deployTxData.public.contractAddress, deployed.deployTxData.public.txHash);
    client.#handles.set("A", deployed);
    return client;
  }

  /**
   * Attaches to a deployed token. Each account whose secrets the store holds for it is attached with them; an
   * account it holds none for is created only by {@link register} (B) — A's secrets exist only where A deployed.
   */
  static async attach(providers: CftProviders, publicData: PublicDataProvider, address: string): Promise<CftClient> {
    const stored = providers.privateStateProvider.forContract(address);
    const found = await Promise.all((["A", "B"] as const).map(async (account) => [account, await stored.get(privateStateIdOf(account))] as const));
    const held = found.filter(([, state]) => state !== null).map(([account]) => account);
    if (held.length === 0) throw new Error(`this browser's private state store holds no account of token ${address}: deploy one here, or use the browser that did`);
    let client: CftClient | undefined;
    for (const account of held) {
      const handle = await attach(providers, address, account);
      client ??= new CftClient(providers, publicData, address, handle.deployTxData.public.txHash);
      client.#handles.set(account, handle);
    }
    return client as CftClient;
  }

  /** The accounts this client holds secrets for. */
  accounts(): CftAccountName[] {
    return [...this.#handles.keys()].sort();
  }

  async #state(account: CftAccountName): Promise<CftPrivateState> {
    const state = (await this.providers.privateStateProvider.forContract(this.address).get(privateStateIdOf(account))) as CftPrivateState | null;
    if (state === null) throw new Error(`the private state store holds no secrets for account ${account} of this token`);
    return state;
  }

  #handle(account: CftAccountName): Handle {
    const handle = this.#handles.get(account);
    if (handle === undefined) throw new Error(`account ${account} has no secrets on this token in this browser${account === "B" ? ": register B first" : ""}`);
    return handle;
  }

  async read(): Promise<TokenRead> {
    const token = await readToken(this.publicData, this.address);
    if (token === undefined) throw new Error(`the page's UmbraDB has no contract at ${this.address}`);
    return token;
  }

  async accountId(account: CftAccountName): Promise<string> {
    return accountIdOf(await this.#state(account));
  }

  /** The amounts of every account this client holds, decrypted in the page. */
  async balances(): Promise<Balance[]> {
    const token = await this.read();
    return Promise.all(
      this.accounts().map(async (account) => {
        const state = await this.#state(account);
        return { account, accountId: accountIdOf(state), holdings: holdingsOfAccount(token, state) };
      }),
    );
  }

  async #holdings(account: CftAccountName): Promise<{ token: TokenRead; state: CftPrivateState; holdings: CftHoldings | null }> {
    const token = await this.read();
    const state = await this.#state(account);
    return { token, state, holdings: holdingsOfAccount(token, state) };
  }

  /** Records the account's amounts after an action: `expected` first as hints, then what decrypts. */
  async #settle(account: CftAccountName, expected: CftPrivateState["known"]): Promise<void> {
    const states = this.providers.privateStateProvider.forContract(this.address);
    const id = privateStateIdOf(account);
    const state = await this.#state(account);
    const hinted: CftPrivateState = { ...state, known: { ...state.known, ...expected } };
    const holdings = holdingsOfAccount(await this.read(), hinted);
    const known = {
      ...hinted.known,
      ...(holdings?.spendable == null ? {} : { spendable: holdings.spendable.toString() }),
      ...(holdings?.pending == null ? {} : { pending: holdings.pending.toString() }),
    };
    await states.set(id, { ...state, known });
  }

  #result(circuit: CftCircuit, account: CftAccountName, tx: { public: { txHash: string; blockHeight: number } }): CallResult {
    return { circuit, account, txHash: tx.public.txHash, blockHeight: tx.public.blockHeight };
  }

  /** Registers an account; B's secrets are made and stored here the first time. */
  async register(account: CftAccountName): Promise<CallResult> {
    if (!this.#handles.has(account)) {
      if (account === "A") this.#handle("A");
      this.#handles.set(account, await attach(this.providers, this.address, account, newAccount()));
    }
    const { holdings } = await this.#holdings(account);
    if (holdings !== null) throw new Error(`account ${account} (${holdings.account}) is already registered`);
    const tx = await this.#handle(account).callTx.register();
    await this.#settle(account, { spendable: "0", pending: "0" });
    return this.#result("register", account, tx);
  }

  /** Mints to an account's pending amount; the minter (A) calls it. */
  async mint(to: CftAccountName, value: bigint): Promise<CallResult> {
    checkAmount(value);
    const { token } = await this.#holdings("A");
    const minter = await this.accountId("A");
    if (Array.from(token.ledger.minter, (b) => b.toString(16).padStart(2, "0")).join("") !== minter) throw new Error("account A is not this token's minter");
    const recipient = await this.#holdings(to);
    if (recipient.holdings === null) throw new Error(`account ${to} is not registered`);
    const tx = await this.#handle("A").callTx.mint(fromHex(recipient.holdings.account), value);
    const pending = recipient.holdings.pending;
    await this.#settle(to, pending === null ? {} : { pending: (pending + value).toString() });
    return this.#result("mint", "A", tx);
  }

  /** Sends from one account's spendable amount to the other's pending amount. */
  async transfer(from: CftAccountName, to: CftAccountName, value: bigint): Promise<CallResult> {
    checkAmount(value);
    if (from === to) throw new Error("send to the other account");
    const sender = await this.#holdings(from);
    if (sender.holdings === null) throw new Error(`account ${from} is not registered`);
    const recipient = await this.#holdings(to);
    if (recipient.holdings === null) throw new Error(`account ${to} is not registered`);
    const spendable = sender.holdings.spendable;
    if (spendable === null) throw new Error(`account ${from}'s spendable amount is past the 2^32 search`);
    if (spendable < value) {
      const pending = sender.holdings.pending;
      throw new Error(`account ${from} can spend ${spendable}${pending ? `; ${pending} is pending: sweep first` : ""}`);
    }
    // The circuit asks the plaintext of the sender's balance ciphertext: the page knows it from the decryption above.
    rememberPlaintext(sender.state, sender.token.ledger.CFT__balances.lookup(fromHex(sender.holdings.account)), spendable);
    const tx = await this.#handle(from).callTx.transfer(fromHex(recipient.holdings.account), value);
    await this.#settle(from, { spendable: (spendable - value).toString() });
    const pending = recipient.holdings.pending;
    await this.#settle(to, pending === null ? {} : { pending: (pending + value).toString() });
    return this.#result("transfer", from, tx);
  }

  /** Moves an account's pending amount into its spendable amount. */
  async sweep(account: CftAccountName): Promise<CallResult> {
    const { holdings } = await this.#holdings(account);
    if (holdings === null) throw new Error(`account ${account} is not registered`);
    if (holdings.pending === 0n) throw new Error(`account ${account} has nothing pending`);
    const tx = await this.#handle(account).callTx.sweep();
    const known = holdings.spendable !== null && holdings.pending !== null ? { spendable: (holdings.spendable + holdings.pending).toString(), pending: "0" } : { pending: "0" };
    await this.#settle(account, known);
    return this.#result("sweep", account, tx);
  }

  /** Deletes an account's credit memos; only once both its amounts are known, since memos are how they are found. */
  async clearMemos(account: CftAccountName): Promise<CallResult> {
    const { token, holdings } = await this.#holdings(account);
    if (holdings === null) throw new Error(`account ${account} is not registered`);
    if (holdings.spendable === null || holdings.pending === null) throw new Error(`account ${account}'s amounts are not all known: clearing its memos could lock them`);
    if (holdings.credits.length === 0) throw new Error(`account ${account} has no memos`);
    await this.#settle(account, { spendable: holdings.spendable.toString(), pending: holdings.pending.toString() });
    const epoch = token.ledger.CFT__creditEpochs.lookup(fromHex(holdings.account)).read();
    const tx = await this.#handle(account).callTx.clearMemos(epoch);
    await this.#settle(account, {});
    return this.#result("clearMemos", account, tx);
  }

  /**
   * Publishes the token's MIP-0018 metadata (minter only), then reads the event back through the public data
   * provider's events, filtered by the transaction's hash, and checks it is the payload sent.
   */
  async publishMetadata(metadata: TokenMetadata): Promise<CallResult & { readonly metadata: MetadataRead }> {
    checkMetadata(metadata);
    const payload = metadataPayload(metadata);
    const tx = await this.#handle("A").callTx.publishMetadata(payload);
    const result = this.#result("publishMetadata", "A", tx);
    const read = await readMetadata(this.publicData, this.address, result.txHash);
    const [event] = read.events;
    if (read.events.length !== 1 || event?.decoded.result !== "accept") {
      throw new Error(`the events of transaction ${result.txHash} hold ${read.events.length} MIP-0018 event(s), not the one accepted event sent`);
    }
    const full = new Uint8Array(payload.length);
    full.set(event.payload.subarray(0, payload.length));
    if (event.payload.length > payload.length || full.some((b, i) => b !== payload[i])) throw new Error(`the MIP-0018 event of ${result.txHash} differs from the payload sent`);
    return { ...result, metadata: read };
  }
}

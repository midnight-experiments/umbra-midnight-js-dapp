// The CFT through the page's providers and a stand-in connector wallet: deploy, register two accounts, mint, sweep,
// transfer, both balances decrypted in the page, clearMemos, publishMetadata read back through the provider's events by
// transaction hash, and attach after a reload with the secrets still in the private state store. The chain is the
// UmbraDB route mock fed by the stand-in's submissions; proofs are the stand-in's empty proofs.
//
// The page's origin is played by `cftOrigin`: the committed compiler output, with each prover key replaced by a few
// bytes and the integrity manifest rewritten to certify them, so the full key set (349 MB) is not needed.

import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { LedgerParameters } from "@midnight-ntwrk/midnight-js-protocol/v9";
import { MemoryLevel } from "memory-level";
import { beforeEach, describe, expect, it } from "vitest";

import { ConnectorErrorLog, recordingConnectedAPI } from "../src/connector-errors.js";
import { CftClient, type CftProviders, readMetadata } from "../src/contracts/cft/client.js";
import { CFT_CIRCUITS, privateStateIdOf } from "../src/contracts/cft/token.js";
import { openSession, type SessionEvent } from "../src/providers.js";
import { MockUmbraDB } from "./mock-umbradb.js";
import { StandInWallet } from "./stand-in-wallet.js";
import { TestChain } from "./test-chain.js";

const NETWORK = "undeployed";
const ORIGIN = "http://page.test";
const ZK_URL = `${ORIGIN}/zk/cft/`;
const MANAGED = join(import.meta.dirname, "../contracts/cft/managed");
const PASSWORD = "Correct-Horse-Battery-9";

const fakeProverKey = (circuit: string): Uint8Array => new TextEncoder().encode(`stand-in prover key of ${circuit}`);
const sha256Hex = async (bytes: Uint8Array): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>)), (b) => b.toString(16).padStart(2, "0")).join("");

/** The committed manifest, certifying the stand-in prover keys in place of the real ones. */
const manifest = (async () => {
  const json = JSON.parse(await readFile(join(MANAGED, "compiler/contract-manifest.json"), "utf8")) as { keys: Record<string, { size: number; hash: string }> };
  for (const circuit of CFT_CIRCUITS) {
    const bytes = fakeProverKey(circuit);
    json.keys[`${circuit}.prover`] = { ...json.keys[`${circuit}.prover`], size: bytes.length, hash: await sha256Hex(bytes) } as { size: number; hash: string };
  }
  return new TextEncoder().encode(JSON.stringify(json));
})();

/** The page's origin serving `/zk/cft/`; records every path asked, and answers 404 for the paths in `missing`. */
const cftOrigin = () => {
  const fetched: string[] = [];
  const missing = new Set<string>();
  const fetchFn = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    fetched.push(url.pathname);
    const path = url.pathname.slice("/zk/cft/".length);
    const octets = (bytes: Uint8Array) => new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { "content-type": "application/octet-stream" } });
    if (!url.pathname.startsWith("/zk/cft/") || missing.has(url.pathname)) return new Response("not found", { status: 404, statusText: "Not Found" });
    if (path === "compiler/contract-manifest.json") return octets(await manifest);
    const prover = /^keys\/(\w+)\.prover$/.exec(path);
    if (prover !== null) return octets(fakeProverKey(prover[1] as string));
    try {
      return octets(await readFile(join(MANAGED, path)));
    } catch {
      return new Response("not found", { status: 404, statusText: "Not Found" });
    }
  }) as typeof fetch;
  return { fetchFn, fetched, missing };
};

/** IndexedDB for Node: one in-memory database per name, kept across sessions like a browser profile. */
const levelStore = () => {
  const databases = new Map<string, MemoryLevel<string, string>>();
  return (name: string) => {
    let db = databases.get(name);
    if (db === undefined) {
      db = new MemoryLevel<string, string>({ valueEncoding: "utf8" });
      databases.set(name, db);
    }
    return db as never;
  };
};

let db: MockUmbraDB;
let chain: TestChain;
let wallet: StandInWallet;
let levelFactory: ReturnType<typeof levelStore>;
let origin: ReturnType<typeof cftOrigin>;

beforeEach(() => {
  db = new MockUmbraDB(LedgerParameters.initialParameters().serialize(), 3);
  chain = new TestChain(db);
  wallet = new StandInWallet(chain.submit);
  levelFactory = levelStore();
  origin = cftOrigin();
});

/** What the page does on "Connect", then the CFT panel's providers. */
const open = async () => {
  const events: SessionEvent[] = [];
  const log = new ConnectorErrorLog();
  const connected = recordingConnectedAPI(await wallet.initialAPI().connect(NETWORK), log);
  const session = await openSession({
    connected,
    umbradbUrl: "http://umbradb.test",
    networkId: NETWORK,
    password: PASSWORD,
    umbradbFetch: db.fetch,
    zkFetch: origin.fetchFn,
    levelFactory,
    pollIntervalMs: 1000,
    onEvent: (event) => events.push(event),
  });
  const providers = (await session.providersFor(ZK_URL)) as unknown as CftProviders;
  return { session, providers, events, log };
};

const amounts = async (client: CftClient) =>
  Object.fromEntries((await client.balances()).map((b) => [b.account, b.holdings === null ? null : { spendable: b.holdings.spendable, pending: b.holdings.pending, memos: b.holdings.credits.length }]));

/** The circuits the stand-in wallet proved, in order. */
const proved = (): string[] => wallet.calls.filter((c) => c.method === "prove").map((c) => /\/(\w+)\?vk=/.exec(String(c.args[1]))?.[1] ?? "?");

describe("the CFT through a connector wallet", () => {
  it("deploys, registers two accounts, mints, sweeps, transfers, and decrypts both balances in the page", async () => {
    const { session, providers } = await open();
    const client = await CftClient.deploy(providers, session.umbra, { name: "Test Dollar", symbol: "TUSD", decimals: 2 });
    expect(client.accounts()).toEqual(["A"]);
    // A deploy is balanced and submitted; it proves nothing.
    expect(wallet.methods().slice(-2)).toEqual(["balanceUnsealedTransaction", "submitTransaction"]);
    const token = await client.read();
    expect([token.cft.name, token.cft.symbol, token.cft.decimals]).toEqual(["Test Dollar", "TUSD", 2]);
    expect(Array.from(token.ledger.minter, (b) => b.toString(16).padStart(2, "0")).join("")).toBe(await client.accountId("A"));

    await client.register("A");
    await client.register("B");
    expect(client.accounts()).toEqual(["A", "B"]);
    expect(await amounts(client)).toEqual({ A: { spendable: 0n, pending: 0n, memos: 0 }, B: { spendable: 0n, pending: 0n, memos: 0 } });
    await expect(client.register("B")).rejects.toThrow(/account B .* is already registered/);

    await client.mint("A", 1000n);
    expect((await amounts(client))["A"]).toEqual({ spendable: 0n, pending: 1000n, memos: 1 });
    await expect(client.transfer("A", "B", 250n)).rejects.toThrow(/account A can spend 0; 1000 is pending: sweep first/);
    await client.sweep("A");
    await client.transfer("A", "B", 250n);
    expect(await amounts(client)).toEqual({ A: { spendable: 750n, pending: 0n, memos: 1 }, B: { spendable: 0n, pending: 250n, memos: 1 } });
    await client.sweep("B");
    expect((await amounts(client))["B"]).toEqual({ spendable: 250n, pending: 0n, memos: 1 });

    await client.clearMemos("A");
    expect((await amounts(client))["A"]).toEqual({ spendable: 750n, pending: 0n, memos: 0 });
    await expect(client.clearMemos("A")).rejects.toThrow(/account A has no memos/);

    expect(proved()).toEqual(["register", "register", "mint", "sweep", "transfer", "sweep", "clearMemos"]);
    // Every call carries the wallet's fee intent; each one followed to its record.
    expect(wallet.balanced).toHaveLength(8);
  });

  it("fetches each artifact only when the wallet asks for it, a prover key once per proof, and none for the ledger", async () => {
    const { session, providers, events } = await open();
    const client = await CftClient.deploy(providers, session.umbra, { name: "Test Dollar", symbol: "TUSD", decimals: 2 });
    origin.fetched.length = 0;
    await client.register("A");
    expect(wallet.asks.map((a) => a.replace(/\(.*\)/, ""))).toEqual(["getZKIR", "getProverKey", "getVerifierKey", "getZKIR"]);
    expect(origin.fetched.filter((p) => p.endsWith(".prover"))).toEqual(["/zk/cft/keys/register.prover"]);
    // The verifier key is fetched once and kept; the ZKIR once per ask.
    expect(origin.fetched.filter((p) => p.endsWith(".verifier"))).toEqual(["/zk/cft/keys/register.verifier"]);
    expect(origin.fetched.filter((p) => p.endsWith(".bzkir"))).toEqual(["/zk/cft/zkir/register.bzkir", "/zk/cft/zkir/register.bzkir"]);
    const proverFetch = events.find((e) => e.kind === "key-material" && e.call === "getProverKey");
    expect(proverFetch).toMatchObject({ circuitId: "register", url: `${ZK_URL}keys/register.prover`, bytes: fakeProverKey("register").length });
  });

  it("fails a proof whose prover key cannot be fetched with a message naming the URL", async () => {
    const { session, providers, events } = await open();
    const client = await CftClient.deploy(providers, session.umbra, { name: "Test Dollar", symbol: "TUSD", decimals: 2 });
    origin.missing.add("/zk/cft/keys/register.prover");
    const error = await client.register("A").then(
      () => undefined,
      (e: unknown) => e,
    );
    const messages: string[] = [];
    for (let e: unknown = error; e instanceof Error; e = e.cause) messages.push(e.message);
    expect(messages.join("\n")).toContain(`the page could not fetch ${ZK_URL}keys/register.prover for getProverKey(register)`);
    expect(events.find((e) => e.kind === "key-material" && "error" in e)).toMatchObject({ url: `${ZK_URL}keys/register.prover`, error: expect.stringMatching(/404/) });
    expect(chain.submitted).toHaveLength(1);
  });

  it("publishes the token's MIP-0018 metadata and reads it back through the provider's events by transaction hash", async () => {
    const { session, providers } = await open();
    const client = await CftClient.deploy(providers, session.umbra, { name: "Test Dollar", symbol: "TUSD", decimals: 2 });
    const first = await client.publishMetadata({ name: "Test Dollar", symbol: "TUSD", decimals: 2 });
    const renamed = await client.publishMetadata({ name: "Test Dollar 2", symbol: "TUSD2", decimals: 2 });
    expect(proved()).toEqual(["publishMetadata", "publishMetadata"]);

    // Each read by transaction hash gives that transaction's one event.
    expect(first.metadata.identities).toEqual([
      { domainSep: `${Buffer.from("cft-client:token").toString("hex")}${"00".repeat(16)}`, kind: 3, fields: { name: "Test Dollar", symbol: "TUSD", decimals: 2n, unusable: [] } },
    ]);
    expect(renamed.metadata.identities[0]?.fields).toMatchObject({ name: "Test Dollar 2", symbol: "TUSD2" });
    const byHash = await readMetadata(session.umbra, client.address, first.txHash);
    expect(byHash.events).toHaveLength(1);
    expect(db.requestsTo("/mod-chain/v1/transaction").some((r) => r.endsWith(`hash=0x${first.txHash}`))).toBe(true);

    // Without a hash, both events apply in chain order: the identity carries the later name.
    const all = await readMetadata(session.umbra, client.address);
    expect(all.events.map((e) => e.decoded.result)).toEqual(["accept", "accept"]);
    expect(all.identities[0]?.fields).toMatchObject({ name: "Test Dollar 2", symbol: "TUSD2", decimals: 2n });
    expect(all.events[0]!.id).toBeLessThan(all.events[1]!.id);
  });

  it("attaches after a reload with both accounts' secrets from the private state store, and keeps going", async () => {
    const first = await open();
    const client = await CftClient.deploy(first.providers, first.session.umbra, { name: "Test Dollar", symbol: "TUSD", decimals: 2 });
    await client.register("A");
    await client.register("B");
    await client.mint("A", 500n);
    await client.sweep("A");
    await client.transfer("A", "B", 200n);
    const secretsBefore = await first.providers.privateStateProvider.forContract(client.address).get(privateStateIdOf("B"));

    // A reload: a new connection and new providers over the same browser store.
    const second = await open();
    const again = await CftClient.attach(second.providers, second.session.umbra, client.address);
    expect(again.accounts()).toEqual(["A", "B"]);
    expect(again.deployTxHash).toBe(client.deployTxHash);
    expect(await second.providers.privateStateProvider.forContract(client.address).get(privateStateIdOf("B"))).toEqual(secretsBefore);
    expect(await amounts(again)).toEqual({ A: { spendable: 300n, pending: 0n, memos: 1 }, B: { spendable: 0n, pending: 200n, memos: 1 } });
    await again.sweep("B");
    await again.transfer("B", "A", 50n);
    expect(await amounts(again)).toEqual({ A: { spendable: 300n, pending: 50n, memos: 2 }, B: { spendable: 150n, pending: 0n, memos: 1 } });

    // Another browser profile holds no account of the token.
    levelFactory = levelStore();
    const elsewhere = await open();
    await expect(CftClient.attach(elsewhere.providers, elsewhere.session.umbra, client.address)).rejects.toThrow(/holds no account of token/);
  });
});

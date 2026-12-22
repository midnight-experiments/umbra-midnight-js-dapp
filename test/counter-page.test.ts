// The page's wiring without a browser: the wallet list, connecting to a stand-in connector wallet found in a fake
// `window.midnight`, and the counter deployed, called and attached again through midnight-js with the page's
// providers. The chain is the UmbraDB route mock, fed by the stand-in wallet's submissions.

import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { ProviderFailedError } from "@midnight-ntwrk/midnight-js-contracts";
import { LedgerParameters } from "@midnight-ntwrk/midnight-js-protocol/v9";
import { SucceedEntirely } from "@midnight-ntwrk/midnight-js-types";
import { MemoryLevel } from "memory-level";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHANNEL, PROTOCOL_VERSION } from "../src/connector-shim/protocol.js";
import { installShim, type MessageEventLike } from "../src/connector-shim/shim.js";
import { ConnectorErrorLog, isConnectorError, recordingConnectedAPI } from "../src/connector-errors.js";
import { attachCounter, COUNTER_PRIVATE_STATE_ID, deployCounter, readRound } from "../src/contracts/counter.js";
import { describeError } from "../src/describe-error.js";
import { disconnectedText, watchDisconnection } from "../src/disconnection.js";
import { openSession, type Session, type SessionEvent } from "../src/providers.js";
import { checkSettings, DEFAULT_SETTINGS, defaultsFrom, loadSettings, recallContract, rememberContract, saveSettings } from "../src/settings.js";
import { listWallets } from "../src/wallets.js";
import { MockUmbraDB } from "./mock-umbradb.js";
import { StandInWallet } from "./stand-in-wallet.js";
import { TestChain } from "./test-chain.js";

const NETWORK = "undeployed";
const UMBRADB_URL = "http://umbradb.test";
const ZK_URL = "http://page.test/zk/counter/";
const PASSWORD = "Correct-Horse-Battery-9";
const POLL = 1000;
const HEX = /^[0-9a-f]+$/;

/** The page's origin serving `/zk/counter/` from the committed compiler output. */
const zkFetch = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input));
  if (!url.pathname.startsWith("/zk/counter/")) return new Response("not found", { status: 404 });
  try {
    const bytes = await readFile(join(import.meta.dirname, "../contracts/counter/managed", url.pathname.slice("/zk/counter/".length)));
    return new Response(bytes, { headers: { "content-type": "application/octet-stream" } });
  } catch {
    return new Response("not found", { status: 404 });
  }
}) as typeof fetch;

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

beforeEach(() => {
  db = new MockUmbraDB(LedgerParameters.initialParameters().serialize(), 3);
  chain = new TestChain(db);
  wallet = new StandInWallet(chain.submit);
  levelFactory = levelStore();
});

/** What the page does on "Connect": find the wallet in `window.midnight`, connect, wrap, open the session. */
const connectAndOpen = async (midnight: Record<string, unknown>, key: string, events: SessionEvent[] = []) => {
  const entry = listWallets(midnight).find((w) => w.key === key);
  if (entry === undefined) throw new Error(`no wallet ${key}`);
  const log = new ConnectorErrorLog();
  const connected = recordingConnectedAPI(await entry.api.connect(NETWORK), log);
  const session = await openSession({
    connected,
    umbradbUrl: UMBRADB_URL,
    networkId: NETWORK,
    password: PASSWORD,
    umbradbFetch: db.fetch,
    zkFetch,
    levelFactory,
    pollIntervalMs: POLL,
    onEvent: (event) => events.push(event),
  });
  return { session, log, providers: await session.providersFor(ZK_URL) };
};

describe("the wallet list", () => {
  it("lists the DApp Connector 4.x wallets of window.midnight by name and icon, in key order", () => {
    const connect = async () => ({});
    const midnight = {
      a: { name: "Wallet A", icon: "data:image/png;base64,AA==", rdns: "a.example", apiVersion: "4.1.0", connect },
      b: { name: "Wallet B", icon: "https://b.example/icon.svg", rdns: "b.example", apiVersion: "4.0.0", connect },
      old: { name: "Old", icon: "", rdns: "old.example", apiVersion: "3.0.0", connect },
      later: { name: "Later", icon: "", rdns: "later.example", apiVersion: "5.0.0", connect },
      prefix: { name: "Prefix", icon: "", rdns: "p.example", apiVersion: "40.1", connect },
      noConnect: { name: "No connect", icon: "", rdns: "n.example", apiVersion: "4.1.0" },
      unnamed: { apiVersion: "4.1.0", connect },
      notAnObject: "4.1.0",
    };
    const wallets = listWallets(midnight);
    expect(wallets.map((w) => [w.key, w.name, w.icon, w.apiVersion])).toEqual([
      ["a", "Wallet A", "data:image/png;base64,AA==", "4.1.0"],
      ["b", "Wallet B", "https://b.example/icon.svg", "4.0.0"],
      ["unnamed", "unnamed", "", "4.1.0"],
    ]);
    expect(listWallets(undefined)).toEqual([]);
  });

  it("lists the bundled shim's Umbra web client entry beside an injected wallet", () => {
    const fakeWindow = { midnight: { injected: wallet.initialAPI() } as Record<string, unknown>, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const shim = installShim({
      walletUrl: "http://127.0.0.1:10610/connector.html",
      window: fakeWindow,
      createFrame: () => ({ contentWindow: { postMessage: vi.fn() }, hidden: true }),
    });
    const wallets = listWallets(fakeWindow.midnight);
    expect(wallets.map((w) => [w.name, w.rdns, w.apiVersion])).toEqual([
      ["Stand-in wallet", "test.stand-in", "4.1.0"],
      ["Umbra web client", "io.github.midnight-experiments.umbra-web-client", "4.1.0"],
    ]);
    expect(wallets[1]?.icon.startsWith("data:image/svg+xml,")).toBe(true);
    shim.close();
  });
});

describe("the counter through a connector wallet", () => {
  it("connects, deploys, calls each circuit and reads round through the UmbraDB provider", async () => {
    const events: SessionEvent[] = [];
    const { session, log, providers } = await connectAndOpen({ standIn: wallet.initialAPI() }, "standIn", events);
    expect(wallet.methods()).toEqual(["connect", "getShieldedAddresses", "getProvingProvider"]);
    expect(wallet.calls[0]?.args).toEqual([NETWORK]);
    expect(session.accountId).toMatch(/^mn_shield-cpk_undeployed1/);

    const deployed = await deployCounter(providers);
    const address = deployed.deployTxData.public.contractAddress;
    expect(deployed.deployTxData.public.status).toBe(SucceedEntirely);
    // The record of a transaction the page submitted carries the submitted handle, kept by keepSubmissions.
    expect(deployed.deployTxData.public.tx?.serialize()).toEqual(chain.submitted[0]?.serialize());
    expect(await readRound(session.umbra, address)).toBe(0n);

    // A deploy carries no proof: midnight-js asks the wallet only to balance and submit it.
    expect(wallet.methods().slice(3)).toEqual(["balanceUnsealedTransaction", "submitTransaction"]);
    const [balanced] = wallet.calls[3]!.args as [string, unknown];
    expect(balanced).toMatch(HEX);
    expect(balanced.length % 2).toBe(0);
    expect(wallet.calls[3]!.args[1]).toBeUndefined();

    await deployed.callTx.increment();
    expect(await readRound(session.umbra, address)).toBe(1n);
    await deployed.callTx.increment();
    expect(await readRound(session.umbra, address)).toBe(2n);
    await deployed.callTx.decrement(2n);
    expect(await readRound(session.umbra, address)).toBe(0n);
    await deployed.callTx.increment();
    await deployed.callTx.reset();
    expect(await readRound(session.umbra, address)).toBe(0n);

    // A call is checked and proved in the wallet, which asks the page for the circuit's key material by key location.
    const location = `contract:${address}/increment?vk=`;
    expect(wallet.methods().slice(5, 9)).toEqual(["check", "prove", "balanceUnsealedTransaction", "submitTransaction"]);
    expect(String(wallet.calls[5]!.args[1]).startsWith(location)).toBe(true);
    expect(typeof wallet.calls[6]!.args[2]).toBe("bigint");
    expect(wallet.asks.slice(0, 4).map((a) => a.replace(/\(.*\)/, ""))).toEqual(["getZKIR", "getProverKey", "getVerifierKey", "getZKIR"]);
    expect(wallet.asks.every((a) => a.includes(`(contract:${address}/`))).toBe(true);
    // The private state followed: privateIncrement ran once per call.
    expect(await providers.privateStateProvider.forContract(address).get(COUNTER_PRIVATE_STATE_ID)).toEqual({ privateCounter: 5 });

    // Every chain read went to the page's UmbraDB; the wallet's configuration was never asked for.
    expect(wallet.methods()).not.toContain("getConfiguration");
    expect(db.requests.length).toBeGreaterThan(0);
    expect(log.since(0)).toEqual([]);
    expect(events.filter((e) => e.kind === "submitted")).toHaveLength(6);
    expect(events.filter((e) => e.kind === "finalized").map((e) => (e.kind === "finalized" ? e.height : -1))).toEqual([3, 4, 5, 6, 7, 8]);
  });

  it("follows a balanced deploy and call by the first identifier of the transaction the wallet balanced", async () => {
    const events: SessionEvent[] = [];
    const { session, providers } = await connectAndOpen({ standIn: wallet.initialAPI() }, "standIn", events);
    const deployed = await deployCounter(providers);
    await deployed.callTx.increment();
    const submittedIds = events.flatMap((e) => (e.kind === "submitted" ? [e.txId] : []));

    // The deploy holds segment 1: the wallet's intent goes to segment 2, and the deploy's identifier stays first.
    const [deployBalance, callBalance] = wallet.balanced;
    expect(deployBalance?.feeSegment).toBe(2);
    expect(chain.submitted[0]!.intents && [...chain.submitted[0]!.intents.keys()].sort()).toEqual([1, 2]);
    expect(submittedIds[0]).toBe(deployBalance?.identifiers[0]);
    expect(deployed.deployTxData.public.txId).toBe(deployBalance?.identifiers[0]);
    expect(deployed.deployTxData.public.txHash).toBe(chain.submitted[0]!.transactionHash());

    // A call sits at a segment from 2 up: the wallet's intent takes segment 1. The balanced transaction's first
    // identifier, the submission id, is the wallet's intent's or the call's (the ledger's order is not the segments').
    expect(callBalance?.feeSegment).toBe(1);
    const callSegments = [...(chain.submitted[1]!.intents?.keys() ?? [])].sort((x, y) => x - y);
    expect(callSegments[0]).toBe(1);
    expect(callSegments.length).toBe(2);
    expect(callBalance?.identifiers).toHaveLength(2);
    expect(submittedIds[1]).toBe(callBalance?.identifiers[0]);
    // The provider kept that id and followed the submitted transaction by its hash to its record.
    const record = await session.umbra.watchForTxData(submittedIds[1]!);
    expect(record.txId).toBe(callBalance?.identifiers[0]);
    expect(record.txHash).toBe(chain.submitted[1]!.transactionHash());
    expect(record.status).toBe(SucceedEntirely);
    expect(await readRound(session.umbra, deployed.deployTxData.public.contractAddress)).toBe(1n);
  });

  describe("with blocks that come after the submission", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      chain.autoCommit = false;
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("waits for the deploy's block on UmbraDB, polling", async () => {
      const { session, providers } = await connectAndOpen({ standIn: wallet.initialAPI() }, "standIn");
      const submitted = chain.nextSubmission();
      const deploying = deployCounter(providers);
      await submitted;
      let done = false;
      void deploying.then(() => (done = true));
      await vi.advanceTimersByTimeAsync(POLL * 3);
      expect(done).toBe(false);
      chain.commit();
      await vi.advanceTimersByTimeAsync(POLL);
      const deployed = await deploying;
      expect(deployed.deployTxData.public.blockHeight).toBe(3);
      expect(await readRound(session.umbra, deployed.deployTxData.public.contractAddress)).toBe(0n);
    });
  });

  it("attaches after a reload: new providers, no kept submission, the deploy record without tx", async () => {
    const first = await connectAndOpen({ standIn: wallet.initialAPI() }, "standIn");
    const deployed = await deployCounter(first.providers);
    const address = deployed.deployTxData.public.contractAddress;
    await deployed.callTx.increment();

    // A reload: a new connection and new provider objects over the same browser store.
    const second = await connectAndOpen({ standIn: wallet.initialAPI() }, "standIn");
    const found = await attachCounter(second.providers, address);
    expect(found.deployTxData.public.tx).toBeUndefined();
    expect(found.deployTxData.public.txHash).toBe(chain.submitted[0]!.transactionHash());
    expect(found.deployTxData.public.contractAddress).toBe(address);
    await found.callTx.increment();
    expect(await readRound(second.session.umbra, address)).toBe(2n);
    // The private state written before the reload is kept, not reset by the attach.
    expect(await second.providers.privateStateProvider.forContract(address).get(COUNTER_PRIVATE_STATE_ID)).toEqual({ privateCounter: 2 });
  });

  it("attaches with the initial private state when this store holds none for the contract", async () => {
    const first = await connectAndOpen({ standIn: wallet.initialAPI() }, "standIn");
    const address = (await deployCounter(first.providers)).deployTxData.public.contractAddress;
    levelFactory = levelStore(); // another browser profile
    const second = await connectAndOpen({ standIn: wallet.initialAPI() }, "standIn");
    const found = await attachCounter(second.providers, address);
    await found.callTx.increment();
    expect(await second.providers.privateStateProvider.forContract(address).get(COUNTER_PRIVATE_STATE_ID)).toEqual({ privateCounter: 1 });
  });

  it("keeps a connector error's code and reason that midnight-js's ProviderFailedError drops", async () => {
    const { session, log, providers } = await connectAndOpen({ standIn: wallet.initialAPI() }, "standIn");
    const deployed = await deployCounter(providers);
    wallet.failNext("balanceUnsealedTransaction", "Rejected", "the user refused the call");
    const mark = log.mark();
    const error = await deployed.callTx.increment().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ProviderFailedError);
    const causes: unknown[] = [];
    for (let c: unknown = error; c instanceof Error; c = c.cause) causes.push(c);
    expect(causes.some(isConnectorError)).toBe(false);
    expect(log.since(mark)).toEqual([
      { seq: mark + 1, method: "balanceUnsealedTransaction", code: "Rejected", reason: "the user refused the call", message: "the user refused the call" },
    ]);
    expect(describeError(error, log.since(mark)).at(-1)).toBe("wallet balanceUnsealedTransaction: Rejected: the user refused the call");
    expect(chain.submitted).toHaveLength(1);
    expect(await readRound(session.umbra, deployed.deployTxData.public.contractAddress)).toBe(0n);
  });

  it("records a refusal from the wallet's proving provider", async () => {
    const { log, providers } = await connectAndOpen({ standIn: wallet.initialAPI() }, "standIn");
    const deployed = await deployCounter(providers);
    wallet.failNext("prove", "InternalError", "the prover ran out of memory");
    await expect(deployed.callTx.increment()).rejects.toBeInstanceOf(Error);
    expect(log.since(0).map((f) => [f.method, f.code, f.reason])).toEqual([["prove", "InternalError", "the prover ran out of memory"]]);
  });

  it("refuses a password midnight-js's private state store does not accept, before asking the wallet anything", async () => {
    const connected = await wallet.initialAPI().connect(NETWORK);
    await expect(openSession({ connected, umbradbUrl: UMBRADB_URL, networkId: NETWORK, password: "too-short", umbradbFetch: db.fetch, levelFactory })).rejects.toThrow(
      /password/i,
    );
    expect(wallet.methods()).toEqual(["connect"]);
  });
});

describe("a wallet that ends the connection", () => {
  const WALLET_URL = "http://127.0.0.1:10610/connector.html";
  const WALLET_ORIGIN = "http://127.0.0.1:10610";

  /** The Umbra web client's connector page as the shim sees it: messages in through the frame, out to the window. */
  const bridgedWallet = () => {
    const listeners = new Set<(event: MessageEventLike) => void>();
    const fakeWindow = {
      midnight: {} as Record<string, unknown>,
      addEventListener: (_: "message", l: (event: MessageEventLike) => void) => void listeners.add(l),
      removeEventListener: (_: "message", l: (event: MessageEventLike) => void) => void listeners.delete(l),
    };
    const calls: string[] = [];
    const contentWindow = {
      postMessage: (message: unknown) => {
        const { id, method } = message as { id: number; method: string };
        calls.push(method);
        const result = method === "getConnectionStatus" ? { status: "connected", networkId: NETWORK } : null;
        queueMicrotask(() => send({ id, result }));
      },
    };
    const send = (data: Record<string, unknown>): void => {
      for (const listener of listeners) listener({ data: { channel: CHANNEL, version: PROTOCOL_VERSION, ...data }, origin: WALLET_ORIGIN, source: contentWindow });
    };
    const shim = installShim({ walletUrl: WALLET_URL, window: fakeWindow, createFrame: () => ({ contentWindow, hidden: true }) });
    send({ notice: "ready" });
    return { shim, send, calls, contentWindow };
  };

  it("ends the page's session at the first call that fails Disconnected after a logout, and connects again", async () => {
    const { shim, send, calls } = bridgedWallet();
    const log = new ConnectorErrorLog();
    let open = true;
    const ended: string[] = [];
    watchDisconnection(
      log,
      () => open,
      (failure) => {
        open = false;
        ended.push(disconnectedText(failure));
      },
    );

    const connected = recordingConnectedAPI(await shim.api.connect(NETWORK), log);
    expect(await connected.getConnectionStatus()).toEqual({ status: "connected", networkId: NETWORK });

    send({ notice: "disconnected" });
    expect(shim.frame.hidden).toBe(true);
    await expect(connected.getShieldedAddresses()).rejects.toMatchObject({ type: "DAppConnectorAPIError", code: "Disconnected" });
    expect(ended).toEqual([
      "disconnected by the wallet (getShieldedAddresses: the wallet ended the connection (it was logged out) since this connection was made: connect again); connect again",
    ]);
    // A second failure of the same ended session does not end it twice; the status is answered by the shim itself.
    await expect(connected.getDustBalance()).rejects.toMatchObject({ code: "Disconnected" });
    expect(ended).toHaveLength(1);
    expect(await connected.getConnectionStatus()).toEqual({ status: "disconnected" });

    // Connecting again gives a working connection.
    open = true;
    const again = recordingConnectedAPI(await shim.api.connect(NETWORK), log);
    expect(await again.getConnectionStatus()).toEqual({ status: "connected", networkId: NETWORK });
    expect(calls).toEqual(["connect", "getConnectionStatus", "connect", "getConnectionStatus"]);
    expect(ended).toHaveLength(1);
    shim.close();
  });

  it("fails a call still waiting when the wallet logs out", async () => {
    const { shim, send, contentWindow } = bridgedWallet();
    const log = new ConnectorErrorLog();
    const ended: string[] = [];
    watchDisconnection(log, () => ended.length === 0, (failure) => ended.push(failure.method));
    const connected = recordingConnectedAPI(await shim.api.connect(NETWORK), log);
    // A call the wallet never answers: its answer would come after the user's approval.
    const answering = contentWindow.postMessage;
    let posted: () => void = () => {};
    const sent = new Promise<void>((resolve) => (posted = resolve));
    contentWindow.postMessage = () => posted();
    const waiting = connected.balanceUnsealedTransaction("00");
    await sent;
    send({ notice: "disconnected" });
    await expect(waiting).rejects.toMatchObject({ code: "Disconnected", reason: "the wallet ended the connection (it was logged out): connect again" });
    expect(ended).toEqual(["balanceUnsealedTransaction"]);
    contentWindow.postMessage = answering;
    shim.close();
  });
});

describe("settings", () => {
  const store = () => {
    const items = new Map<string, string>();
    return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), removeItem: (k: string) => void items.delete(k) };
  };

  it("defaults to this run's local services, and keeps what was saved", () => {
    const s = store();
    expect(loadSettings(s)).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS).toEqual({ umbradbUrl: "http://127.0.0.1:10620", walletUrl: "http://127.0.0.1:10610/connector.html", networkId: "preprod" });
    // A build names its own: each one given replaces the local one.
    expect(defaultsFrom({ VITE_UMBRADB_URL: "https://umbradb.example.org", VITE_WALLET_URL: " https://wallet.example.org/connector.html ", VITE_NETWORK_ID: "preview" })).toEqual({
      umbradbUrl: "https://umbradb.example.org",
      walletUrl: "https://wallet.example.org/connector.html",
      networkId: "preview",
    });
    expect(defaultsFrom({ VITE_NETWORK_ID: "", VITE_UMBRADB_URL: undefined })).toEqual(DEFAULT_SETTINGS);
    saveSettings(s, { umbradbUrl: "https://umbradb.example.org", walletUrl: "https://wallet.example.org/connector.html", networkId: "preview" });
    expect(loadSettings(s).networkId).toBe("preview");
    s.setItem("umbra-dapp-example:settings", "not json");
    expect(loadSettings(s)).toEqual(DEFAULT_SETTINGS);
  });

  it("refuses a URL that is not http(s) and a network with spaces", () => {
    expect(() => checkSettings({ ...DEFAULT_SETTINGS, umbradbUrl: "ws://127.0.0.1:10620" })).toThrow(/UmbraDB URL/);
    expect(() => checkSettings({ ...DEFAULT_SETTINGS, walletUrl: "connector.html" })).toThrow(/wallet URL/);
    expect(() => checkSettings({ ...DEFAULT_SETTINGS, networkId: " preprod" })).toThrow(/network/);
  });

  it("remembers the last counter per network and UmbraDB server", () => {
    const s = store();
    rememberContract(s, DEFAULT_SETTINGS, "counter", "ab".repeat(32));
    expect(recallContract(s, DEFAULT_SETTINGS, "counter")).toBe("ab".repeat(32));
    expect(recallContract(s, { ...DEFAULT_SETTINGS, networkId: "preview" }, "counter")).toBeUndefined();
    expect(recallContract(s, { ...DEFAULT_SETTINGS, umbradbUrl: "http://other.test" }, "counter")).toBeUndefined();
  });
});

describe("the connector shim copy", () => {
  it("is the web client's protocol.ts and shim.ts at the commit SOURCE names", () => {
    // A drift guard by design: compares file bytes (as git blob ids) with the ids recorded at the copy.
    expect(execFileSync("node", ["scripts/check-shim.mjs"], { encoding: "utf8" })).toContain("equal the web client's files at 0e2c0f6");
  });
});

/** The session type is part of the page's contract with its panels. */
export type { Session };

// The driver's rehearsal: everything the driver talks to, played on this machine, so the driver runs its real code
// path without a real wallet, chain or node.
//
// - The page: `vite preview` of dist/ (run `npm run build` first) on the page URL's port.
// - The chain and the page's UmbraDB: the tests' route mock (`test/mock-umbradb.ts`) behind a local HTTP server with
//   CORS, fed by a played chain (`test/test-chain.ts`); unless the page's UmbraDB URL is given, then reads go there.
// - The wallet, one of two:
//   - `stand-in`: the headless stand-in of `scripts/check-browser.mjs` put in `window.midnight`, which balances as the
//     Umbra web client does (in Node) and submits to the played chain; it shows no screen.
//   - `fake`: `fake-connector.html` served as the wallet's connector page, framed by the page's real shim: words field,
//     approvals with the visibility delay, Config read from local storage; balancing and submitting done here.
//
// Needs Node's TypeScript transform (`--experimental-transform-types` and `scripts/ts-resolve.mjs`) for the test
// modules.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { LedgerParameters, Transaction } from "@midnight-ntwrk/midnight-js-protocol/v9";
import { ZswapSecretKeys } from "@midnightntwrk/ledger-v9";
import { ShieldedAddress, ShieldedCoinPublicKey, ShieldedEncryptionPublicKey } from "@midnightntwrk/wallet-sdk-address-format";

import { MockUmbraDB } from "../../test/mock-umbradb.ts";
import { balanceLikeTheWallet, finalTransaction } from "../../test/stand-in-wallet.ts";
import { TestChain } from "../../test/test-chain.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");

const ISOLATED = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Resource-Policy": "cross-origin", "Cache-Control": "no-store" };

/** A port that nothing listens on, checked by listening on it. */
const assertFree = (port) =>
  new Promise((ok, fail) => {
    const probe = createServer().once("error", () => fail(new Error(`port ${port} is in use`)));
    probe.listen(port, "127.0.0.1", () => probe.close(() => ok()));
  });

const listen = (server, port) => new Promise((ok, fail) => server.once("error", fail).listen(port, "127.0.0.1", ok));

const body = (request) =>
  new Promise((ok, fail) => {
    const chunks = [];
    request.on("data", (c) => chunks.push(c)).on("end", () => ok(Buffer.concat(chunks).toString("utf8"))).on("error", fail);
  });

const addressesFor = (network) => {
  const keys = ZswapSecretKeys.fromSeed(new Uint8Array(32).fill(9));
  const coin = ShieldedCoinPublicKey.fromHexString(keys.coinPublicKey);
  const encryption = ShieldedEncryptionPublicKey.fromHexString(keys.encryptionPublicKey);
  return {
    shieldedAddress: ShieldedAddress.codec.encode(network, new ShieldedAddress(coin, encryption)).asString(),
    shieldedCoinPublicKey: ShieldedCoinPublicKey.codec.encode(network, coin).asString(),
    shieldedEncryptionPublicKey: ShieldedEncryptionPublicKey.codec.encode(network, encryption).asString(),
  };
};

const hexToBytes = (hex) => Uint8Array.from(Buffer.from(hex.replace(/^0x/, ""), "hex"));

/** What a dApp's unbound transaction deploys and calls, for the fake approval's lines. */
const review = (hex) => {
  const tx = Transaction.deserialize("signature", "proof", "pre-binding", hexToBytes(hex));
  const deploys = [];
  const calls = [];
  for (const intent of tx.intents?.values() ?? []) {
    for (const action of intent.actions) {
      if ("entryPoint" in action) calls.push({ address: String(action.address), entryPoint: typeof action.entryPoint === "string" ? action.entryPoint : Buffer.from(action.entryPoint).toString("utf8") });
      else deploys.push(String(action.address));
    }
  }
  return { deploys, calls };
};

/** Runs in the page before its own code, as `scripts/check-browser.mjs` does: the stand-in wallet, carrying. */
const injectStandIn = (shielded) => {
  const refuse = (code, reason) => Object.assign(new Error(reason), { type: "DAppConnectorAPIError", code, reason });
  const connected = (networkId) => ({
    getShieldedAddresses: async () => shielded,
    getProvingProvider: async (keyMaterial) => ({
      check: async (preimage, location) => {
        await keyMaterial.getZKIR(location);
        return Array.from({ length: preimage.length }, () => undefined);
      },
      prove: async (_preimage, location) => {
        for (const call of ["getProverKey", "getVerifierKey", "getZKIR"]) {
          const bytes = await keyMaterial[call](location);
          if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw refuse("InternalError", `no ${call} for ${location}`);
        }
        return new Uint8Array([...new TextEncoder().encode("midnight:proof[v5]:"), 0]);
      },
    }),
    balanceUnsealedTransaction: async (tx) => ({ tx: await window.__rehearsalBalance(tx) }),
    submitTransaction: async (tx) => {
      await window.__rehearsalSubmit(tx);
    },
    getConfiguration: async () => ({ indexerUri: "https://indexer.example.org/api/v4/graphql", indexerWsUri: "wss://indexer.example.org/api/v4/graphql", substrateNodeUri: "wss://node.example.org", networkId }),
    getConnectionStatus: async () => ({ status: "connected", networkId }),
    hintUsage: async () => undefined,
  });
  window.midnight = {
    ...(window.midnight ?? {}),
    "headless-stand-in": {
      name: "Headless stand-in",
      icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8'%3E%3Crect width='8' height='8' fill='%23888'/%3E%3C/svg%3E",
      rdns: "test.headless-stand-in",
      apiVersion: "4.1.0",
      connect: async (networkId) => connected(networkId),
    },
  };
};

/**
 * Starts the rehearsal's servers. `options`: `mode` (`stand-in` | `fake`), `pageUrl`, `walletUrl` (the fake connector's
 * URL; its port is served here), `umbradbUrl` (served here when `mockUmbradb`), `network`. Returns `{ prepare(page),
 * walletName, stop() }`; `prepare` adds the stand-in to a page before it loads.
 */
export const startRehearsal = async (options) => {
  const { mode, pageUrl, walletUrl, umbradbUrl, mockUmbradb, network } = options;
  if (!existsSync(join(root, "dist/index.html"))) throw new Error("the rehearsal serves dist/: run `npm run build` first");
  const pagePort = Number(new URL(pageUrl).port);
  const walletPort = Number(new URL(walletUrl).port);
  const umbraPort = Number(new URL(umbradbUrl).port);
  for (const port of [pagePort, walletPort, ...(mockUmbradb ? [umbraPort] : [])]) await assertFree(port);

  const db = new MockUmbraDB(LedgerParameters.initialParameters().serialize(), 100);
  const chain = new TestChain(db);
  const shielded = addressesFor(network);
  const stats = { balanced: 0, submitted: 0, umbradbRequests: 0 };
  const servers = [];

  if (mockUmbradb) {
    const umbra = createServer((request, response) => {
      stats.umbradbRequests += 1;
      const cors = { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" };
      if (request.method === "OPTIONS") return void response.writeHead(204, { ...cors, "Access-Control-Allow-Methods": "GET" }).end();
      void db
        .fetch(`${new URL(umbradbUrl).origin}${request.url}`)
        .then(async (answer) => response.writeHead(answer.status, cors).end(await answer.text()))
        .catch((error) => response.writeHead(500, cors).end(JSON.stringify({ error: { code: "rehearsal", message: String(error) } })));
    });
    await listen(umbra, umbraPort);
    servers.push(umbra);
  }

  const fakeHtml = readFileSync(join(here, "fake-connector.html"), "utf8").replace("__ADDRESSES__", JSON.stringify(shielded));
  const fakeWorker = readFileSync(join(here, "fake-worker.js"), "utf8");
  const wallet = createServer((request, response) => {
    const url = new URL(request.url, "http://x");
    const json = (status, value) => response.writeHead(status, { ...ISOLATED, "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (request.method === "POST" && url.pathname.startsWith("/fake/")) {
      void body(request)
        .then(async (text) => {
          const { tx } = JSON.parse(text);
          if (url.pathname === "/fake/review") return json(200, review(tx));
          if (url.pathname === "/fake/balance") {
            stats.balanced += 1;
            return json(200, { tx: (await balanceLikeTheWallet(network, tx)).tx });
          }
          if (url.pathname === "/fake/submit") {
            stats.submitted += 1;
            chain.submit(finalTransaction(tx));
            return json(200, {});
          }
          return json(404, { code: "InternalError", reason: `no ${url.pathname}` });
        })
        .catch((error) => json(500, { code: "InternalError", reason: String(error?.message ?? error) }));
      return;
    }
    if (url.pathname === "/fake-worker.js" || url.pathname === "/fake-prover-worker.js") return void response.writeHead(200, { ...ISOLATED, "Content-Type": "text/javascript" }).end(fakeWorker);
    if (url.pathname === new URL(walletUrl).pathname) return void response.writeHead(200, { ...ISOLATED, "Content-Type": "text/html" }).end(fakeHtml);
    response.writeHead(404, ISOLATED).end("not here");
  });
  await listen(wallet, walletPort);
  servers.push(wallet);

  const preview = spawn(join(root, "node_modules/.bin/vite"), ["preview", "--port", String(pagePort), "--strictPort"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  let previewOutput = "";
  preview.stdout.on("data", (d) => (previewOutput += d));
  preview.stderr.on("data", (d) => (previewOutput += d));
  const deadline = Date.now() + 30_000;
  for (;;) {
    const up = await fetch(pageUrl).then((r) => r.ok, () => false);
    if (up) break;
    if (Date.now() > deadline || preview.exitCode !== null) throw new Error(`vite preview did not start on ${pageUrl}: ${previewOutput}`);
    await new Promise((r) => setTimeout(r, 200));
  }

  return {
    walletName: mode === "stand-in" ? "Headless stand-in" : "Umbra web client",
    stats,
    chain,
    async prepare(page) {
      if (mode !== "stand-in") return;
      await page.exposeFunction("__rehearsalBalance", async (hex) => {
        stats.balanced += 1;
        return (await balanceLikeTheWallet(network, hex)).tx;
      });
      await page.exposeFunction("__rehearsalSubmit", (hex) => {
        stats.submitted += 1;
        chain.submit(finalTransaction(hex));
      });
      await page.evaluateOnNewDocument(injectStandIn, shielded);
    },
    async stop() {
      preview.kill("SIGTERM");
      await Promise.all(servers.map((s) => new Promise((r) => s.close(() => r()))));
    },
  };
};

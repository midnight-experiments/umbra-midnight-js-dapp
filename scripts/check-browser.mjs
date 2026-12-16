// Loads the built page in headless Chrome and drives it as far as a deploy can go without a real wallet or UmbraDB:
//
//   1. `vite preview` on 127.0.0.1:10600 serves dist/ (run `npm run build` first); the port must be free.
//   2. Before the page's code runs, a stand-in wallet (DApp Connector 4.1.0) and a 3.x wallet are put in
//      window.midnight. Requests to the UmbraDB URL and to the wallet URL in the page's settings are answered here, so
//      nothing leaves the machine: UmbraDB's head route with CORS, the wallet's connector page as an empty document.
//   3. Checks: no console error at load; cross-origin isolated; the wallet list shows the stand-in and the Umbra web
//      client and leaves out the 3.x wallet; connect opens the level private state store on IndexedDB with a
//      password; a deploy fetches the counter's keys from the page's origin, builds and "proves" the deploy, and
//      hands it to the stand-in's balanceUnsealedTransaction, which refuses it: the page must show that refusal's
//      code and reason.
//
//   CHROME=/path/to/chrome node scripts/check-browser.mjs [--dev]      --dev: the dev server instead of the build
//
// Prints one JSON report; exits non-zero when a check fails.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ZswapSecretKeys } from "@midnightntwrk/ledger-v9";
import { ShieldedAddress, ShieldedCoinPublicKey, ShieldedEncryptionPublicKey } from "@midnightntwrk/wallet-sdk-address-format";
import puppeteer from "puppeteer-core";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = "http://127.0.0.1:10600";
const UMBRADB = "http://127.0.0.1:10620";
const WALLET_ORIGIN = "http://127.0.0.1:10610";
const NETWORK = "preprod";
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PASSWORD = "Headless-Check-Store-71";
const STEP_TIMEOUT_MS = 120_000;

const report = { server: process.argv.includes("--dev") ? "vite (dev)" : "vite preview (dist)", checks: [], pageRequests: [], walletCalls: [], keyRequests: [], umbradbRequests: [], consoleErrors: [], deployLog: undefined };
const check = (name, pass, detail) => report.checks.push({ name, pass, ...(detail === undefined ? {} : { detail }) });

const keys = ZswapSecretKeys.fromSeed(new Uint8Array(32).fill(9));
const coin = ShieldedCoinPublicKey.fromHexString(keys.coinPublicKey);
const encryption = ShieldedEncryptionPublicKey.fromHexString(keys.encryptionPublicKey);
const addresses = {
  shieldedAddress: ShieldedAddress.codec.encode(NETWORK, new ShieldedAddress(coin, encryption)).asString(),
  shieldedCoinPublicKey: ShieldedCoinPublicKey.codec.encode(NETWORK, coin).asString(),
  shieldedEncryptionPublicKey: ShieldedEncryptionPublicKey.codec.encode(NETWORK, encryption).asString(),
};

/** Runs in the page before its own code: the stand-in wallet and a wallet of an older API. */
const injectWallets = (shielded) => {
  const calls = [];
  window.__standInCalls = calls;
  const refuse = (code, reason) => Object.assign(new Error(reason), { type: "DAppConnectorAPIError", code, reason });
  const connected = (networkId) => {
    const method = (name, answer) => async (...args) => {
      calls.push({ method: name, args: args.map((a) => (typeof a === "string" ? `string(${a.length})` : typeof a === "object" && a !== null ? Object.keys(a).join(",") : typeof a)) });
      return answer(...args);
    };
    return {
      getShieldedAddresses: method("getShieldedAddresses", () => shielded),
      getProvingProvider: method("getProvingProvider", () => ({
        check: async () => {
          throw refuse("InternalError", "the headless stand-in does not prove");
        },
        prove: async () => {
          throw refuse("InternalError", "the headless stand-in does not prove");
        },
      })),
      balanceUnsealedTransaction: method("balanceUnsealedTransaction", (tx) => {
        window.__standInDeploy = { length: tx.length, head: tx.slice(0, 64) };
        throw refuse("Rejected", "the headless stand-in stops before balancing");
      }),
      submitTransaction: method("submitTransaction", () => {
        throw refuse("Rejected", "the headless stand-in submits nothing");
      }),
      getConfiguration: method("getConfiguration", () => ({
        indexerUri: "https://indexer.example.org/api/v4/graphql",
        indexerWsUri: "wss://indexer.example.org/api/v4/graphql/ws",
        substrateNodeUri: "wss://node.example.org",
        networkId,
      })),
      getConnectionStatus: method("getConnectionStatus", () => ({ status: "connected", networkId })),
    };
  };
  window.midnight = {
    ...(window.midnight ?? {}),
    "headless-stand-in": {
      name: "Headless stand-in",
      icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8'%3E%3Crect width='8' height='8' fill='%23888'/%3E%3C/svg%3E",
      rdns: "test.headless-stand-in",
      apiVersion: "4.1.0",
      connect: async (networkId) => {
        calls.push({ method: "connect", args: [networkId] });
        return connected(networkId);
      },
    },
    "older-wallet": { name: "Older wallet", icon: "", rdns: "test.older", apiVersion: "3.0.0", connect: async () => ({}) },
  };
};

const head = () => ({
  height: "100",
  hash: `0x${"ab".repeat(32)}`,
  blockTime: "2026-12-15T00:00:00.000Z",
  protocolVersion: 2_001_100,
});

const waitForServer = async (url, deadline) => {
  for (;;) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) throw new Error(`${url} did not answer`);
    await new Promise((r) => setTimeout(r, 200));
  }
};

const DEV = process.argv.includes("--dev");
const server = spawn(join(root, "node_modules/.bin/vite"), DEV ? [] : ["preview"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
let serverOutput = "";
server.stdout.on("data", (d) => (serverOutput += d));
server.stderr.on("data", (d) => (serverOutput += d));
const profile = mkdtempSync(join(tmpdir(), "umbra-dapp-check-"));
let browser;
try {
  await waitForServer(PAGE, Date.now() + 30_000);
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, userDataDir: profile, args: ["--no-first-run", "--no-default-browser-check"] });
  const page = await browser.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") report.consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => report.consoleErrors.push(`pageerror: ${error.message}`));
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === UMBRADB) {
      report.umbradbRequests.push(`${request.method()} ${url.pathname}${url.search}`);
      const cors = { "Access-Control-Allow-Origin": PAGE, "Content-Type": "application/json" };
      if (request.method() === "OPTIONS") return request.respond({ status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "GET", "Access-Control-Allow-Headers": "*" } });
      if (url.pathname === "/mod-chain/v1/head") return request.respond({ status: 200, headers: cors, body: JSON.stringify(head()) });
      return request.respond({ status: 404, headers: cors, body: JSON.stringify({ error: { code: "not-found", message: "not in the headless check" } }) });
    }
    if (url.origin === WALLET_ORIGIN) {
      return request.respond({
        status: 200,
        headers: { "Content-Type": "text/html", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Resource-Policy": "cross-origin" },
        body: "<!doctype html><title>connector stand-in</title>",
      });
    }
    if (url.origin === PAGE) report.pageRequests.push(url.pathname);
    if (url.origin === PAGE && url.pathname.startsWith("/zk/")) report.keyRequests.push(url.pathname);
    if (url.origin !== PAGE && !url.protocol.startsWith("data")) {
      check(`no request outside the page and its stand-ins (${url.origin})`, false, request.url());
      return request.abort();
    }
    return request.continue();
  });
  await page.evaluateOnNewDocument(injectWallets, addresses);

  await page.goto(PAGE, { waitUntil: "load" });
  await page.waitForSelector("#app[data-ready='true']", { timeout: STEP_TIMEOUT_MS });
  check("no console error at load", report.consoleErrors.length === 0, report.consoleErrors.slice());
  check("cross-origin isolated", await page.evaluate(() => globalThis.crossOriginIsolated === true));

  const wallets = await page.$$eval("#wallets .wallet", (items) =>
    items.map((item) => ({ key: item.dataset.key, name: item.querySelector(".wallet-name")?.textContent, img: item.querySelector("img")?.getAttribute("src")?.slice(0, 22) })),
  );
  check("wallet list: the stand-in with its icon", wallets.some((w) => w.name === "Headless stand-in" && w.img?.startsWith("data:image/svg+xml")), wallets);
  check("wallet list: the Umbra web client shim", wallets.some((w) => w.name === "Umbra web client"), wallets);
  check("wallet list: the 3.x wallet left out", !wallets.some((w) => w.key === "older-wallet"), wallets);
  check("the shim's iframe embedded with allow=cross-origin-isolated", await page.$eval("iframe", (f) => f.getAttribute("allow") === "cross-origin-isolated" && f.src.startsWith("http://127.0.0.1:10610/")));

  await page.type("#password", PASSWORD);
  await page.click("#wallets .wallet[data-key='headless-stand-in'] .wallet-connect");
  await page.waitForFunction(() => /connected to|failed/.test(document.querySelector("#session-status")?.textContent ?? ""), { timeout: STEP_TIMEOUT_MS });
  const session = await page.$eval("#session-status", (o) => o.textContent);
  check("connect and the private state store", session?.startsWith("connected to Headless stand-in") === true, session);
  const databases = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  check("level opened its IndexedDB database", databases.some((name) => name?.startsWith("level-js-") || name?.includes("midnight")), databases);
  check("the password field is cleared after use", (await page.$eval("#password", (i) => i.value)) === "");

  await page.click("#counter-deploy");
  await page.waitForFunction(() => [...document.querySelectorAll(".log li")].some((li) => /deploy counter \(/.test(li.textContent ?? "")), { timeout: STEP_TIMEOUT_MS });
  report.deployLog = await page.$$eval(".log li", (items) => items.find((li) => /deploy counter \(/.test(li.textContent ?? ""))?.textContent ?? "");
  report.walletCalls = await page.evaluate(() => window.__standInCalls);
  const deployTx = await page.evaluate(() => window.__standInDeploy);
  check("the deploy reached balanceUnsealedTransaction as hex without 0x", deployTx !== undefined && /^[0-9a-f]+$/.test(deployTx.head) && deployTx.length % 2 === 0, deployTx);
  check("the page shows the connector error's code and reason", /Rejected: the headless stand-in stops before balancing/.test(report.deployLog));
  check("the counter's verifier keys came from the page's origin", ["increment", "decrement", "reset"].every((c) => report.keyRequests.includes(`/zk/counter/keys/${c}.verifier`)), report.keyRequests);
  check("the page never asked the wallet for its configuration", !report.walletCalls.some((c) => c.method === "getConfiguration"));
} catch (error) {
  check("the run itself", false, error instanceof Error ? error.stack : String(error));
} finally {
  await browser?.close();
  server.kill("SIGTERM");
  rmSync(profile, { recursive: true, force: true });
}

console.log(JSON.stringify(report, null, 2));
const failed = report.checks.filter((c) => !c.pass);
if (failed.length > 0) {
  console.error(`check:browser: ${failed.length} check(s) failed; vite preview said:\n${serverOutput}`);
  process.exit(1);
}
console.error(`check:browser: all ${report.checks.length} checks passed`);

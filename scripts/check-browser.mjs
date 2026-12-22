// Loads the built page in headless Chrome and drives it as far as a deploy can go without a real wallet or UmbraDB:
//
//   1. `vite preview` on 127.0.0.1:10600 serves dist/ (run `npm run build` first); the port must be free.
//   2. Before the page's code runs, a stand-in wallet (DApp Connector 4.1.0) and a 3.x wallet are put in
//      window.midnight. Requests to the UmbraDB URL and to the wallet URL in the page's settings are answered here, so
//      nothing leaves the machine: UmbraDB's head route with CORS, the wallet's connector page as an empty document.
//   3. Checks: no console error at load; cross-origin isolated; the wallet list shows the stand-in and the Umbra web
//      client and leaves out the 3.x wallet; connect opens the level private state store on IndexedDB (the page
//      asks for no password); a deploy fetches the counter's keys from the page's origin, builds and "proves" the deploy, and
//      hands it to the stand-in's balanceUnsealedTransaction, which refuses it: the page must show that refusal's
//      code and reason.
//   4. Then the stand-in carries transactions through: it balances as the wallet does (its own intent at the lowest
//      free segment, bound; done here in Node) and submits to a chain played here with the tests' route mock, which
//      also answers the page's UmbraDB requests. The CFT panel deploys, then registers A, which the stand-in checks
//      and "proves" (empty proof) after asking the page for the circuit's ZKIR and keys, fetched from /zk/cft/. The
//      page goes on as far as the stand-in carries it: register B, mint, sweep, transfer, publishMetadata and its
//      event read back.
//
//   CHROME=/path/to/chrome npm run check:browser [-- --dev]      --dev: the dev server instead of the build
//
// Prints one JSON report; exits non-zero when a check fails.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { LedgerParameters } from "@midnight-ntwrk/midnight-js-protocol/v9";
import { ZswapSecretKeys } from "@midnightntwrk/ledger-v9";
import { ShieldedAddress, ShieldedCoinPublicKey, ShieldedEncryptionPublicKey } from "@midnightntwrk/wallet-sdk-address-format";
import puppeteer from "puppeteer-core";

import { MockUmbraDB } from "../test/mock-umbradb.ts";
import { balanceLikeTheWallet, finalTransaction } from "../test/stand-in-wallet.ts";
import { TestChain } from "../test/test-chain.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = "http://127.0.0.1:10600";
const UMBRADB = "http://127.0.0.1:10620";
const WALLET_ORIGIN = "http://127.0.0.1:10610";
const NETWORK = "preprod";
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const STEP_TIMEOUT_MS = 120_000;

const report = {
  server: process.argv.includes("--dev") ? "vite (dev)" : "vite preview (dist)",
  checks: [],
  pageRequests: [],
  walletCalls: [],
  keyRequests: [],
  umbradbRequests: [],
  consoleErrors: [],
  deployLog: undefined,
  cftSteps: [],
  cftAsks: [],
  cftLog: [],
};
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
  window.__standInAsks = [];
  const refuse = (code, reason) => Object.assign(new Error(reason), { type: "DAppConnectorAPIError", code, reason });
  const connected = (networkId) => {
    const method = (name, answer) => async (...args) => {
      calls.push({ method: name, args: args.map((a) => (typeof a === "string" ? `string(${a.length})` : typeof a === "object" && a !== null ? Object.keys(a).join(",") : typeof a)) });
      return answer(...args);
    };
    return {
      getShieldedAddresses: method("getShieldedAddresses", () => shielded),
      getProvingProvider: method("getProvingProvider", (keyMaterial) => {
        const carry = () => window.__standInMode === "carry";
        const ask = async (call, location) => {
          const started = performance.now();
          const bytes = await keyMaterial[call](location);
          window.__standInAsks.push({ call, circuit: /\/(\w+)\?vk=/.exec(location)?.[1], bytes: bytes.byteLength, ms: Math.round(performance.now() - started) });
          if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw refuse("InternalError", `no ${call} for ${location}`);
        };
        return {
          check: async (preimage, location) => {
            calls.push({ method: "check", args: [location] });
            if (!carry()) throw refuse("InternalError", "the headless stand-in does not prove");
            await ask("getZKIR", location);
            return Array.from({ length: preimage.length }, () => undefined);
          },
          prove: async (preimage, location) => {
            calls.push({ method: "prove", args: [location] });
            if (!carry()) throw refuse("InternalError", "the headless stand-in does not prove");
            for (const call of ["getProverKey", "getVerifierKey", "getZKIR"]) await ask(call, location);
            return new Uint8Array([...new TextEncoder().encode("midnight:proof[v5]:"), 0]);
          },
        };
      }),
      balanceUnsealedTransaction: method("balanceUnsealedTransaction", async (tx) => {
        window.__standInDeploy = { length: tx.length, head: tx.slice(0, 64) };
        if (window.__standInMode !== "carry") throw refuse("Rejected", "the headless stand-in stops before balancing");
        return { tx: await window.__standInBalance(tx) };
      }),
      submitTransaction: method("submitTransaction", async (tx) => {
        if (window.__standInMode !== "carry") throw refuse("Rejected", "the headless stand-in submits nothing");
        await window.__standInSubmit(tx);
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

/** The chain the stand-in submits to, and the UmbraDB the page reads: the tests' route mock. */
const db = new MockUmbraDB(LedgerParameters.initialParameters().serialize(), 100);
const chain = new TestChain(db);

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
      return void db.fetch(url.href).then(async (answer) => request.respond({ status: answer.status, headers: cors, body: await answer.text() }));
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
  await page.exposeFunction("__standInBalance", async (hex) => (await balanceLikeTheWallet(NETWORK, hex)).tx);
  await page.exposeFunction("__standInSubmit", (hex) => chain.submit(finalTransaction(hex)));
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
  check("the shim's iframe embedded with allow=cross-origin-isolated", await page.$eval("iframe", (f) => (f.getAttribute("allow") ?? "").split(";").some((part) => part.trim() === "cross-origin-isolated") && f.src.startsWith("http://127.0.0.1:10610/")));

  await page.click("#wallets .wallet[data-key='headless-stand-in'] .wallet-connect");
  await page.waitForFunction(() => /connected to|failed/.test(document.querySelector("#session-status")?.textContent ?? ""), { timeout: STEP_TIMEOUT_MS });
  const session = await page.$eval("#session-status", (o) => o.textContent);
  check("connect and the private state store", session?.startsWith("connected to Headless stand-in") === true, session);
  const databases = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  check("level opened its IndexedDB database", databases.some((name) => name?.startsWith("level-js-") || name?.includes("midnight")), databases);
  check("the page asks for no password", (await page.$("#password")) === null);
  check("the page tested its UmbraDB by itself", /block/.test(await page.$eval("#umbradb-pill", (pill) => pill.textContent)), await page.$eval("#umbradb-test-result", (o) => o.textContent));
  check("the log is a collapsed rail until it is opened", await page.$eval("#log-panel", (panel) => panel.querySelector(".log-body").hidden && !panel.querySelector("#log-open").hidden));

  await page.click("#counter-deploy");
  await page.waitForFunction(() => [...document.querySelectorAll(".log li")].some((li) => /deploy counter \(/.test(li.textContent ?? "")), { timeout: STEP_TIMEOUT_MS });
  report.deployLog = await page.$$eval(".log li", (items) => items.find((li) => /deploy counter \(/.test(li.textContent ?? ""))?.textContent ?? "");
  report.walletCalls = await page.evaluate(() => window.__standInCalls);
  const deployTx = await page.evaluate(() => window.__standInDeploy);
  check("the deploy reached balanceUnsealedTransaction as hex without 0x", deployTx !== undefined && /^[0-9a-f]+$/.test(deployTx.head) && deployTx.length % 2 === 0, deployTx);
  check("the page shows the connector error's code and reason", /Rejected: the headless stand-in stops before balancing/.test(report.deployLog));
  check("the refusal is shown beside the controls too", await page.$eval(".refusal", (banner) => !banner.hidden && /Rejected: the headless stand-in stops before balancing/.test(banner.textContent)));
  check("the counter's verifier keys came from the page's origin", ["increment", "decrement", "reset"].every((c) => report.keyRequests.includes(`/zk/counter/keys/${c}.verifier`)), report.keyRequests);
  check("the page never asked the wallet for its configuration", !report.walletCalls.some((c) => c.method === "getConfiguration"));

  // ── the CFT, carried by the stand-in ─────────────────────────────────────────────────────────────────────────
  const errorsBefore = report.consoleErrors.length;
  await page.evaluate(() => {
    window.__standInMode = "carry";
  });
  /** Clicks a button and waits for its step's last log line; gives the line. */
  const step = async (button, name, pick) => {
    if (pick !== undefined) await page.click(pick);
    await page.waitForSelector(`${button}:not([disabled])`, { visible: true, timeout: STEP_TIMEOUT_MS });
    await page.click(button);
    await page.waitForFunction(
      (n) => [...document.querySelectorAll(".log li")].some((li) => (li.dataset.status === "done" || li.dataset.status === "failed") && li.textContent.includes(`${n} (`)),
      { timeout: STEP_TIMEOUT_MS },
      name,
    );
    const line = await page.$$eval(
      ".log li",
      (items, n) => items.find((li) => (li.dataset.status === "done" || li.dataset.status === "failed") && li.textContent.includes(`${n} (`))?.textContent ?? "",
      name,
    );
    const done = !/\bfailed\b/.test(line.split(name)[0] ?? "");
    report.cftSteps.push({ name, done, line: line.replace(/\s+/g, " ").slice(0, 600) });
    return done;
  };
  const steps = [
    ["#cft-deploy", "deploy CFT"],
    ["#cft-register-a", "call register A"],
    ["#cft-register-b", "call register B"],
    ["#cft-mint", "call mint to A", "#cft-mint-to-a"],
    ["#cft-sweep-a", "call sweep A"],
    ["#cft-transfer", "call transfer A → B", "#cft-transfer-dir-ab"],
    ["#cft-publish", "call publishMetadata"],
  ];
  await page.click("#tab-cft");
  for (const [button, name, pick] of steps) if (!(await step(button, name, pick))) break;
  report.cftBalances = await page.$eval("#cft-balances", (table) => table.dataset.text);
  report.cftMetadata = await page.$eval("#cft-metadata", (shown) => shown.textContent);
  report.cftAsks = await page.evaluate(() => window.__standInAsks);
  report.cftLog = await page.$$eval(".log li", (items) => items.map((li) => li.textContent.replace(/\s+/g, " ")).filter((t) => /proof of|key material|CFT|call /.test(t)).reverse());
  const walletCalls = await page.evaluate(() => window.__standInCalls);
  const deployed = report.cftSteps[0];
  check("CFT: the deploy reached balanceUnsealedTransaction and completed on the played chain", deployed?.done === true && /address [0-9a-f]{64}/.test(deployed.line), deployed);
  check(
    "CFT: register A reached the stand-in's check and prove",
    walletCalls.some((c) => c.method === "check" && /\/register\?vk=/.test(c.args[0])) && walletCalls.some((c) => c.method === "prove" && /\/register\?vk=/.test(c.args[0])),
  );
  const registerAsks = report.cftAsks.filter((a) => a.circuit === "register");
  check(
    "CFT: register's key material came from /zk/cft/ (ZKIR, the 12.3 MB prover key, the verifier key)",
    report.keyRequests.includes("/zk/cft/keys/register.prover") && registerAsks.some((a) => a.call === "getProverKey" && a.bytes === 12_327_551),
    registerAsks,
  );
  check(`CFT: steps completed (${report.cftSteps.filter((s) => s.done).length} of ${steps.length})`, report.cftSteps.length === steps.length && report.cftSteps.every((s) => s.done), report.cftSteps.map((s) => `${s.name}: ${s.done ? "done" : "failed"}`));
  check("CFT: the balances table shows A's spendable 750 and B's pending 250", /^A\b.*spendable 750\b/m.test(report.cftBalances) && /^B\b.*pending 250\b/m.test(report.cftBalances), report.cftBalances);
  check("CFT: the metadata read back names the token", /Example Token \(EXT\), 2 decimals/.test(report.cftMetadata), report.cftMetadata);
  check("CFT: no console error through the CFT steps", report.consoleErrors.length === errorsBefore, report.consoleErrors.slice(errorsBefore));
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

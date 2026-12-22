// Drives a real Chrome through the example page with the Umbra web client as its DApp Connector wallet (the wallet's
// connector page in an iframe on its own origin), as a user would: the page's password, the wallet list, the wallet's
// words field and approvals inside the frame, then the counter's or the CFT's actions. Every wait is a wait on the
// page's or the frame's DOM, bounded per action. It writes a record of the run to an output directory.
//
//   node scripts/run-preprod.mjs --words-file <env file> --words-var <NAME> [options]      (see --help)
//
// By default the run stops at the first approval of a transaction: it records the approval's text and refuses it, so
// nothing is sent. `--send` approves transactions.
//
// The wallet's words are read from the env file at run time, typed into the words field inside the frame and nowhere
// else, and never printed, logged, written or captured in a screenshot; the page's private state password is drawn at
// random per run and treated the same way. Everything written is redacted against both, and scanned for them at the end.
//
// `--rehearse stand-in|fake` plays the page's server, UmbraDB, the chain and the wallet on this machine
// (`scripts/run-preprod/rehearsal.mjs`); it needs Node's TypeScript transform: `npm run run:preprod:rehearse -- …`.

import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";

import puppeteer from "puppeteer-core";

import { keptPassword, leakScan, makePassword, readWords, redactor, selfCheck, throwawayPhrase } from "./run-preprod/secrets.mjs";

// ── what the driver finds on the page and in the wallet's frame ───────────────────────────────────────────────────
// The page: this repository's src/main.ts and src/ui/. The wallet: the Umbra web client's connector page
// (connector.html, src/connector/page.ts, approvals.ts, service.ts) and its Config (src/ui/config.ts).

const PAGE = {
  ready: "#app[data-ready='true']",
  isolation: "#isolation",
  settingsKey: "umbra-dapp-example:settings",
  password: "#password",
  wallet: "#wallets .wallet",
  walletName: ".wallet-name",
  walletConnect: ".wallet-connect",
  session: "#session-status",
  connectedPrefix: "connected to ",
  shimFrame: 'iframe[title="Umbra web client"]',
  log: ".log li",
  logDetails: "pre.log-details",
  counter: {
    deploy: "#counter-deploy",
    attach: "#counter-attach",
    address: "#counter-address",
    attached: "#counter-attached",
    increment: "#counter-increment",
    decrement: "#counter-decrement",
    amount: "#counter-amount",
    reset: "#counter-reset",
    read: "#counter-read",
    round: "#counter-round",
  },
  cft: {
    deploy: "#cft-deploy",
    attach: "#cft-attach",
    address: "#cft-address",
    attached: "#cft-attached",
    "register-a": "#cft-register-a",
    "register-b": "#cft-register-b",
    "mint-a": "#cft-mint",
    "mint-b": "#cft-mint",
    mintAmount: "#cft-mint-amount",
    "transfer-ab": "#cft-transfer",
    "transfer-ba": "#cft-transfer",
    transferAmount: "#cft-transfer-amount",
    "sweep-a": "#cft-sweep-a",
    "sweep-b": "#cft-sweep-b",
    "clear-a": "#cft-clear-a",
    "clear-b": "#cft-clear-b",
    publish: "#cft-publish",
    "read-metadata": "#cft-read-metadata",
    "read-balances": "#cft-read-balances",
    balances: "#cft-balances",
    metadata: "#cft-metadata",
    /** Pressed before the call's button: whom a mint goes to, which way a transfer goes. */
    pick: { "mint-a": "#cft-mint-to-a", "mint-b": "#cft-mint-to-b", "transfer-ab": "#cft-transfer-dir-ab", "transfer-ba": "#cft-transfer-dir-ba" },
    detach: "#cft-detach",
  },
  counterDetach: "#counter-detach",
};

/** The page's step-log names (`log.step(name, …)`); a finished step's line reads `<name> (<ms> ms)…`. */
const PAGE_STEPS = {
  connect: (wallet, network) => `connect ${wallet} (${network})`,
  storeCheck: "private state store (IndexedDB) written and read back",
  counterDeploy: "deploy counter",
  counterAttach: "attach counter",
  counterCall: (circuit) => `call ${circuit}`,
  readRound: "read round",
  cftDeploy: "deploy CFT (account A, the minter, made and stored in the private state store)",
  cftAttach: "attach CFT (accounts from the private state store)",
  cftCall: (label) => `call ${label}`,
  cftPublish: "call publishMetadata (A), then read its event back by transaction hash",
  cftBalances: "read CFT balances (decrypted in the page)",
  cftMetadata: "read MIP-0018 metadata through the provider's events",
};

const WALLET = {
  name: "Umbra web client",
  configKey: "umbra-wallet-config",
  root: "#connector",
  wordsField: "textarea#secret",
  wordsOk: 'button[data-action="words-ok"]',
  wordsProblem: "p.bad",
  approve: 'button[data-action="approve"]',
  refuse: 'button[data-action="refuse"]',
  approveArmed: 'button[data-action="approve"]:not([disabled])',
  refuseArmed: 'button[data-action="refuse"]:not([disabled])',
  approvalTitle: "section.card > h2",
  approvalOrigin: "section.card > p > span.mono",
  approvalLines: "section.card > p.small:not(.dim)",
  connectTitle: "Connect",
  /** Approvals of a transaction: the run stops at the first of these unless `--send`. */
  transactionTitles: ["Balance a transaction", "Submit a transaction", "Transfer"],
  /** The wallet shows this for a transaction it did not build; the page never asks for one. */
  foreignSubmitTitle: "Submit a transaction",
  refusalCode: "Rejected",
  fee: /The fee is ([0-9][0-9.,]*) DUST/,
  /** The frame's one line while no words field or approval is shown: opening, the sync under way, the last sync. */
  status: "#wallet-status",
  /** That line once a sync ended: its kind, seconds, megabytes, requests and Dust chains. */
  synced: /^Synced: (\w+) sync in ([\d.]+) s, ([\d.]+) MB received in ([\d,]+) requests\.(?: ([\d,]+) Dust chains?\.)?$/,
  /** One line per proof in the wallet's worker (src/worker.ts): `[umbra-proof] {location, rows, path, fallback, ms, heapBytes}`. */
  proofLine: /^\[umbra-proof\] (\{.*\})$/,
  /** The page prover's worker script (src/prove/prover-worker.ts); a proof server is reached at Config's `prover`. */
  proverWorker: /prover-worker/,
  /** Lines of the frame's console about proving or memory. */
  provingConsole: /prov(e|er|ing)|proof|memory|bytes/i,
};

// ── arguments ───────────────────────────────────────────────────────────────────────────────────────────────────

const OPTIONS = {
  "page-url": { type: "string", default: "http://127.0.0.1:10600", help: "the example page" },
  "wallet-url": { type: "string", default: "http://127.0.0.1:10610/connector.html", help: "the wallet's connector page (page setting)" },
  "umbradb-url": { type: "string", default: "http://127.0.0.1:10620", help: "the UmbraDB server the page reads (page setting)" },
  network: { type: "string", default: "preprod", help: "network id: page setting, connect(), wallet Config `network`" },
  "wallet-name": { type: "string", default: WALLET.name, help: "the wallet to pick in the page's list" },
  "wallet-server": { type: "string", help: "wallet Config `server`: the UmbraDB server the wallet syncs from" },
  "wallet-node": { type: "string", help: "wallet Config `node`: the node the wallet submits to" },
  "wallet-proving": { type: "string", help: "wallet Config `proving`: page | server" },
  "wallet-prover": { type: "string", help: "wallet Config `prover`: the proof server URL; with proving page, the page prover's fallback (a circuit above --wallet-page-rows, or one the page fails)" },
  "wallet-material": { type: "string", help: "wallet Config `material`: where the page prover downloads its material" },
  "wallet-threads": { type: "string", help: "wallet Config `threads`: the page prover's pool size (0: as many as allowed)" },
  "wallet-page-rows": { type: "string", help: "wallet Config `pageRows`: the largest dApp circuit (log2 of rows, 0–17) the page prover takes; a larger one goes to --wallet-prover" },
  "wallet-config": { type: "string", help: "more wallet Config keys as JSON, e.g. '{\"startDate\":\"2026-12-01\"}'" },
  scenario: { type: "string", default: "counter", help: "counter | cft | a comma list of actions (see below)" },
  until: { type: "string", help: "balance: stop at the first transaction approval, refusing it (the default without --send)" },
  send: { type: "boolean", default: false, help: "approve transactions: sends them" },
  "refuse-first": { type: "boolean", default: false, help: "with --send: refuse the first transaction approval, check the page shows Rejected, then retry and approve" },
  "counter-extra": { type: "boolean", default: false, help: "counter: also decrement(1) and reset" },
  "cft-sweep": { type: "boolean", default: false, help: "cft: sweep A after the mint" },
  "cft-transfer": { type: "boolean", default: false, help: "cft: sweep A, transfer A → B, sweep B" },
  "cft-clear-memos": { type: "boolean", default: false, help: "cft: clearMemos A" },
  "mint-amount": { type: "string", default: "1000", help: "cft: amount to mint to A" },
  "transfer-amount": { type: "string", default: "250", help: "cft: amount to transfer A → B" },
  headed: { type: "boolean", default: false, help: "show Chrome (default headless)" },
  out: { type: "string", help: "output directory for the run's record (default: a new directory under the system temp)" },
  "words-file": { type: "string", help: "env file holding the wallet's words" },
  "words-var": { type: "string", help: "the variable of the words file to read" },
  "action-timeout-min": { type: "string", default: "45", help: "limit per action (a 2^17 proof may take many minutes)" },
  "sync-timeout-min": { type: "string", default: "120", help: "limit for the first transaction action, which waits for the wallet's first sync" },
  "memory-interval-ms": { type: "string", default: "1000", help: "interval of the wallet process's memory samples" },
  "uasm-interval-ms": { type: "string", default: "10000", help: "interval of measureUserAgentSpecificMemory in the frame during transaction steps (0: before and after only)" },
  "shared-process": { type: "boolean", default: false, help: "leave the wallet frame in the page's renderer process (default: its own, origin-keyed)" },
  "profile-dir": { type: "string", help: "Chrome profile to use and keep (default: a fresh one, deleted at the end)" },
  "reset-page-store": { type: "boolean", default: false, help: "delete the page origin's IndexedDB (its private state store) in the profile before the run; the wallet's synced data stays" },
  "node-direct": { type: "string", help: "wallet.node: also try this node URL from the frame, beside Config's node and the wallet server's /midnight-node" },
  chrome: { type: "string", help: "Chrome executable (default $CHROME or the standard install)" },
  "keep-open": { type: "boolean", default: false, help: "with --headed: on failure leave Chrome open until Ctrl-C" },
  "self-check": { type: "boolean", default: false, help: "only check the redaction on a throwaway phrase" },
  rehearse: { type: "string", help: "stand-in | fake: play the servers and the wallet on this machine" },
  "rehearse-umbradb": { type: "string", default: "mock", help: "with --rehearse: mock (local chain) | real (reads the given --umbradb-url)" },
  help: { type: "boolean", default: false },
};

const ACTIONS_HELP = `Actions for a list scenario (the page is always opened first):
  connect, wallet.read, wallet.reach, isolation, reload,
  counter.deploy, counter.attach, counter.increment, counter.decrement, counter.reset, counter.read,
  cft.deploy, cft.attach, cft.register-a, cft.register-b, cft.mint-a, cft.mint-b, cft.sweep-a, cft.sweep-b,
  cft.transfer-ab, cft.transfer-ba, cft.clear-a, cft.clear-b, cft.publish, cft.read-metadata, cft.read-balances
Every option can also be given as UMBRA_RUN_<NAME> (e.g. UMBRA_RUN_WALLET_NODE).`;

const parse = () => {
  const { values } = parseArgs({ options: Object.fromEntries(Object.entries(OPTIONS).map(([k, v]) => [k, { type: v.type }])), strict: true });
  const args = {};
  for (const [name, spec] of Object.entries(OPTIONS)) {
    const env = process.env[`UMBRA_RUN_${name.toUpperCase().replaceAll("-", "_")}`];
    let value = values[name];
    if (value === undefined && env !== undefined) value = spec.type === "boolean" ? /^(1|true|yes)$/i.test(env) : env;
    args[name] = value ?? spec.default;
  }
  return args;
};

const usage = () =>
  `${Object.entries(OPTIONS)
    .map(([k, v]) => `  --${k}${v.type === "string" ? " <value>" : ""}${v.default !== undefined && v.type === "string" ? ` (default ${v.default})` : ""}${v.help ? `\n      ${v.help}` : ""}`)
    .join("\n")}\n${ACTIONS_HELP}`;

// ── small helpers ───────────────────────────────────────────────────────────────────────────────────────────────

const now = () => new Date().toISOString();
const minutes = (text) => Math.round(Number(text) * 60_000);
const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
};
const say = (text) => process.stdout.write(`[${now().slice(11, 19)}] ${text}\n`);
class Stop extends Error {}

/** Rejects after `ms` with `what` in its message; `clear()` cancels. */
const deadline = (ms, what) => {
  let timer;
  const promise = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer within ${Math.round(ms / 60_000)} min: ${what}`)), ms)));
  promise.catch(() => undefined);
  return { promise, clear: () => clearTimeout(timer) };
};

const execFileAsync = promisify(execFile);
/** Resident set size per pid, in bytes, from the operating system. */
const rssOf = async (pids) => {
  const list = [...new Set(pids.filter((p) => p !== undefined))];
  if (list.length === 0) return new Map();
  try {
    const { stdout } = await execFileAsync("ps", ["-o", "pid=,rss=", "-p", list.join(",")]);
    return new Map(stdout.trim().split("\n").filter(Boolean).map((line) => line.trim().split(/\s+/).map(Number)).map(([pid, kb]) => [pid, kb * 1024]));
  } catch {
    return new Map();
  }
};

/** Runs in a frame: what `measureUserAgentSpecificMemory` and `performance.memory` report there. */
const measureInFrame = async () => {
  const out = { crossOriginIsolated: globalThis.crossOriginIsolated === true };
  const pm = performance.memory;
  if (pm !== undefined) out.performanceMemory = { usedJSHeapSize: pm.usedJSHeapSize, totalJSHeapSize: pm.totalJSHeapSize, jsHeapSizeLimit: pm.jsHeapSizeLimit };
  if (typeof performance.measureUserAgentSpecificMemory !== "function") {
    out.uasm = "not available";
    return out;
  }
  try {
    const result = await performance.measureUserAgentSpecificMemory();
    const byScope = {};
    for (const entry of result.breakdown) {
      const scope = entry.attribution.length === 0 ? "unattributed" : entry.attribution.map((a) => a.scope).join("+");
      byScope[scope] = (byScope[scope] ?? 0) + entry.bytes;
    }
    out.uasm = { bytes: result.bytes, byScope };
  } catch (error) {
    out.uasm = `failed: ${error?.name ?? ""} ${error?.message ?? error}`;
  }
  return out;
};

const burn = (ms) => {
  const started = performance.now();
  while (performance.now() - started < ms) {
    // Busy on purpose: the process whose CPU time rises is this frame's.
  }
};

// ── the run ─────────────────────────────────────────────────────────────────────────────────────────────────────

const args = parse();
if (args.help) {
  console.log(usage());
  process.exit(0);
}

const checks = selfCheck();
if (args["self-check"]) {
  for (const c of checks) console.log(`${c.pass ? "pass" : "FAIL"}  ${c.name}`);
  process.exit(checks.every((c) => c.pass) ? 0 : 1);
}
if (!checks.every((c) => c.pass)) {
  console.error(`the redaction self-check failed: ${checks.filter((c) => !c.pass).map((c) => c.name).join(", ")}; nothing was run`);
  process.exit(1);
}

const rehearse = args.rehearse;
if (rehearse !== undefined && !["stand-in", "fake"].includes(rehearse)) throw new Error("--rehearse is stand-in or fake");
if (args.send && args.until !== undefined) throw new Error("--until and --send exclude each other");
if (args.until !== undefined && args.until !== "balance") throw new Error("--until takes only balance");
const SEND = args.send === true;

// The rehearsal plays the wallet on a scratch origin and UmbraDB on another, unless told otherwise.
if (rehearse !== undefined) {
  if (args["words-file"] !== undefined) throw new Error("a rehearsal never takes real words: it types a throwaway phrase");
  if (process.argv.every((a) => !a.startsWith("--wallet-url"))) args["wallet-url"] = "http://127.0.0.1:10691/connector.html";
  if (args["rehearse-umbradb"] === "mock" && process.argv.every((a) => !a.startsWith("--umbradb-url"))) args["umbradb-url"] = "http://127.0.0.1:10692";
}

const usesShimWallet = rehearse === "fake" || (rehearse === undefined && args["wallet-name"] === WALLET.name);
let phrase;
if (rehearse === "fake") phrase = throwawayPhrase(24);
else if (rehearse === undefined && usesShimWallet) {
  if (args["words-file"] === undefined || args["words-var"] === undefined) throw new Error("the Umbra web client needs --words-file <env file> --words-var <NAME>");
  phrase = readWords(args["words-file"], args["words-var"]);
}
// A kept profile keeps the page's encrypted private state store: its password is kept beside it, so the next run with
// the profile opens the store again (the contracts' private states, the CFT's accounts among them).
const PASSWORD_FILE = args["profile-dir"] === undefined ? undefined : join(resolve(args["profile-dir"]), "umbra-run-page-password");
if (PASSWORD_FILE !== undefined) mkdirSync(resolve(args["profile-dir"]), { recursive: true });
const password = PASSWORD_FILE === undefined ? makePassword() : keptPassword(PASSWORD_FILE);
const secrets = { phrase, password };
const redact = redactor(secrets);

const PAGE_URL = args["page-url"].replace(/\/+$/, "");
const PAGE_ORIGIN = originOf(PAGE_URL);
const WALLET_URL = args["wallet-url"];
const WALLET_ORIGIN = originOf(WALLET_URL);
const UMBRADB_URL = args["umbradb-url"].replace(/\/+$/, "");
const NETWORK = args.network;
const ACTION_MS = minutes(args["action-timeout-min"]);
const SYNC_MS = minutes(args["sync-timeout-min"]);
const MEMORY_MS = Number(args["memory-interval-ms"]);
const UASM_MS = Number(args["uasm-interval-ms"]);

/** The wallet Config keys this run sets; nothing of Config is secret. */
const walletConfig = (() => {
  const given = { network: NETWORK };
  if (args["wallet-server"] !== undefined) given.server = args["wallet-server"];
  if (args["wallet-node"] !== undefined) given.node = args["wallet-node"];
  if (args["wallet-proving"] !== undefined) {
    if (!["page", "server"].includes(args["wallet-proving"])) throw new Error("--wallet-proving is page or server");
    given.proving = args["wallet-proving"];
  }
  if (args["wallet-prover"] !== undefined) given.prover = args["wallet-prover"];
  if (args["wallet-material"] !== undefined) given.material = args["wallet-material"];
  if (args["wallet-threads"] !== undefined) given.threads = Number(args["wallet-threads"]);
  if (args["wallet-page-rows"] !== undefined) {
    const rows = Number(args["wallet-page-rows"]);
    if (!Number.isInteger(rows) || rows < 0 || rows > 17) throw new Error("--wallet-page-rows is an integer from 0 to 17");
    given.pageRows = rows;
  }
  if (args["wallet-config"] !== undefined) Object.assign(given, JSON.parse(args["wallet-config"]));
  return given;
})();

const OUT = resolve(args.out ?? join(tmpdir(), `umbra-dapp-run-${now().replace(/[:.]/g, "-")}`));
mkdirSync(join(OUT, "shots"), { recursive: true });
const files = {
  steps: join(OUT, "steps.jsonl"),
  memory: join(OUT, "memory.jsonl"),
  pageConsole: join(OUT, "page-console.log"),
  walletConsole: join(OUT, "wallet-console.log"),
  run: join(OUT, "run.json"),
  summary: join(OUT, "summary.md"),
};
for (const f of [files.steps, files.memory, files.pageConsole, files.walletConsole]) writeFileSync(f, "");
/** Every text the run writes goes through the redaction. */
const write = (file, text) => writeFileSync(file, redact(text));
const append = (file, text) => appendFileSync(file, redact(text));

const runInfo = {
  startedAt: now(),
  mode: rehearse === undefined ? "real" : `rehearsal (${rehearse}, UmbraDB ${args["rehearse-umbradb"]})`,
  scenario: args.scenario,
  sends: SEND,
  stopAt: SEND ? "none" : "the first transaction approval (refused)",
  refuseFirst: args["refuse-first"],
  page: { url: PAGE_URL, settings: { umbradbUrl: UMBRADB_URL, walletUrl: WALLET_URL, networkId: NETWORK } },
  wallet: { name: args["wallet-name"], url: WALLET_URL, configSet: usesShimWallet ? walletConfig : "not set (another wallet)" },
  words: phrase === undefined ? "none" : rehearse === "fake" ? "a throwaway phrase generated for this run" : `from ${args["words-file"]}, variable ${args["words-var"]}`,
  password: PASSWORD_FILE === undefined ? "random per run, not recorded" : `kept in ${PASSWORD_FILE} (mode 600), not recorded`,
  limits: { actionMinutes: ACTION_MS / 60_000, syncMinutes: SYNC_MS / 60_000, memoryIntervalMs: MEMORY_MS, uasmIntervalMs: UASM_MS },
  redactionSelfCheck: `${checks.filter((c) => c.pass).length}/${checks.length} pass`,
};
say(`record: ${OUT}`);

let rehearsal;
let browser;
let profile;
let exitCode = 0;
const stepEntries = [];
let current;
let stopRequested = false;
let refusedFirst = false;
let firstTransactionSeen = false;
const memoryState = { walletPid: undefined, pagePid: undefined, shared: undefined };
/** The page prover's workers alive now: it starts one at its first proof and keeps it for the next. */
const proverWorkers = new Set();
/** Every `[umbra-proof]` line of the wallet's worker, parsed, with the step it came in. */
const proofRecords = [];

try {
  if (rehearse !== undefined) {
    const { startRehearsal } = await import("./run-preprod/rehearsal.mjs");
    rehearsal = await startRehearsal({ mode: rehearse, pageUrl: PAGE_URL, walletUrl: WALLET_URL, umbradbUrl: UMBRADB_URL, mockUmbradb: args["rehearse-umbradb"] === "mock", network: NETWORK });
    if (rehearse === "stand-in" && process.argv.every((a) => !a.startsWith("--wallet-name"))) args["wallet-name"] = rehearsal.walletName;
    runInfo.wallet.name = args["wallet-name"];
  }

  // ── preflight: both servers answer, with the headers the run needs ──────────────────────────────────────────
  const preflight = {};
  const head = async (url) => {
    const answer = await fetch(url).catch((error) => ({ ok: false, status: String(error.cause?.code ?? error.message) }));
    return { ok: answer.ok, status: answer.status, coep: answer.headers?.get("cross-origin-embedder-policy") ?? null, corp: answer.headers?.get("cross-origin-resource-policy") ?? null, answer };
  };
  const pageHead = await head(PAGE_URL);
  preflight.page = { status: pageHead.status, coep: pageHead.coep };
  if (!pageHead.ok || pageHead.coep !== "require-corp") throw new Error(`the page ${PAGE_URL} answered ${pageHead.status} with COEP ${pageHead.coep}: start it first`);
  const walletHead = await head(WALLET_URL);
  preflight.wallet = { status: walletHead.status, coep: walletHead.coep, corp: walletHead.corp };
  if (!walletHead.ok || walletHead.coep !== "require-corp") throw new Error(`the wallet ${WALLET_URL} answered ${walletHead.status} with COEP ${walletHead.coep}: start it first`);
  const umbraHead = await head(`${UMBRADB_URL}/chain/head`);
  preflight.umbradb = { status: umbraHead.status, head: umbraHead.ok ? await umbraHead.answer.json().catch(() => null) : null };
  runInfo.preflight = preflight;
  say(`page ${preflight.page.status}, wallet ${preflight.wallet.status}, UmbraDB head ${JSON.stringify(preflight.umbradb.head ?? preflight.umbradb.status)}`);

  // ── Chrome ──────────────────────────────────────────────────────────────────────────────────────────────────
  // The wallet frame gets its own renderer process (origin-keyed), so the process's memory is the frame's and its
  // workers'; same-site frames otherwise share the page's process. Eager memory measurement answers at once instead
  // of at the next garbage collection (10 to 20 s).
  const chromeArgs = ["--no-first-run", "--no-default-browser-check", "--enable-blink-features=ForceEagerMeasureMemory"];
  if (!args["shared-process"]) chromeArgs.push("--enable-features=OriginKeyedProcessesByDefault");
  profile = args["profile-dir"] ?? mkdtempSync(join(tmpdir(), "umbra-dapp-run-profile-"));
  const executablePath = args.chrome ?? process.env.CHROME ?? (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome");
  browser = await puppeteer.launch({ executablePath, headless: !args.headed, userDataDir: profile, args: chromeArgs, defaultViewport: { width: 1280, height: 900 }, protocolTimeout: 0 });
  runInfo.chrome = { version: await browser.version(), args: chromeArgs, headless: !args.headed, profile: args["profile-dir"] ?? "fresh, deleted at the end" };
  const browserSession = await browser.target().createCDPSession();
  const page = await browser.newPage();
  if (rehearsal !== undefined) await rehearsal.prepare(page);
  if (args["reset-page-store"]) {
    const pageSession = await page.createCDPSession();
    await pageSession.send("Storage.clearDataForOrigin", { origin: PAGE_ORIGIN, storageTypes: "indexeddb" });
    await pageSession.detach();
    runInfo.pageStoreReset = `the IndexedDB of ${PAGE_ORIGIN} was deleted before the run`;
    say(`page store: the IndexedDB of ${PAGE_ORIGIN} deleted`);
  }

  // ── consoles, requests, workers ─────────────────────────────────────────────────────────────────────────────
  page.on("console", (message) => {
    const source = message.location()?.url ?? "";
    const fromWallet = originOf(source) === WALLET_ORIGIN;
    const line = `${now()} ${message.type()} ${message.text().slice(0, 4000)}${source === "" ? "" : `  (${source.split("?")[0]})`}\n`;
    append(fromWallet ? files.walletConsole : files.pageConsole, line);
    if (fromWallet && current !== undefined) current.wallet.console.push(redact(line.trim()));
    const proof = fromWallet ? WALLET.proofLine.exec(message.text()) : null;
    if (proof !== null) {
      let record;
      try {
        record = JSON.parse(proof[1]);
      } catch {
        record = { unreadable: proof[1].slice(0, 400) };
      }
      const kept = { at: now(), step: current?.step ?? null, ...record };
      proofRecords.push(kept);
      current?.wallet.proofs.push(kept);
    }
  });
  page.on("pageerror", (error) => append(files.pageConsole, `${now()} pageerror ${error.message}\n`));
  const proverUrl = walletConfig.prover;
  const materialUrl = walletConfig.material;
  page.on("request", (request) => {
    if (current === undefined) return;
    const url = request.url();
    const fromWallet = originOf(request.frame()?.url() ?? "") === WALLET_ORIGIN || request.frame() === null;
    if (!fromWallet) return;
    const path = current.wallet.network;
    if (proverUrl !== undefined && url.startsWith(proverUrl)) path.proofServer += 1;
    else if ((materialUrl !== undefined && url.startsWith(materialUrl)) || /\/srs\//.test(url)) path.material += 1;
    else if (walletConfig.server !== undefined && url.startsWith(walletConfig.server)) path.sync += 1;
    else if (/\/umbra\//.test(url)) path.sync += 1;
  });
  page.on("workercreated", (worker) => {
    const url = worker.url();
    if (WALLET.proverWorker.test(url)) proverWorkers.add(worker);
    if (current !== undefined) current.wallet.workers.push(url.split("?")[0]);
  });
  page.on("workerdestroyed", (worker) => proverWorkers.delete(worker));

  // ── the page's settings, written before its code runs on every load ──────────────────────────────────────────
  await page.evaluateOnNewDocument(
    (key, value, origin) => {
      if (location.origin === origin && window === window.top) localStorage.setItem(key, value);
    },
    PAGE.settingsKey,
    JSON.stringify({ umbradbUrl: UMBRADB_URL, walletUrl: WALLET_URL, networkId: NETWORK }),
    PAGE_ORIGIN,
  );

  // ── the wallet's Config, in its origin's own storage, from a top-level visit ──────────────────────────────────
  // The frame and a top-level document of the wallet's origin share local storage here: the page and the wallet are
  // the same site, so the frame's storage key is the same as a top-level visit's (checked again from inside the
  // frame once the page has loaded). Opened outside a frame, the connector page only says what it is for.
  if (usesShimWallet) {
    await page.goto(WALLET_URL, { waitUntil: "load" });
    runInfo.wallet.configStored = await page.evaluate(
      (key, given) => {
        let stored = {};
        try {
          stored = JSON.parse(localStorage.getItem(key) ?? "{}") ?? {};
        } catch {
          // An unreadable value is replaced.
        }
        const next = { ...stored, ...given };
        localStorage.setItem(key, JSON.stringify(next));
        return next;
      },
      WALLET.configKey,
      walletConfig,
    );
    await page.goto("about:blank");
  }

  // ── the wallet's frame ──────────────────────────────────────────────────────────────────────────────────────
  const walletFrame = () => page.frames().find((f) => originOf(f.url()) === WALLET_ORIGIN && f !== page.mainFrame());

  /** What the wallet's frame shows, without the words: the words field, an approval, or other text. */
  const walletScreen = async () => {
    const frame = walletFrame();
    if (frame === undefined) return { kind: "none" };
    const visible = await page.$eval(PAGE.shimFrame, (f) => !f.hidden).catch(() => false);
    return frame
      .evaluate(
        (w) => {
          const root = document.querySelector(w.root);
          if (document.querySelector(w.wordsField) !== null) return { kind: "words", problem: document.querySelector(w.wordsProblem)?.textContent ?? "" };
          if (document.querySelector(w.approve) !== null) {
            return {
              kind: "approval",
              title: document.querySelector(w.approvalTitle)?.textContent?.trim() ?? "",
              origin: document.querySelector(w.approvalOrigin)?.textContent?.trim() ?? "",
              lines: [...document.querySelectorAll(w.approvalLines)].map((p) => p.textContent.trim()),
              armed: document.querySelector(w.approveArmed) !== null,
            };
          }
          return { kind: "text", text: (root?.innerText ?? "").trim() };
        },
        WALLET,
      )
      .then((s) => ({ ...s, visible }))
      .catch(() => ({ kind: "none" }));
  };

  /** Resolves when the frame shows the words field or an approval; aborts with `signal`. */
  const waitWalletScreen = async (signal) => {
    for (;;) {
      if (signal.aborted) throw new Stop("aborted");
      const frame = walletFrame();
      if (frame === undefined) {
        await new Promise((r) => {
          const done = () => {
            page.off("frameattached", done);
            page.off("framenavigated", done);
            r();
          };
          page.on("frameattached", done);
          page.on("framenavigated", done);
          signal.addEventListener("abort", done, { once: true });
        });
        continue;
      }
      try {
        await frame.waitForFunction((a, b) => document.querySelector(a) !== null || document.querySelector(b) !== null, { polling: "mutation", timeout: 0, signal }, WALLET.wordsField, WALLET.approve);
        return;
      } catch (error) {
        if (signal.aborted) throw new Stop("aborted");
        // The frame went away (the page reloaded): look for the new one.
        if (!/detached|destroyed|Target closed|navigat/i.test(String(error?.message))) throw error;
      }
    }
  };

  /** The frame's screen text, sampled while a step runs, kept when it changes: the wallet's progress lines. */
  const watchWalletText = (entry) => {
    let last = "";
    const timer = setInterval(() => {
      void walletScreen().then((screen) => {
        if (screen.kind !== "text" || screen.text === "" || screen.text === last) return;
        last = screen.text;
        const text = redact(screen.text.replace(/\s+/g, " "));
        entry.wallet.screen.push({ at: now(), text });
        say(`  wallet: ${text}`);
      });
    }, 2000);
    return () => clearInterval(timer);
  };

  // ── memory ──────────────────────────────────────────────────────────────────────────────────────────────────
  /** Finds the renderer processes of the frame and of the page by the CPU time a short busy loop in each adds. */
  const identifyProcesses = async () => {
    const frame = walletFrame();
    if (frame === undefined) return;
    const cpu = async () => new Map((await browserSession.send("SystemInfo.getProcessInfo")).processInfo.filter((p) => p.type === "renderer").map((p) => [p.id, p.cpuTime]));
    const busiest = async (target, exclude) => {
      const before = await cpu();
      await target.evaluate(burn, 400);
      const after = await cpu();
      let best;
      for (const [pid, time] of after) {
        if (pid === exclude) continue;
        const delta = time - (before.get(pid) ?? 0);
        if (best === undefined || delta > best.delta) best = { pid, delta };
      }
      return best;
    };
    const wallet = await busiest(frame);
    const pageProcess = await busiest(page.mainFrame(), wallet?.pid);
    memoryState.walletPid = wallet?.pid;
    memoryState.pagePid = pageProcess !== undefined && pageProcess.delta > 0.25 ? pageProcess.pid : wallet?.pid;
    memoryState.shared = memoryState.pagePid === memoryState.walletPid;
  };

  const snapshot = async () => {
    const frame = walletFrame();
    const [inFrame, inPage, rss] = await Promise.all([
      frame === undefined ? undefined : frame.evaluate(measureInFrame).catch((e) => ({ error: String(e?.message ?? e) })),
      page.evaluate(measureInFrame).catch((e) => ({ error: String(e?.message ?? e) })),
      rssOf([memoryState.walletPid, memoryState.pagePid]),
    ]);
    return { at: now(), frame: inFrame, page: inPage, walletRss: rss.get(memoryState.walletPid), pageRss: rss.get(memoryState.pagePid) };
  };

  /** Samples the wallet's process at an interval while a step runs, keeping the peak; the UASM sampler is slower. */
  const sampleMemory = (entry, transaction) => {
    const memory = entry.memory;
    const sampleRss = () =>
      rssOf([memoryState.walletPid, memoryState.pagePid]).then((rss) => {
        const walletRss = rss.get(memoryState.walletPid);
        const pageRss = rss.get(memoryState.pagePid);
        if (walletRss === undefined && pageRss === undefined) return;
        memory.samples += 1;
        if (walletRss !== undefined && walletRss > (memory.walletRssPeak ?? 0)) memory.walletRssPeak = walletRss;
        if (pageRss !== undefined && pageRss > (memory.pageRssPeak ?? 0)) memory.pageRssPeak = pageRss;
        appendFileSync(files.memory, `${JSON.stringify({ at: now(), step: entry.step, walletPid: memoryState.walletPid, walletRss, pagePid: memoryState.pagePid, pageRss })}\n`);
      });
    void sampleRss();
    const rssTimer = setInterval(() => void sampleRss(), MEMORY_MS);
    let uasmTimer;
    if (transaction && UASM_MS > 0) {
      uasmTimer = setInterval(() => {
        const frame = walletFrame();
        void frame?.evaluate(measureInFrame).then(
          (m) => {
            const bytes = typeof m.uasm === "object" ? m.uasm.bytes : undefined;
            if (bytes !== undefined && bytes > (memory.frameUasmPeak?.bytes ?? 0)) memory.frameUasmPeak = { at: now(), ...m.uasm };
          },
          () => undefined,
        );
      }, UASM_MS);
    }
    return async () => {
      clearInterval(rssTimer);
      clearInterval(uasmTimer);
      await sampleRss();
    };
  };

  // ── screenshots: never while the words field is in the frame ─────────────────────────────────────────────────
  let shotIndex = 0;
  const wordsOnScreen = async () => {
    const frame = walletFrame();
    if (frame === undefined) return false;
    return frame.$(WALLET.wordsField).then((h) => h !== null, () => true);
  };
  const shoot = async (name) => {
    const file = join("shots", `${String(++shotIndex).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-").slice(0, 60)}.png`);
    if (await wordsOnScreen()) return "skipped: the words field was on screen";
    try {
      await page.screenshot({ path: join(OUT, file), fullPage: true });
    } catch (error) {
      return `failed: ${error.message}`;
    }
    // The words field may have appeared during the capture: such a picture is not kept.
    if (await wordsOnScreen()) {
      unlinkSync(join(OUT, file));
      return "dropped: the words field appeared during the capture";
    }
    return file;
  };

  // ── the page's log ──────────────────────────────────────────────────────────────────────────────────────────
  const logCount = () => page.$$eval(PAGE.log, (items) => items.length);
  /** The log lines added since `mark` items were there, oldest first. */
  const logSince = (mark) =>
    page.$$eval(
      PAGE.log,
      (items, m, detailsSelector) =>
        items
          .slice(0, Math.max(0, items.length - m))
          .reverse()
          .map((li) => {
            const details = li.querySelector(detailsSelector)?.textContent ?? "";
            return { status: li.dataset.status, text: li.textContent.slice(0, li.textContent.length - details.length).replace(/\s+/g, " ").trim(), details };
          }),
      mark,
      PAGE.logDetails,
    );

  /** Page-side condition: a finished line of step `name` among the lines added since `mark`. */
  const stepFinished = (mark, name) =>
    page.waitForFunction(
      (selector, m, n) =>
        [...document.querySelectorAll(selector)]
          .slice(0, Math.max(0, document.querySelectorAll(selector).length - m))
          .some((li) => (li.dataset.status === "done" || li.dataset.status === "failed") && li.textContent.includes(`${n} (`)),
      { polling: "mutation", timeout: 0 },
      PAGE.log,
      mark,
      name,
    );

  const finishedLine = async (mark, name) => (await logSince(mark)).findLast((l) => (l.status === "done" || l.status === "failed") && l.text.includes(`${name} (`));

  // ── the wallet's screens ────────────────────────────────────────────────────────────────────────────────────
  /**
   * Clicks in the wallet's frame once the shim shows the frame: the frame draws its screen before the page has acted
   * on the wallet's "show" notice, and a click on a hidden frame lands nowhere.
   */
  const clickInFrame = async (frame, selector) => {
    await page.waitForFunction((s) => document.querySelector(s)?.hidden === false, { polling: "mutation", timeout: 60_000 }, PAGE.shimFrame);
    // The frame lays out only once the page shows it: a click whose point was taken before that lands nowhere. Wait
    // until the frame has a viewport and the target's box stayed the same over two of the frame's animation frames.
    await frame.waitForFunction(
      (s) =>
        new Promise((resolve) => {
          const box = () => {
            const r = document.querySelector(s)?.getBoundingClientRect();
            return r === undefined || r.width === 0 || window.innerWidth === 0 ? "" : `${r.x},${r.y},${r.width},${r.height}`;
          };
          const first = box();
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(first !== "" && box() === first)));
        }),
      { polling: 100, timeout: 60_000 },
      selector,
    );
    // The click goes where a person's would: the frame's place in the window plus the target's place in the frame.
    // (`frame.click` takes its point wrongly for a frame that is a popup in a corner, in a process of its own: the
    // first click missed, and on a scrolled page it found no point at all.)
    const inFrame = await frame.$eval(selector, (el) => {
      el.scrollIntoView({ block: "nearest" });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    const host = await page.$eval(PAGE.shimFrame, (f) => {
      const r = f.getBoundingClientRect();
      return { x: r.x + f.clientLeft, y: r.y + f.clientTop };
    });
    await page.mouse.click(host.x + inFrame.x, host.y + inFrame.y);
  };

  const typeWords = async (entry) => {
    const frame = walletFrame();
    const screen = await walletScreen();
    if (screen.problem) throw new Error(`the wallet asks for its words again: ${redact(screen.problem)}`);
    if (phrase === undefined) throw new Error("the wallet asks for words and this run has none");
    await frame.waitForSelector(WALLET.wordsField);
    // The words are put into the field from the frame's own script context, not sent as key events: key events follow
    // the browser's focused frame, and a focus change while typing would send the words to the page's inputs. The
    // `input` event is what typing fires. Only lengths come back.
    const filled = await frame.evaluate(
      (selector, words) => {
        const field = document.querySelector(selector);
        if (field === null || field.value !== "") return { ok: false, length: field?.value.length ?? -1 };
        field.focus();
        field.value = words;
        field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
        return { ok: field.value.length === words.length, length: field.value.length };
      },
      WALLET.wordsField,
      phrase,
    );
    if (!filled.ok) throw new Error(`the words field could not be filled (it held ${filled.length} characters before or after)`);
    for (let attempt = 1; ; attempt++) {
      await clickInFrame(frame, WALLET.wordsOk);
      const taken = await frame.waitForFunction((s) => document.querySelector(s) === null, { polling: "mutation", timeout: 10_000 }, WALLET.wordsField).then(() => true, () => false);
      if (taken) break;
      const again = await walletScreen();
      if (again.kind !== "words" || again.problem !== "" || attempt === 3) throw new Error(`the words field stayed on screen${again.problem ? `: ${redact(again.problem)}` : ""}`);
    }
    entry.wallet.wordsTyped += 1;
    say("  wallet: words entered into the frame's field");
  };

  /** Records the approval on screen and approves or refuses it. Returns the decision. */
  const decideApproval = async (entry, screen) => {
    const frame = walletFrame();
    const shownAt = Date.now();
    const transaction = WALLET.transactionTitles.includes(screen.title);
    let decision = "approve";
    let why = "";
    if (screen.title === WALLET.foreignSubmitTitle) {
      decision = "refuse";
      why = "the page never submits a transaction the wallet did not build";
    } else if (transaction && !SEND) {
      decision = "refuse";
      why = "the run stops at the first transaction approval (no --send)";
      stopRequested = true;
    } else if (transaction && args["refuse-first"] && !refusedFirst) {
      decision = "refuse";
      why = "--refuse-first";
      refusedFirst = true;
    }
    if (transaction) firstTransactionSeen = true;
    await frame.waitForSelector(decision === "approve" ? WALLET.approveArmed : WALLET.refuseArmed, { timeout: 60_000 }).catch(() => {
      throw new Error(`the approval "${screen.title}" did not arm within 60 s (the frame must be visible and uncovered for 500 ms)`);
    });
    const armedAfterMs = Date.now() - shownAt;
    const full = await walletScreen();
    const record = {
      at: now(),
      title: full.title,
      origin: full.origin,
      lines: full.lines.map(redact),
      feeDust: WALLET.fee.exec(full.lines.join(" "))?.[1] ?? null,
      // From the click on the page's button that led to it, when the step clicked one.
      shownAfterClickMs: entry.clickedAt === undefined ? null : shownAt - entry.clickedAt,
      armedAfterMs,
      decision,
      ...(why === "" ? {} : { why }),
    };
    record.screenshot = await shoot(`${entry.step}-approval-${full.title}`);
    const key = JSON.stringify([full.title, full.lines]);
    for (let attempt = 1; ; attempt++) {
      // The full-page picture above changes the window for a moment, and the wallet disarms an approval whose frame
      // changed (its protection against a page that moves the frame under the pointer): wait until it is armed again.
      await frame.waitForSelector(decision === "approve" ? WALLET.approveArmed : WALLET.refuseArmed, { timeout: 60_000 });
      await clickInFrame(frame, decision === "approve" ? WALLET.approve : WALLET.refuse);
      const gone = await frame
        .waitForFunction(
          (approve, title, lines, k) => {
            if (document.querySelector(approve) === null) return true;
            const shown = JSON.stringify([document.querySelector(title)?.textContent?.trim() ?? "", [...document.querySelectorAll(lines)].map((p) => p.textContent.trim())]);
            return shown !== k;
          },
          { polling: "mutation", timeout: 5_000 },
          WALLET.approve,
          WALLET.approvalTitle,
          WALLET.approvalLines,
          key,
        )
        .then(() => true, () => false);
      if (gone) break;
      if (attempt === 3) throw new Error(`the approval "${full.title}" stayed on screen after three clicks on ${decision}`);
    }
    entry.approvals.push(record);
    say(`  wallet approval "${record.title}"${record.feeDust === null ? "" : `, fee ${record.feeDust} DUST`}${record.shownAfterClickMs === null ? "" : `, shown ${(record.shownAfterClickMs / 1000).toFixed(1)} s after the click`}: ${decision}${why === "" ? "" : ` (${why})`}`);
    return decision;
  };

  /**
   * Waits for `pageDone` (a page-side wait), serving the wallet's screens meanwhile: the words field is typed, an
   * approval decided. Bounded by `limitMs`.
   */
  const serveUntil = async (entry, pageDone, limitMs, what) => {
    const limit = deadline(limitMs, what);
    const page$ = pageDone.then((value) => ({ page: value }));
    page$.catch(() => undefined);
    try {
      let unread = 0;
      for (;;) {
        const abort = new AbortController();
        const screen$ = waitWalletScreen(abort.signal).then(() => ({ screen: true }));
        screen$.catch(() => undefined);
        const winner = await Promise.race([page$, screen$, limit.promise]);
        abort.abort();
        if (winner.page !== undefined) return winner.page;
        const screen = await walletScreen();
        if (screen.kind === "words") await typeWords(entry);
        else if (screen.kind === "approval") await decideApproval(entry, screen);
        else if (++unread > 50) throw new Error("the wallet's frame shows a screen the driver cannot read");
        if (screen.kind === "words" || screen.kind === "approval") unread = 0;
      }
    } finally {
      limit.clear();
    }
  };

  // ── steps ───────────────────────────────────────────────────────────────────────────────────────────────────
  const errorOf = (line) => {
    if (line === undefined) return undefined;
    const all = `${line.text}\n${line.details}`;
    const connector = /wallet (\w+): (\w+): (.*)/.exec(all);
    const plain = /\b(Rejected|InvalidRequest|InternalError|Disconnected|InsufficientFunds|PermissionRejected)\b: ?(.*)/.exec(all);
    const code = connector?.[2] ?? plain?.[1];
    const reason = connector?.[3] ?? plain?.[2];
    return { line: line.text, details: line.details, ...(code === undefined ? {} : { code, reason: reason?.trim() }) };
  };

  const parseFacts = (entry) => {
    const text = entry.pageLog.map((l) => `${l.text}\n${l.details}`).join("\n");
    const unique = (values) => [...new Set(values)];
    entry.txHashes = unique([...text.matchAll(/\btx ([0-9a-f]{64})\b/g), ...text.matchAll(/\btransaction ([0-9a-f]{64}) in block/g)].map((m) => m[1]));
    entry.blocks = unique([...text.matchAll(/in block (\d+)/g)].map((m) => Number(m[1])));
    entry.submitted = unique([...text.matchAll(/transaction (\S+) submitted by the wallet in (\d+) ms/g)].map((m) => m[1]));
    entry.statuses = unique([...text.matchAll(/on UmbraDB \((\w+)\)/g)].map((m) => m[1]));
    entry.contractAddresses = unique([...text.matchAll(/\baddress ([0-9a-f]{64})\b/g)].map((m) => m[1]));
    entry.proofs = [...text.matchAll(/proof of (\S+): the wallet (answered|failed) (\d+) ms/g)].map((m) => ({ circuit: m[1], ms: Number(m[3]), failed: m[2] === "failed" }));
    entry.keyMaterial = [...text.matchAll(/key material (\w+)\((\w+)\): ([\d.]+ (?:MB|bytes)) from \S+ in (\d+) ms/g)].map((m) => ({ call: m[1], circuit: m[2], size: m[3], ms: Number(m[4]) }));
  };

  const provingVerdict = (entry) => {
    const n = entry.wallet.network;
    const workers = entry.wallet.workers.filter((u) => WALLET.proverWorker.test(u));
    const said = entry.wallet.console.join("\n");
    const recorded = [...new Set(entry.wallet.proofs.map((p) => (p.path === "server" ? (p.fallback === null || p.fallback === undefined ? "proof server" : "proof server (fallback)") : p.path === "page" ? "page prover" : String(p.path))))];
    entry.wallet.provingPath = {
      verdict:
        recorded.length > 0
          ? recorded.join(" + ")
          : n.proofServer > 0 || /proof server/i.test(said)
          ? "proof server"
          : workers.length > 0 || n.material > 0 || /page prover/i.test(said)
            ? "page prover"
            : entry.proofs.length > 0 && proverWorkers.size > 0
              ? "page prover (its worker from an earlier step)"
              : "not seen",
      records: entry.wallet.proofs.map(({ location, rows, path, fallback, ms, heapBytes }) => ({ location, rows, path, fallback, ms, heapBytes })),
      proofServerRequests: n.proofServer,
      materialRequests: n.material,
      proverWorkers: workers.length,
      consoleLines: entry.wallet.console.filter((l) => WALLET.provingConsole.test(l)).slice(0, 40),
    };
  };

  /**
   * Runs one step: `body(entry)` does the work and may return extra fields; a failure stops the run. Every step ends
   * with the page's new log lines parsed, the memory peaks, a screenshot and one line in steps.jsonl.
   */
  const step = async (name, body, { transaction = false } = {}) => {
    const entry = {
      index: stepEntries.length + 1,
      step: name,
      startedAt: now(),
      result: "running",
      checks: [],
      values: {},
      approvals: [],
      wallet: { console: [], screen: [], proofs: [], workers: [], wordsTyped: 0, network: { proofServer: 0, material: 0, sync: 0 } },
      memory: { intervalMs: MEMORY_MS, samples: 0 },
    };
    current = entry;
    stepEntries.push(entry);
    say(`step ${entry.index}: ${name}`);
    const started = Date.now();
    let mark = 0;
    try {
      mark = await logCount().catch(() => 0);
    } catch {
      // No page yet.
    }
    entry.logMark = mark;
    if (transaction) entry.memory.before = await snapshot();
    const stopSampling = sampleMemory(entry, transaction);
    const stopWatching = watchWalletText(entry);
    try {
      await body(entry);
      entry.result = entry.result === "running" ? (entry.checks.every((c) => c.pass) ? "done" : "failed") : entry.result;
      if (entry.result === "failed" && entry.error === undefined) entry.error = { message: `check failed: ${entry.checks.filter((c) => !c.pass).map((c) => c.name).join("; ")}` };
    } catch (error) {
      entry.result = "failed";
      entry.error = { message: redact(error instanceof Error ? error.message : String(error)) };
    } finally {
      stopWatching();
      await stopSampling();
    }
    entry.endedAt = now();
    entry.ms = Date.now() - started;
    entry.pageLog = (await logSince(entry.logMark).catch(() => [])).map((l) => ({ status: l.status, text: redact(l.text), details: redact(l.details) }));
    parseFacts(entry);
    provingVerdict(entry);
    if (transaction) entry.memory.after = await snapshot();
    Object.assign(entry.memory, { walletPid: memoryState.walletPid, pagePid: memoryState.pagePid, sharedProcess: memoryState.shared });
    if (entry.result === "failed") {
      const failed = entry.pageLog.findLast((l) => l.status === "failed");
      if (failed !== undefined) entry.error = { ...entry.error, page: errorOf(failed) };
    }
    entry.screenshot = await shoot(name);
    delete entry.logMark;
    delete entry.clickedAt;
    append(files.steps, `${JSON.stringify(entry)}\n`);
    say(`  ${entry.result} in ${(entry.ms / 1000).toFixed(1)} s${entry.txHashes.length > 0 ? `, tx ${entry.txHashes.join(", ")}` : ""}${entry.memory.walletRssPeak ? `, wallet process peak ${(entry.memory.walletRssPeak / 1e6).toFixed(0)} MB` : ""}`);
    current = undefined;
    if (entry.result === "failed") throw new Stop(`step ${name} failed`);
    if (entry.result === "stopped") throw new Stop("stopped as asked");
  };

  /** Clicks a page button once the wallet's frame does not cover the page and the button is enabled. */
  const clickPage = async (selector) => {
    await page.waitForFunction((s) => document.querySelector(s)?.hidden !== false, { polling: "mutation", timeout: ACTION_MS }, PAGE.shimFrame);
    // A contract's controls are in its tab; the other tab's are in the page but not on screen.
    await page.evaluate((s) => {
      const panel = document.querySelector(s)?.closest("[role='tabpanel']");
      if (panel?.hidden) document.querySelector(`[aria-controls="${panel.id}"]`)?.click();
    }, selector);
    await page.waitForSelector(`${selector}:not([disabled])`, { visible: true, timeout: ACTION_MS });
    await page.click(selector);
  };

  /**
   * One page action: click `selector`, wait for step `name` to finish in the page's log, serving the wallet; then,
   * when it is done and `follow` is given, for that follow-up step too. A transaction refused by the stop switch ends
   * the run as "stopped"; a refusal by --refuse-first is checked and the action clicked again.
   */
  const pageAction = async (entry, selector, name, { follow, transaction = false } = {}) => {
    const limit = transaction && !firstTransactionSeen ? Math.max(ACTION_MS, SYNC_MS) : ACTION_MS;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const mark = await logCount();
      const refusedBefore = refusedFirst;
      await clickPage(selector);
      entry.clickedAt = Date.now();
      await serveUntil(entry, stepFinished(mark, name), limit, `the page's step "${name}"`);
      const line = await finishedLine(mark, name);
      if (line.status === "failed") {
        const error = errorOf(line);
        const refusal = error?.code === WALLET.refusalCode;
        if (stopRequested) {
          entry.checks.push({ name: "the refused transaction fails the page's step with the connector code Rejected and its reason", pass: refusal && (error.reason ?? "") !== "", detail: error });
          entry.result = refusal ? "stopped" : "failed";
          entry.stoppedAt = "the first transaction approval, refused as asked";
          return line;
        }
        if (!refusedBefore && refusedFirst) {
          entry.refusedFirst = error;
          entry.checks.push({ name: "a refused approval fails the page's step with the connector code Rejected and its reason", pass: refusal && (error.reason ?? "") !== "", detail: error });
          say("  refused on purpose; the page showed the refusal; clicking again to approve");
          continue;
        }
        throw new Error(`the page's step "${name}" failed`);
      }
      if (follow !== undefined) {
        await serveUntil(entry, stepFinished(mark, follow), ACTION_MS, `the page's step "${follow}"`);
        const followed = await finishedLine(mark, follow);
        if (followed.status === "failed") throw new Error(`the page's step "${follow}" failed`);
      }
      return line;
    }
    throw new Error(`the page's step "${name}" failed after the refusal`);
  };

  const text = (selector) => page.$eval(selector, (e) => ("value" in e && e.tagName !== "OUTPUT" ? e.value : e.textContent) ?? "");
  /** What a table or a block of the page shows, as the plain text the page keeps beside it. */
  const shown = (selector) => page.$eval(selector, (e) => e.dataset.text ?? "");
  /** Attach is offered only while no contract is attached: a panel that holds one lets go of it first. */
  const detach = (selector) => page.evaluate((s) => document.querySelector(`${s}:not([disabled])`)?.checkVisibility() && document.querySelector(s).click(), selector);

  // ── actions ─────────────────────────────────────────────────────────────────────────────────────────────────
  const deployed = { counter: undefined, cft: undefined };

  const actions = {
    open: () =>
      step("open the page", async (entry) => {
        await page.goto(PAGE_URL, { waitUntil: "load" });
        await page.waitForSelector(PAGE.ready, { timeout: ACTION_MS });
        const isolation = await text(PAGE.isolation);
        entry.checks.push({ name: "the page is cross-origin isolated", pass: /true/.test(isolation), detail: isolation });
        const wallets = await page.$$eval(`${PAGE.wallet} ${PAGE.walletName}`, (names) => names.map((n) => n.textContent));
        entry.values.wallets = wallets;
        entry.checks.push({ name: `the wallet list shows ${args["wallet-name"]}`, pass: wallets.includes(args["wallet-name"]), detail: wallets });
        if (usesShimWallet) {
          const frame = await page.waitForFrame((f) => originOf(f.url()) === WALLET_ORIGIN && f !== page.mainFrame(), { timeout: 60_000 }).catch(() => undefined);
          entry.checks.push({ name: "the shim framed the wallet's connector page", pass: frame !== undefined, detail: WALLET_URL });
          if (frame !== undefined) {
            await frame.waitForFunction(() => document.readyState === "complete", { timeout: ACTION_MS });
            const seen = await frame.evaluate(
              (key) => ({
                config: JSON.parse(localStorage.getItem(key) ?? "null"),
                isolated: globalThis.crossOriginIsolated === true,
                hardwareConcurrency: navigator.hardwareConcurrency ?? null,
                sharedArrayBuffer: typeof SharedArrayBuffer === "function",
              }),
              WALLET.configKey,
            );
            // The wallet's threaded prover (src/platform/browser.ts): min(8, hardwareConcurrency) threads, or Config's
            // `threads` below that, when the frame is cross-origin isolated; none otherwise. A dApp circuit (ZKIR v3)
            // is proved on one thread whatever the pool.
            const pool = Math.min(8, seen.hardwareConcurrency ?? 2);
            const asked = Number(seen.config?.threads ?? 0);
            entry.values.frameProver = {
              crossOriginIsolated: seen.isolated,
              sharedArrayBuffer: seen.sharedArrayBuffer,
              hardwareConcurrency: seen.hardwareConcurrency,
              threadedProverThreads: seen.isolated ? (asked > 0 ? Math.max(1, Math.min(pool, Math.round(asked))) : pool) : 0,
              dappCircuitThreads: 1,
            };
            runInfo.frameProver = entry.values.frameProver;
            const same = seen.config !== null && Object.entries(walletConfig).every(([k, v]) => JSON.stringify(seen.config[k]) === JSON.stringify(v));
            entry.values.walletConfigInFrame = seen.config;
            entry.checks.push({ name: "the frame reads the Config written by the top-level visit (shared local storage)", pass: same, detail: walletConfig });
            entry.checks.push({ name: "the wallet's frame is cross-origin isolated", pass: seen.isolated });
            runInfo.storage = same ? "shared: the frame reads what a top-level visit to the wallet origin wrote" : "NOT shared";
          }
        }
        await identifyProcesses();
        entry.values.processes = { ...memoryState };
      }),

    connect: () =>
      step("connect", async (entry) => {
        // The page asks for no password since it uses a fixed one; an older page with the field is still typed into.
        await page.waitForSelector(PAGE.wallet, { timeout: ACTION_MS });
        if ((await page.$(PAGE.password)) !== null && (await page.$eval(PAGE.password, (i) => !i.disabled))) {
          await page.click(PAGE.password, { count: 3 });
          await page.type(PAGE.password, password);
        }
        const mark = await logCount();
        const index = await page.$$eval(`${PAGE.wallet} ${PAGE.walletName}`, (names, n) => names.findIndex((x) => x.textContent === n), args["wallet-name"]);
        if (index < 0) throw new Error(`the page lists no wallet named ${args["wallet-name"]}`);
        await clickPage(`${PAGE.wallet}:nth-child(${index + 1}) ${PAGE.walletConnect}`);
        const done = page.waitForFunction(
          (session, prefix, selector, m) =>
            (document.querySelector(session)?.textContent ?? "").startsWith(prefix) ||
            [...document.querySelectorAll(selector)].slice(0, Math.max(0, document.querySelectorAll(selector).length - m)).some((li) => li.dataset.status === "failed"),
          { polling: "mutation", timeout: 0 },
          PAGE.session,
          PAGE.connectedPrefix,
          PAGE.log,
          mark,
        );
        await serveUntil(entry, done, ACTION_MS, "the page's session to connect");
        const session = await text(PAGE.session);
        entry.values.session = session;
        entry.checks.push({ name: "the page's session is connected", pass: session.startsWith(PAGE.connectedPrefix), detail: session });
        if (usesShimWallet) entry.checks.push({ name: "a Connect approval naming the page's origin was shown", pass: entry.approvals.some((a) => a.title === WALLET.connectTitle && a.origin === PAGE_ORIGIN) || entry.approvals.length === 0, detail: entry.approvals.map((a) => `${a.title} ${a.origin}`) });
      }),

    "wallet.read": () =>
      step(
        "wallet: read through the connector (configuration, addresses, balances after the sync)",
        async (entry) => {
          // What the page's own code can do: connect again (the wallet asks its Connect approval again, the connection
          // is the same), then the reads. Balances wait for the wallet's sync under way.
          const reads = page.evaluate(
            async (name, network, methods) => {
              const plain = (value) => JSON.parse(JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? v.toString() : v)));
              const failure = (e) => ({ code: e?.code ?? null, reason: e?.reason ?? null, message: String(e?.message ?? e) });
              const wallet = Object.values(window.midnight ?? {}).find((w) => w?.name === name);
              if (wallet === undefined) return { error: { message: `no wallet named ${name} in window.midnight` } };
              const out = { calls: {} };
              const started = performance.now();
              let api;
              try {
                api = await wallet.connect(network);
              } catch (e) {
                return { error: failure(e) };
              }
              out.connectMs = Math.round(performance.now() - started);
              for (const method of methods) {
                const t0 = performance.now();
                try {
                  const value = await api[method]();
                  out.calls[method] = { ms: Math.round(performance.now() - t0), value: plain(value) };
                } catch (e) {
                  out.calls[method] = { ms: Math.round(performance.now() - t0), error: failure(e) };
                }
              }
              return out;
            },
            args["wallet-name"],
            NETWORK,
            ["getConnectionStatus", "getConfiguration", "getShieldedAddresses", "getDustAddress", "getDustBalance", "getShieldedBalances"],
          );
          const read = await serveUntil(entry, reads, SYNC_MS, "the connector's reads (the balances wait for the wallet's sync)");
          if (read.error !== undefined) throw new Error(`the page's connect failed: ${read.error.code ?? ""} ${read.error.reason ?? read.error.message}`);
          entry.values.connector = read;
          for (const [method, answer] of Object.entries(read.calls)) entry.checks.push({ name: `${method} answers`, pass: answer.error === undefined, detail: answer.error ?? answer.ms });
          const dust = read.calls.getDustBalance?.value;
          if (dust !== undefined) say(`  connector: Dust balance ${dust.balance} specks (cap ${dust.cap}); shielded ${JSON.stringify(read.calls.getShieldedBalances?.value ?? {})}`);
          // The frame's own line once the sync ended: what the wallet says it took.
          const status = await walletFrame()
            ?.evaluate((selector) => document.querySelector(selector)?.textContent ?? "", WALLET.status)
            .catch(() => "");
          entry.values.walletStatus = redact(status ?? "");
          const synced = WALLET.synced.exec(status ?? "");
          if (synced !== null) {
            entry.values.sync = { kind: synced[1], seconds: Number(synced[2]), megabytesDown: Number(synced[3]), requests: Number(synced[4].replaceAll(",", "")), dustChains: synced[5] === undefined ? null : Number(synced[5].replaceAll(",", "")) };
            runInfo.walletSync = entry.values.sync;
          }
          const seen = stepEntries.flatMap((e) => e.wallet.screen);
          const firstSyncing = seen.find((l) => l.text.startsWith("Syncing"));
          const firstSynced = seen.find((l) => l.text.startsWith("Synced"));
          entry.values.syncSeen = { firstSyncingLineAt: firstSyncing?.at ?? null, firstSyncedLineAt: firstSynced?.at ?? null, lines: seen.length };
        },
        { transaction: true },
      ),

    "wallet.reach": () =>
      step("wallet: what Config points at answers the wallet's origin (node socket opened and closed, nothing sent; prover version; material files)", async (entry) => {
        const frame = walletFrame();
        if (frame === undefined) throw new Error("no wallet frame");
        const config = await frame.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "{}") ?? {}, WALLET.configKey);
        const configured = typeof config.node === "string" ? config.node : "";
        // The proof server's version, and the material source's smallest file a Dust proof needs and the largest
        // parameter file (2^17) a page proof fetches on demand: its first bytes only, with the size it reports.
        entry.values.sources = await frame.evaluate(
          async (prover, material) => {
            const get = async (url, range) => {
              const started = performance.now();
              try {
                const answer = await fetch(url, range === undefined ? {} : { headers: { Range: range } });
                const body = await answer.arrayBuffer();
                return { url, status: answer.status, bytes: body.byteLength, total: answer.headers.get("content-range")?.split("/")[1] ?? answer.headers.get("content-length"), ms: Math.round(performance.now() - started), ...(body.byteLength < 64 && /^text\//.test(answer.headers.get("content-type") ?? "") ? { text: new TextDecoder().decode(body).trim() } : {}) };
              } catch (e) {
                return { url, error: String(e?.message ?? e) };
              }
            };
            const base = (u) => u.trim().replace(/\/+$/, "");
            return {
              prover: prover ? await get(`${base(prover)}/version`) : null,
              material: material ? [await get(`${base(material)}/dust/10/spend.verifier`), await get(`${base(material)}/bls_midnight_2p17`, "bytes=0-15")] : null,
            };
          },
          typeof config.prover === "string" ? config.prover : "",
          typeof config.material === "string" ? config.material : "",
        );
        runInfo.sources = entry.values.sources;
        const answered = (r) => r !== null && r !== undefined && r.error === undefined && r.status >= 200 && r.status < 300;
        if (entry.values.sources.prover !== null) entry.checks.push({ name: "Config's proof server answers its version", pass: answered(entry.values.sources.prover), detail: entry.values.sources.prover });
        if (entry.values.sources.material !== null) entry.checks.push({ name: "Config's material source answers a proving file and the 2^17 parameters", pass: entry.values.sources.material.every(answered), detail: entry.values.sources.material });
        say(`  prover ${JSON.stringify(entry.values.sources.prover)}; material ${JSON.stringify(entry.values.sources.material)}`);
        const proxy = `${WALLET_ORIGIN.replace(/^http/, "ws")}/midnight-node`;
        const urls = [...new Set([configured, args["node-direct"], proxy].filter((u) => typeof u === "string" && u !== ""))];
        entry.values.node = await frame.evaluate(async (list) => {
          const open = (url) =>
            new Promise((resolve) => {
              const started = performance.now();
              let socket;
              try {
                socket = new WebSocket(url);
              } catch (e) {
                resolve({ ok: false, error: String(e?.message ?? e) });
                return;
              }
              let settled = false;
              const done = (result) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve({ ...result, ms: Math.round(performance.now() - started) });
              };
              // A bound on the handshake only: the socket is closed as soon as it opens, before any message.
              const timer = setTimeout(() => {
                socket.close();
                done({ ok: false, error: "the socket did not open within 15 s" });
              }, 15_000);
              socket.onopen = () => {
                socket.close(1000);
                done({ ok: true });
              };
              socket.onclose = (event) => done({ ok: false, closeCode: event.code, closeReason: event.reason });
            });
          const results = {};
          for (const url of list) results[url] = await open(url);
          return results;
        }, urls);
        for (const [url, result] of Object.entries(entry.values.node)) say(`  node socket ${url}: ${result.ok ? `opened in ${result.ms} ms` : `did not open (${result.error ?? `close ${result.closeCode} ${result.closeReason ?? ""}`})`}`);
        runInfo.nodeSocket = entry.values.node;
        entry.checks.push({ name: "Config's node accepts a WebSocket from the wallet's origin", pass: configured === "" || entry.values.node[configured]?.ok === true, detail: { configured, results: entry.values.node } });
      }),

    isolation: () =>
      step("isolation: the page cannot read the wallet's frame", async (entry) => {
        const probe = await page.evaluate((s) => {
          const frame = document.querySelector(s);
          const attempt = (read) => {
            try {
              read();
              return "read";
            } catch (error) {
              return error?.name ?? String(error);
            }
          };
          return {
            document: attempt(() => frame.contentWindow.document.body.innerHTML),
            localStorage: attempt(() => frame.contentWindow.localStorage.length),
            indexedDB: attempt(() => frame.contentWindow.indexedDB.databases()),
          };
        }, PAGE.shimFrame);
        entry.values.probe = probe;
        for (const [what, result] of Object.entries(probe)) entry.checks.push({ name: `the page's script reading the frame's ${what} is refused`, pass: result === "SecurityError", detail: result });
      }),

    reload: () =>
      step("reload the page", async () => {
        await page.reload({ waitUntil: "load" });
        await page.waitForSelector(PAGE.ready, { timeout: ACTION_MS });
        await identifyProcesses();
      }),

    "counter.deploy": () =>
      step("counter: deploy", async (entry) => {
        await pageAction(entry, PAGE.counter.deploy, PAGE_STEPS.counterDeploy, { follow: PAGE_STEPS.readRound, transaction: true });
        if (entry.result === "stopped") return;
        deployed.counter = (await text(PAGE.counter.attached)).trim();
        entry.values.address = deployed.counter;
        entry.values.round = (await text(PAGE.counter.round)).trim();
        entry.checks.push({ name: "a contract address is shown", pass: /^[0-9a-f]{64}$/.test(deployed.counter), detail: deployed.counter });
        entry.checks.push({ name: "round reads 0 after the deploy", pass: entry.values.round === "0", detail: entry.values.round });
      }, { transaction: true }),

    "counter.attach": () =>
      step("counter: attach by the remembered address", async (entry) => {
        const remembered = (await text(PAGE.counter.address)).trim();
        entry.values.remembered = remembered;
        if (deployed.counter !== undefined) entry.checks.push({ name: "the page remembered the deployed address", pass: remembered === deployed.counter, detail: { remembered, deployed: deployed.counter } });
        await detach(PAGE.counterDetach);
        await pageAction(entry, PAGE.counter.attach, PAGE_STEPS.counterAttach, { follow: PAGE_STEPS.readRound });
        entry.values.attached = (await text(PAGE.counter.attached)).trim();
        entry.values.round = (await text(PAGE.counter.round)).trim();
        entry.checks.push({ name: "the attached address is the remembered one", pass: entry.values.attached === remembered, detail: entry.values.attached });
      }),

    ...Object.fromEntries(
      ["increment", "decrement", "reset"].map((circuit) => [
        `counter.${circuit}`,
        (expect) =>
          step(`counter: ${circuit}${circuit === "decrement" ? "(1)" : ""}`, async (entry) => {
            if (circuit === "decrement") {
              await page.$eval(PAGE.counter.amount, (i) => (i.value = "1"));
            }
            await pageAction(entry, PAGE.counter[circuit], PAGE_STEPS.counterCall(circuit), { follow: PAGE_STEPS.readRound, transaction: true });
            if (entry.result === "stopped") return;
            entry.values.round = (await text(PAGE.counter.round)).trim();
            if (expect !== undefined) entry.checks.push({ name: `round reads ${expect}`, pass: entry.values.round === String(expect), detail: entry.values.round });
          }, { transaction: true }),
      ]),
    ),

    "counter.read": () =>
      step("counter: read round", async (entry) => {
        await pageAction(entry, PAGE.counter.read, PAGE_STEPS.readRound);
        entry.values.round = (await text(PAGE.counter.round)).trim();
      }),

    "cft.deploy": () =>
      step("cft: deploy (A is the minter)", async (entry) => {
        await pageAction(entry, PAGE.cft.deploy, PAGE_STEPS.cftDeploy, { follow: PAGE_STEPS.cftBalances, transaction: true });
        if (entry.result === "stopped") return;
        deployed.cft = (await text(PAGE.cft.address)).trim();
        entry.values.address = deployed.cft;
        entry.values.balances = await shown(PAGE.cft.balances);
        entry.checks.push({ name: "a contract address is shown", pass: /^[0-9a-f]{64}$/.test(deployed.cft), detail: deployed.cft });
      }, { transaction: true }),

    "cft.attach": () =>
      step("cft: attach by the remembered address", async (entry) => {
        await detach(PAGE.cft.detach);
        await pageAction(entry, PAGE.cft.attach, PAGE_STEPS.cftAttach, { follow: PAGE_STEPS.cftBalances });
        entry.values.attached = await text(PAGE.cft.attached);
        entry.values.balances = await shown(PAGE.cft.balances);
      }),

    ...Object.fromEntries(
      [
        ["register-a", "register A"],
        ["register-b", "register B"],
        ["mint-a", "mint to A"],
        ["mint-b", "mint to B"],
        ["sweep-a", "sweep A"],
        ["sweep-b", "sweep B"],
        ["transfer-ab", "transfer A → B"],
        ["transfer-ba", "transfer B → A"],
        ["clear-a", "clearMemos A"],
        ["clear-b", "clearMemos B"],
      ].map(([id, label]) => [
        `cft.${id}`,
        (expect) =>
          step(`cft: ${label}`, async (entry) => {
            if (id.startsWith("mint")) await page.$eval(PAGE.cft.mintAmount, (i, v) => (i.value = v), args["mint-amount"]);
            if (id.startsWith("transfer")) await page.$eval(PAGE.cft.transferAmount, (i, v) => (i.value = v), args["transfer-amount"]);
            if (PAGE.cft.pick[id] !== undefined) await page.$eval(PAGE.cft.pick[id], (choice) => choice.click());
            await pageAction(entry, PAGE.cft[id], PAGE_STEPS.cftCall(label), { follow: PAGE_STEPS.cftBalances, transaction: true });
            if (entry.result === "stopped") return;
            entry.values.balances = await shown(PAGE.cft.balances);
            if (expect !== undefined) entry.checks.push({ name: expect.name, pass: expect.test(entry.values.balances), detail: entry.values.balances });
          }, { transaction: true }),
      ]),
    ),

    "cft.publish": () =>
      step("cft: publishMetadata, read back by transaction hash", async (entry) => {
        const line = await pageAction(entry, PAGE.cft.publish, PAGE_STEPS.cftPublish, { transaction: true });
        if (entry.result === "stopped") return;
        entry.values.metadata = await shown(PAGE.cft.metadata);
        entry.checks.push({ name: "the page read the event back by its transaction hash", pass: /event read back by transactionHash/.test(line.text), detail: line.text });
      }, { transaction: true }),

    "cft.read-metadata": () =>
      step("cft: read the metadata through events", async (entry) => {
        await pageAction(entry, PAGE.cft["read-metadata"], PAGE_STEPS.cftMetadata);
        entry.values.metadata = await shown(PAGE.cft.metadata);
        const events = Number(/"events":\s*(\d+)/.exec(entry.values.metadata)?.[1] ?? 0);
        entry.checks.push({ name: "at least one metadata event is read", pass: events >= 1, detail: events });
      }),

    "cft.read-balances": () =>
      step("cft: read both balances", async (entry) => {
        await pageAction(entry, PAGE.cft["read-balances"], PAGE_STEPS.cftBalances);
        entry.values.balances = await shown(PAGE.cft.balances);
        entry.checks.push({ name: "both accounts are registered", pass: !/not registered/.test(entry.values.balances), detail: entry.values.balances });
      }),
  };

  // ── the scenario ────────────────────────────────────────────────────────────────────────────────────────────
  const amount = args["mint-amount"];
  const holds = (account, value) => ({ name: `${account} holds ${value} (spendable or pending)`, test: (t) => new RegExp(`^${account}\\b.*(spendable|pending) ${value}\\b`, "m").test(t) });
  const plan =
    args.scenario === "counter"
      ? [
          ["open"],
          ["connect"],
          ["wallet.read"],
          ["wallet.reach"],
          ["isolation"],
          ["counter.deploy"],
          ["counter.increment", 1],
          ["counter.increment", 2],
          ["reload"],
          ["connect"],
          ["counter.attach"],
          ["counter.increment", 3],
          ...(args["counter-extra"] ? [["counter.decrement", 2], ["counter.reset", 0]] : []),
        ]
      : args.scenario === "cft"
        ? [
            ["open"],
            ["connect"],
            ["wallet.read"],
            ["wallet.reach"],
            ["isolation"],
            ["cft.deploy"],
            ["cft.register-a"],
            ["cft.register-b"],
            ["cft.mint-a", holds("A", amount)],
            ["cft.read-balances"],
            ...(args["cft-sweep"] || args["cft-transfer"] ? [["cft.sweep-a"]] : []),
            ...(args["cft-transfer"] ? [["cft.transfer-ab"], ["cft.sweep-b", holds("B", args["transfer-amount"])]] : []),
            ...(args["cft-clear-memos"] ? [["cft.clear-a"]] : []),
            ["cft.publish"],
            ["cft.read-metadata"],
          ]
        : [["open"], ...args.scenario.split(",").map((a) => [a.trim()])];
  for (const [name] of plan) if (actions[name] === undefined) throw new Error(`unknown action ${name}\n${ACTIONS_HELP}`);
  runInfo.plan = plan.map(([name]) => name);

  try {
    for (const [name, expect] of plan) await actions[name](expect);
    runInfo.outcome = "completed";
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    if (error.message === "stopped as asked") runInfo.outcome = "stopped at the first transaction approval, refused as asked; nothing was sent";
    else {
      runInfo.outcome = `failed: ${error.message}`;
      exitCode = 1;
    }
  }

  // ── where the browser was left ──────────────────────────────────────────────────────────────────────────────
  const screen = await walletScreen();
  runInfo.finalState = {
    url: page.url(),
    session: await text(PAGE.session).catch(() => "unknown"),
    walletFrameShown: screen.visible ?? false,
    walletScreen: screen.kind === "words" ? "the words field" : screen.kind === "approval" ? `approval "${screen.title}"` : redact(screen.text ?? ""),
    lastPageLog: (await logSince(0).catch(() => [])).slice(-12).map((l) => redact(`${l.status} ${l.text}`)),
  };
  if (rehearsal !== undefined) runInfo.rehearsal = rehearsal.stats;
  runInfo.proofs = proofRecords;
  if (exitCode !== 0 && args.headed && args["keep-open"]) {
    say("failed: Chrome is left open as it is; press Ctrl-C to end");
    await new Promise((r) => process.once("SIGINT", r));
  }
} catch (error) {
  runInfo.outcome = `failed: ${redact(error instanceof Error ? error.message : String(error))}`;
  exitCode = 1;
} finally {
  runInfo.endedAt = now();
  await browser?.close().catch(() => undefined);
  await rehearsal?.stop().catch(() => undefined);
  if (profile !== undefined && args["profile-dir"] === undefined) rmSync(profile, { recursive: true, force: true });
}

// ── the record's summary ──────────────────────────────────────────────────────────────────────────────────────
const mb = (bytes) => (bytes === undefined ? "–" : `${(bytes / 1e6).toFixed(0)} MB`);
const rows = stepEntries.map((e) => {
  const proofs = e.proofs?.map((p) => `${p.circuit} ${(p.ms / 1000).toFixed(1)} s${p.failed ? " (failed)" : ""}`).join(", ") || "–";
  return `| ${e.index} | ${e.step} | ${e.result} | ${(e.ms / 1000).toFixed(1)} s | ${e.txHashes?.join("<br>") || "–"} | ${proofs} | ${e.wallet.provingPath?.verdict ?? "–"} | ${mb(e.memory.walletRssPeak)} |`;
});
const approvals = stepEntries.flatMap((e) => e.approvals.map((a) => `- step ${e.index}, **${a.title}** (${a.origin}), ${a.decision}${a.why ? ` (${a.why})` : ""}${a.shownAfterClickMs === null || a.shownAfterClickMs === undefined ? "" : `, shown ${(a.shownAfterClickMs / 1000).toFixed(1)} s after the click`}, armed after ${a.armedAfterMs} ms:\n${a.lines.map((l) => `  - ${l}`).join("\n")}`));
const failures = stepEntries.filter((e) => e.result === "failed").map((e) => `- step ${e.index} ${e.step}: ${e.error?.message ?? ""}${e.error?.page ? `\n  - page: ${e.error.page.line}${e.error.page.code ? `\n  - connector code ${e.error.page.code}, reason: ${e.error.page.reason}` : ""}` : ""}`);
const firstMemory = stepEntries.find((e) => e.memory.after !== undefined)?.memory.after;
const readEntry = stepEntries.find((e) => e.values.connector !== undefined);
const connectorCalls = readEntry === undefined ? [] : Object.entries(readEntry.values.connector.calls).map(([method, a]) => `- \`${method}\` (${a.ms} ms): ${a.error === undefined ? `\`${JSON.stringify(a.value)}\`` : `${a.error.code ?? ""} ${a.error.reason ?? a.error.message}`}`);
const proofRows = proofRecords.map((r) => `| ${r.step ?? "–"} | ${r.location ?? "–"} | ${r.rows ?? "–"} | ${r.path ?? "–"} | ${r.fallback ?? "–"} | ${r.ms ?? "–"} | ${r.heapBytes === null || r.heapBytes === undefined ? "–" : mb(r.heapBytes)} |`);
const summary = `# Run ${runInfo.startedAt}

- Mode: ${runInfo.mode}; scenario ${runInfo.scenario}; ${SEND ? "sends transactions" : "stops at the first transaction approval"}.
- Outcome: **${runInfo.outcome}**.
- Page ${PAGE_URL} (UmbraDB ${UMBRADB_URL}, network ${NETWORK}); wallet ${runInfo.wallet.name} at ${WALLET_URL}.
- Wallet Config set: \`${JSON.stringify(runInfo.wallet.configSet)}\`; storage: ${runInfo.storage ?? "not checked"}.
- Wallet process: ${memoryState.shared === undefined ? "not identified" : memoryState.shared ? "shared with the page (peaks include the page)" : "its own renderer process (peaks are the frame and its workers)"}; memory sampled every ${MEMORY_MS} ms (resident set size).
- In-frame measurements: measureUserAgentSpecificMemory ${typeof firstMemory?.frame?.uasm === "object" ? "works" : `→ ${firstMemory?.frame?.uasm ?? "not measured"}`}; performance.memory ${firstMemory?.frame?.performanceMemory ? "present (JS heap only)" : "absent"}.

| # | Step | Result | Duration | Transaction hash | Proofs (page's prove call to answer) | Proof path | Wallet process peak |
|---|---|---|---|---|---|---|---|
${rows.join("\n")}

## The wallet

- Frame: ${runInfo.frameProver === undefined ? "not measured" : `cross-origin isolated ${runInfo.frameProver.crossOriginIsolated}, SharedArrayBuffer ${runInfo.frameProver.sharedArrayBuffer}, hardwareConcurrency ${runInfo.frameProver.hardwareConcurrency}, threaded prover ${runInfo.frameProver.threadedProverThreads} threads, dApp circuits on ${runInfo.frameProver.dappCircuitThreads}`}.
- Sync (the frame's line): ${runInfo.walletSync === undefined ? (readEntry?.values.walletStatus || "not seen") : `${runInfo.walletSync.kind} sync in ${runInfo.walletSync.seconds} s, ${runInfo.walletSync.megabytesDown} MB received in ${runInfo.walletSync.requests} requests, ${runInfo.walletSync.dustChains ?? "–"} Dust chains`}.
- Node WebSocket from the wallet's origin: ${runInfo.nodeSocket === undefined ? "not checked" : Object.entries(runInfo.nodeSocket).map(([u, r]) => `${u} ${r.ok ? `opened (${r.ms} ms)` : `did not open (${r.error ?? `close ${r.closeCode}`})`}`).join("; ")}.
- Config's sources from the wallet's origin: ${runInfo.sources === undefined ? "not checked" : [runInfo.sources.prover, ...(runInfo.sources.material ?? [])].filter(Boolean).map((r) => `${r.url} ${r.error ?? `${r.status}${r.total ? `, ${r.total} bytes` : ""}${r.text ? ` "${r.text}"` : ""}`}`).join("; ")}.
- Memory after the reads (sync done): ${readEntry?.memory.after === undefined ? "–" : `wallet process ${mb(readEntry.memory.after.walletRss)}, in-frame ${typeof readEntry.memory.after.frame?.uasm === "object" ? mb(readEntry.memory.after.frame.uasm.bytes) : "–"}`}.

${connectorCalls.join("\n") || "No connector reads."}

## Proofs (the wallet's \`[umbra-proof]\` lines)

${proofRows.length === 0 ? "none" : `| Step | Location | Rows | Path | Fallback | ms | Prover memory |\n|---|---|---|---|---|---|---|\n${proofRows.join("\n")}`}

## Approvals

${approvals.join("\n") || "none"}

## Failures

${failures.join("\n") || "none"}

## Where the browser was left

${runInfo.finalState === undefined ? "–" : `- ${runInfo.finalState.url}; session: ${runInfo.finalState.session}; wallet frame ${runInfo.finalState.walletFrameShown ? "shown" : "hidden"}: ${runInfo.finalState.walletScreen || "nothing"}`}

Files: steps.jsonl (one entry per step), memory.jsonl, page-console.log, wallet-console.log (both redacted), shots/, run.json.
`;
write(files.summary, summary);
write(files.run, JSON.stringify(runInfo, null, 2));

// Nothing written may hold the words or the password.
const leaks = leakScan(secrets, OUT);
if (leaks.length > 0) {
  console.error(`LEAK: ${leaks.length} file(s) of the record hold a secret: ${leaks.join(", ")}`);
  exitCode = 1;
}
say(`${runInfo.outcome}; record in ${OUT}`);
process.exit(exitCode);

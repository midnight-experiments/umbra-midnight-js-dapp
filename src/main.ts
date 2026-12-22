// The example page: a header with the state of the server and the wallet, the settings, the wallets found in
// `window.midnight`, the contract panels as tabs, and the step log in a panel on the right edge. The connector shim is
// started first, with the wallet URL from the settings, so the Umbra web client is listed beside any wallet a browser
// extension injected.

import "@fontsource/outfit/latin-300.css";
import "@fontsource/outfit/latin-400.css";
import "@fontsource/outfit/latin-500.css";
import "@fontsource/outfit/latin-600.css";

import "./node-shims/globals.js";

import type { ConnectedAPI } from "@midnightntwrk/dapp-connector-api";

import { WALLET_RDNS } from "./connector-shim/protocol.js";
import { installShim } from "./connector-shim/shim.js";
import { ConnectorErrorLog, recordingConnectedAPI } from "./connector-errors.js";
import { disconnectedText, watchDisconnection } from "./disconnection.js";
import { openSession, type Session, type SessionEvent } from "./providers.js";
import { loadSettings, saveSettings, type Settings } from "./settings.js";
import { STORE_PASSWORD } from "./store-password.js";
import { cftPanel } from "./ui/cft-panel.js";
import { counterPanel } from "./ui/counter-panel.js";
import { describeCall, describeSessionEvent } from "./ui/describe.js";
import { actionButton, h, icon, onBusy } from "./ui/dom.js";
import { logPanel } from "./ui/log-panel.js";
import type { ContractPanel } from "./ui/panel.js";
import { StepLog } from "./ui/step-log.js";
import { TxProgress } from "./ui/tx-progress.js";
import { PageWalletFrame } from "./ui/wallet-frame.js";
import { testUmbradb } from "./umbradb-test.js";
import { listWallets, type WalletEntry } from "./wallets.js";

/** A contract address no contract has, under which the session writes and reads one record to check the store. */
const STORE_CHECK_ADDRESS = "00".repeat(32);
const TAB_KEY = "umbra-dapp-example:tab";
const FAUCETS: Record<string, string> = { preprod: "https://faucet.preprod.midnight.network/", preview: "https://faucet.preview.midnight.network/" };

const app = document.querySelector<HTMLElement>("#app");
if (app === null) throw new Error("the page has no #app element");

const connectorLog = new ConnectorErrorLog();
const log = new StepLog(connectorLog);
connectorLog.onCall((call) => log.add(call.failed ? "failed" : "info", describeCall(call)));

const settings: Settings = loadSettings(localStorage);
const walletFrame = new PageWalletFrame();
const progress = new TxProgress(connectorLog, log);

// ── small parts ────────────────────────────────────────────────────────────────────────────────────────────────

/** A numbered step's mark: its number, then a check mark once the step holds. */
const stepMark = (number: number) => {
  const element = h("span", { class: "step-mark", "aria-hidden": "true" }, String(number));
  return {
    element,
    set(done: boolean): void {
      element.dataset["done"] = String(done);
      element.textContent = done ? "✓" : String(number);
    },
  };
};

/** A state shown in the header: a dot and a few words. */
const pill = (id: string) => {
  const text = h("span");
  const element = h("span", { class: "pill", id, "data-state": "idle" }, h("span", { class: "dot", "aria-hidden": "true" }), text);
  return {
    element,
    set(state: "ok" | "bad" | "idle", words: string): void {
      element.dataset["state"] = state;
      text.textContent = words;
    },
  };
};

const umbraMark = stepMark(1);
const walletMark = stepMark(2);
const contractMark = stepMark(3);
const umbraPill = pill("umbradb-pill");
const walletPill = pill("wallet-pill");
umbraPill.set("idle", "UmbraDB · not tested");
walletPill.set("idle", "No wallet");

// ── settings ───────────────────────────────────────────────────────────────────────────────────────────────────

const field = (id: string, label: string, value: string) => {
  const input = h("input", { id, type: "text", value, spellcheck: "false" });
  return [h("label", { class: "field" }, label, input), input] as const;
};
const [umbraField, umbraInput] = field("setting-umbradb", "UmbraDB URL", settings.umbradbUrl);
const [walletField, walletInput] = field("setting-wallet", "Wallet URL", settings.walletUrl);
const [networkField, networkInput] = field("setting-network", "Network", settings.networkId);
const saveButton = actionButton(
  "Save and reload",
  async () => {
    try {
      saveSettings(localStorage, { umbradbUrl: umbraInput.value, walletUrl: walletInput.value, networkId: networkInput.value });
      location.reload();
    } catch (error) {
      log.add("failed", "settings not saved", [error instanceof Error ? error.message : String(error)]);
    }
  },
  { id: "settings-save", class: "primary" },
);

/** Whether the UmbraDB URL in the field, saved or not, answers this page. */
const umbraTestResult = h("output", { id: "umbradb-test-result", class: "test-result" }, "Not tested yet.");
const headChip = h("span", { class: "chip" });
const umbraFacts = h("div", { class: "chips", hidden: true }, headChip, h("span", { class: "chip ok" }, "mod-chain answers"), h("span", { class: "chip ok" }, "mod-contracts answers"));
let head = 0;
/** The newest block the page has seen on its UmbraDB: from the test, then from each transaction it follows. */
const showHead = (height: number): void => {
  if (height <= head) return;
  head = height;
  headChip.textContent = `block ${height.toLocaleString("en-US")}`;
  umbraPill.set("ok", `UmbraDB · block ${height.toLocaleString("en-US")}`);
};
const runTest = async (): Promise<void> => {
  const url = umbraInput.value.trim();
  umbraTestResult.value = "Testing…";
  umbraTestResult.dataset["reached"] = "";
  const result = await testUmbradb(umbraInput.value);
  umbraTestResult.value = result.text;
  umbraTestResult.dataset["reached"] = String(result.reached);
  log.add(result.reached ? "done" : "failed", `test UmbraDB ${url}: ${result.text}`, result.details);
  // The marks above are about the server the page reads, which is the saved one.
  if (url !== settings.umbradbUrl) return;
  umbraMark.set(result.reached);
  umbraFacts.hidden = !result.reached;
  if (result.reached && result.height !== undefined) {
    head = 0;
    showHead(result.height);
  } else umbraPill.set("bad", "UmbraDB not reached");
};
const umbraTestButton = actionButton("Test", runTest, { id: "umbradb-test", class: "small" });

const settingsSection = h(
  "section",
  { class: "card", id: "settings", hidden: true },
  h("div", { class: "card-head" }, h("h2", {}, "Settings")),
  h("p", { class: "hint" }, "Kept in this browser. Saving reloads the page and ends the wallet session."),
  h("div", { class: "fields" }, umbraField, walletField, networkField),
  h(
    "div",
    { class: "row" },
    saveButton,
    actionButton("Test this UmbraDB URL", runTest, { id: "settings-test" }),
    h("span", { class: "hint", id: "isolation" }, `Cross-origin isolated: ${String(globalThis.crossOriginIsolated === true)}.`),
  ),
);
const settingsButton = h("button", { type: "button", id: "settings-toggle", class: "small", "aria-expanded": "false" }, icon("M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4", 15), "Settings");
settingsButton.addEventListener("click", () => {
  settingsSection.hidden = !settingsSection.hidden;
  settingsButton.setAttribute("aria-expanded", String(!settingsSection.hidden));
});

// ── the contract panels, as tabs ───────────────────────────────────────────────────────────────────────────────

const tabMarks = new Map<string, HTMLElement>();
const showAttached = (): void => {
  for (const panel of panels) tabMarks.get(panel.key)!.textContent = panel.attached ? "✓ attached" : "";
  contractMark.set(panels.some((panel) => panel.attached));
};
const panels: ContractPanel[] = [
  counterPanel(log, settings, localStorage, location.origin, () => showAttached()),
  cftPanel(log, settings, localStorage, location.origin, () => showAttached()),
];
const tabs = panels.map((panel) => {
  const mark = h("span", { class: "tab-mark" });
  tabMarks.set(panel.key, mark);
  return h("button", { type: "button", role: "tab", class: "tab", id: `tab-${panel.key}`, "aria-selected": "false", "aria-controls": panel.element.id }, panel.title, mark);
});
const selectTab = (key: string): void => {
  panels.forEach((panel, index) => {
    const selected = panel.key === key;
    panel.element.hidden = !selected;
    tabs[index]!.setAttribute("aria-selected", String(selected));
  });
  localStorage.setItem(TAB_KEY, key);
};
tabs.forEach((tab, index) => tab.addEventListener("click", () => selectTab(panels[index]!.key)));

/** What failed last, beside the controls; the log has the same lines. */
const refusalTitle = h("strong");
const refusalLines = h("pre");
const refusalClose = h("button", { type: "button", class: "small", id: "refusal-dismiss" }, "Dismiss");
const refusal = h("div", { class: "refusal", role: "alert", hidden: true }, h("div", { class: "refusal-text" }, refusalTitle, refusalLines), refusalClose);
refusalClose.addEventListener("click", () => (refusal.hidden = true));
log.onRefusal((title, lines) => {
  refusalTitle.textContent = title;
  refusalLines.textContent = lines.join("\n");
  refusalLines.hidden = lines.length === 0;
  refusal.hidden = false;
});
onBusy((busy) => {
  if (busy) refusal.hidden = true;
});

// ── wallets and session ────────────────────────────────────────────────────────────────────────────────────────

const walletList = h("ul", { id: "wallets", class: "wallets" });
const sessionStatus = h("output", { id: "session-status" }, "not connected");
/** What the wallet waits for, when the page knows: beside the session's state, and in the transaction's progress. */
const walletHint = h("span", { class: "hint", id: "wallet-hint" });
const needWallet = h("p", { class: "notice", id: "need-wallet" }, "Connect a wallet first: deploying, attaching and every call need a session.");
let session: Session | undefined;
/** The wallet of the last connect, offered again when the wallet ends the connection. */
let lastWallet: WalletEntry | undefined;
const isUmbra = (wallet: WalletEntry | undefined): boolean => wallet?.rdns === WALLET_RDNS;

const setHint = (text: string): void => {
  walletHint.textContent = text;
  progress.hint.textContent = text;
};
/** A wallet in a browser extension opens its own window; the Umbra web client's frame says when it wants an answer. */
const waitingOnWallet = (waiting: boolean): void => {
  if (isUmbra(lastWallet)) return;
  setHint(waiting ? "Waiting for the wallet. Answer in its own window, outside this page." : "");
};
walletFrame.onChange(() => {
  if (isUmbra(lastWallet)) setHint(walletFrame.asked ? "Waiting for your answer in the Umbra web client's popup." : "");
  showWalletToggles();
});
connectorLog.onStart(({ method }) => {
  if (method === "balanceUnsealedTransaction") waitingOnWallet(true);
});
connectorLog.onCall(({ method }) => {
  if (method === "balanceUnsealedTransaction") waitingOnWallet(false);
});

const reconnectButton = actionButton("Connect again", async () => (lastWallet === undefined ? undefined : connect(lastWallet)), { id: "reconnect", class: "small", hidden: true });
const refreshButton = actionButton("Find wallets again", async () => showWallets(), { id: "wallets-refresh", class: "small" });

/** Shows or hides the Umbra web client's frame between its requests: its own status at any time. */
const walletToggles = [h("button", { type: "button", id: "wallet-open", class: "small", hidden: true }), h("button", { type: "button", id: "wallet-open-header", class: "small", hidden: true })];
const showWalletToggles = (): void => {
  const offered = session !== undefined && isUmbra(lastWallet);
  for (const toggle of walletToggles) {
    toggle.hidden = !offered;
    toggle.textContent = walletFrame.keptOpen ? "Hide wallet" : "Open wallet";
    toggle.setAttribute("aria-expanded", String(walletFrame.keptOpen));
  }
};
for (const toggle of walletToggles) toggle.addEventListener("click", () => walletFrame.setKeptOpen(!walletFrame.keptOpen));
const connectedNote = h(
  "div",
  { class: "connected", hidden: true },
  h("span", { class: "hint" }, "The private state store was written and read back. It is not protected by a password."),
  h("div", { class: "row" }, walletToggles[0], h("span", { class: "hint", id: "wallet-open-hint" }, "The wallet's own screen, in its popup.")),
);

const setSession = (next: Session | undefined, text: string): void => {
  session = next;
  sessionStatus.value = text;
  // A check mark before a good state (style.css), so it reads at a glance.
  sessionStatus.dataset["ok"] = String(next !== undefined);
  reconnectButton.hidden = true;
  walletMark.set(next !== undefined);
  walletPill.set(next !== undefined ? "ok" : "idle", next !== undefined ? (lastWallet?.name ?? "Wallet connected") : "No wallet");
  walletList.hidden = next !== undefined;
  refreshButton.hidden = next !== undefined;
  connectedNote.hidden = next === undefined;
  connectedNote.querySelector<HTMLElement>("#wallet-open-hint")!.hidden = !isUmbra(lastWallet);
  needWallet.hidden = next !== undefined;
  if (next === undefined) walletFrame.setKeptOpen(false);
  for (const panel of panels) panel.setSession(next);
  showWalletToggles();
  showAttached();
};

watchDisconnection(
  connectorLog,
  () => session !== undefined,
  (failure) => {
    const text = disconnectedText(failure);
    setSession(undefined, text);
    walletPill.set("bad", "Wallet disconnected");
    reconnectButton.hidden = lastWallet === undefined;
    log.add("failed", text);
  },
);

/** Writes, reads back and removes one record, so a wrong store or a failing IndexedDB shows before a contract does. */
const checkPrivateStore = async (opened: Session): Promise<void> => {
  const states = opened.privateStateProvider.forContract(STORE_CHECK_ADDRESS);
  const written = { checkedAt: new Date().toISOString() };
  await states.set("store-check", written);
  const read = (await states.get("store-check")) as typeof written | null;
  await states.remove("store-check");
  if (read?.checkedAt !== written.checkedAt) throw new Error("the private state store gave back another value than it was given");
};

const connect = async (wallet: WalletEntry): Promise<void> => {
  lastWallet = wallet;
  setSession(undefined, `connecting to ${wallet.name}…`);
  waitingOnWallet(true);
  const connected = await log.step(`connect ${wallet.name} (${settings.networkId})`, () => wallet.api.connect(settings.networkId));
  waitingOnWallet(false);
  if (connected === undefined) {
    setSession(undefined, "not connected");
    return;
  }
  const opened = await log.step("open providers and private state", () =>
    openSession({
      connected: recordingConnectedAPI(connected as ConnectedAPI, connectorLog),
      umbradbUrl: settings.umbradbUrl,
      networkId: settings.networkId,
      password: STORE_PASSWORD,
      onEvent: (event: SessionEvent) => {
        log.add("error" in event ? "failed" : "info", describeSessionEvent(event));
        progress.event(event);
        if (event.kind === "finalized") showHead(event.height);
      },
    }),
  );
  if (opened === undefined) {
    setSession(undefined, "not connected");
    return;
  }
  const checked = await log.step("private state store (IndexedDB) written and read back", async () => {
    await checkPrivateStore(opened);
    return true;
  });
  if (checked === undefined) {
    setSession(undefined, "private state store failed");
    return;
  }
  setSession(opened, `connected to ${wallet.name} on ${settings.networkId}; private state account ${opened.accountId}`);
};

const showWallets = (): void => {
  // The Umbra web client first, then the others in the order they were found.
  const found = listWallets(window.midnight);
  const wallets = [...found.filter(isUmbra), ...found.filter((wallet) => !isUmbra(wallet))];
  walletList.replaceChildren(
    ...wallets.map((wallet) =>
      h(
        "li",
        { class: "wallet", "data-key": wallet.key },
        wallet.icon === "" ? h("span", { class: "wallet-icon", "aria-hidden": "true" }, wallet.name.slice(0, 1)) : h("img", { src: wallet.icon, alt: "", width: "36", height: "36" }),
        h(
          "div",
          { class: "wallet-words" },
          h("span", { class: "wallet-name" }, wallet.name),
          h("span", { class: "wallet-meta" }, `${wallet.rdns} · API ${wallet.apiVersion} · ${isUmbra(wallet) ? "opens in a popup on this page" : "opens in its own window"}`),
        ),
        actionButton("Connect", () => connect(wallet), { class: "wallet-connect primary small" }),
      ),
    ),
  );
  if (wallets.length === 0) walletList.append(h("li", { class: "hint" }, "No DApp Connector 4.x wallet found in window.midnight."));
};

// ── layout ─────────────────────────────────────────────────────────────────────────────────────────────────────

const faucet = FAUCETS[settings.networkId];
const foot =
  faucet === undefined
    ? []
    : [
        h(
          "footer",
          { class: "foot" },
          h("span", {}, "The wallet pays each transaction's fee. Test tokens for this network:"),
          h("a", { href: faucet, target: "_blank", rel: "noreferrer", id: "faucet-link" }, `${settings.networkId.slice(0, 1).toUpperCase()}${settings.networkId.slice(1)} faucet`),
        ),
      ];

app.replaceChildren(
  h(
    "header",
    { class: "top" },
    h("div", { class: "title" }, h("h1", {}, "Umbra dApp example"), h("p", { class: "hint" }, "Contracts read from the UmbraDB server, never from the wallet's indexer.")),
    h("div", { class: "states" }, umbraPill.element, h("span", { class: "pill", id: "network-pill" }, settings.networkId), walletPill.element, walletToggles[1], settingsButton),
  ),
  h(
    "main",
    { class: "page" },
    settingsSection,
    h(
      "div",
      { class: "setup" },
      h(
        "section",
        { class: "card", id: "umbradb" },
        h("div", { class: "card-head" }, umbraMark.element, h("h2", {}, "UmbraDB server"), umbraTestButton),
        h("div", { class: "mono" }, settings.umbradbUrl),
        umbraTestResult,
        umbraFacts,
      ),
      h(
        "section",
        { class: "card", id: "connect" },
        h("div", { class: "card-head" }, walletMark.element, h("h2", {}, "Wallet"), refreshButton),
        walletList,
        h("p", { class: "row session" }, sessionStatus, walletHint, reconnectButton),
        connectedNote,
      ),
    ),
    h(
      "section",
      { class: "card contracts", id: "contracts" },
      h("div", { class: "card-head" }, contractMark.element, h("h2", {}, "Contract")),
      h("div", { class: "tabs", role: "tablist" }, ...tabs),
      h("div", { class: "contract-body" }, needWallet, progress.element, refusal, ...panels.map((panel) => panel.element)),
    ),
  ),
  ...foot,
  logPanel(log),
);

const rememberedTab = localStorage.getItem(TAB_KEY);
selectTab(panels.some((panel) => panel.key === rememberedTab) ? rememberedTab! : panels[0]!.key);
showAttached();

try {
  installShim({ walletUrl: settings.walletUrl, createFrame: walletFrame.create });
  log.add("info", `Umbra web client shim started with ${settings.walletUrl}`);
} catch (error) {
  log.add("failed", "the Umbra web client shim did not start", [error instanceof Error ? error.message : String(error)]);
}
showWallets();
// Not one of the page's actions: a server that does not answer must not keep the wallet's Connect disabled.
void runTest();

app.dataset["ready"] = "true";

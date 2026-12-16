// The example page: settings, the wallets found in `window.midnight`, the private state password, the contract panels
// and the step log. The connector shim is started first, with the wallet URL from the settings, so the Umbra web
// client is listed beside any wallet a browser extension injected.

import "./node-shims/globals.js";

import type { ConnectedAPI } from "@midnightntwrk/dapp-connector-api";
import { validatePassword } from "@midnight-ntwrk/midnight-js-utils";

import { installShim } from "./connector-shim/shim.js";
import { ConnectorErrorLog, recordingConnectedAPI } from "./connector-errors.js";
import { disconnectedText, watchDisconnection } from "./disconnection.js";
import { openSession, type Session } from "./providers.js";
import { loadSettings, saveSettings, type Settings } from "./settings.js";
import { counterPanel } from "./ui/counter-panel.js";
import { actionButton, h } from "./ui/dom.js";
import type { ContractPanel } from "./ui/panel.js";
import { StepLog } from "./ui/step-log.js";
import { listWallets, type WalletEntry } from "./wallets.js";

/** A contract address no contract has, under which the session writes and reads one record to check the store. */
const STORE_CHECK_ADDRESS = "00".repeat(32);

const app = document.querySelector<HTMLElement>("#app");
if (app === null) throw new Error("the page has no #app element");

const connectorLog = new ConnectorErrorLog();
const log = new StepLog(connectorLog);
connectorLog.onCall(({ method, ms, failed }) => log.add(failed ? "failed" : "info", `wallet ${method} ${failed ? "failed" : "answered"} in ${Math.round(ms)} ms`));

const settings: Settings = loadSettings(localStorage);

// ── settings ───────────────────────────────────────────────────────────────────────────────────────────────────

const field = (id: string, label: string, value: string, size = "48") =>
  [h("label", { for: id }, label), h("input", { id, type: "text", size, value, spellcheck: "false" })] as const;
const [umbraLabel, umbraInput] = field("setting-umbradb", "UmbraDB URL", settings.umbradbUrl);
const [walletLabel, walletInput] = field("setting-wallet", "Wallet URL", settings.walletUrl);
const [networkLabel, networkInput] = field("setting-network", "Network", settings.networkId, "12");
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
  { id: "settings-save" },
);

// ── wallets and session ────────────────────────────────────────────────────────────────────────────────────────

const panels: ContractPanel[] = [counterPanel(log, settings, localStorage, location.origin)];
const walletList = h("ul", { id: "wallets", class: "wallets" });
const sessionStatus = h("output", { id: "session-status" }, "not connected");
const passwordInput = h("input", { id: "password", type: "password", autocomplete: "off", minlength: "16", size: "32" });
/** The private state password, held in this page's memory only, from the first connect until the page closes. */
let password: string | undefined;
let session: Session | undefined;
/** The wallet of the last connect, offered again when the wallet ends the connection. */
let lastWallet: WalletEntry | undefined;
const reconnectButton = actionButton("Connect again", async () => (lastWallet === undefined ? undefined : connect(lastWallet)), { id: "reconnect", hidden: true });

const setSession = (next: Session | undefined, text: string): void => {
  session = next;
  sessionStatus.value = text;
  reconnectButton.hidden = true;
  for (const panel of panels) panel.setSession(next);
};

watchDisconnection(
  connectorLog,
  () => session !== undefined,
  (failure) => {
    const text = disconnectedText(failure);
    setSession(undefined, text);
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
  if (password === undefined) {
    const typed = passwordInput.value;
    try {
      validatePassword(typed);
    } catch (error) {
      log.add("failed", "the private state password is not accepted", [error instanceof Error ? error.message : String(error)]);
      return;
    }
    password = typed;
    passwordInput.value = "";
    passwordInput.disabled = true;
    passwordInput.placeholder = "held for this page";
  }
  lastWallet = wallet;
  setSession(undefined, `connecting to ${wallet.name}…`);
  const connected = await log.step(`connect ${wallet.name} (${settings.networkId})`, () => wallet.api.connect(settings.networkId));
  if (connected === undefined) {
    setSession(undefined, "not connected");
    return;
  }
  const opened = await log.step("open providers and private state", () =>
    openSession({
      connected: recordingConnectedAPI(connected as ConnectedAPI, connectorLog),
      umbradbUrl: settings.umbradbUrl,
      networkId: settings.networkId,
      password: password as string,
      onEvent: (event) =>
        event.kind === "submitted"
          ? log.add("info", `transaction ${event.txId} submitted by the wallet in ${Math.round(event.ms)} ms`)
          : log.add("info", `transaction ${event.txHash} in block ${event.height} on UmbraDB (${event.status}), waited ${Math.round(event.ms)} ms`),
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
  const wallets = listWallets(window.midnight);
  walletList.replaceChildren(
    ...wallets.map((wallet) =>
      h(
        "li",
        { class: "wallet", "data-key": wallet.key },
        wallet.icon === "" ? null : h("img", { src: wallet.icon, alt: "", width: "32", height: "32" }),
        h("span", { class: "wallet-name" }, wallet.name),
        h("span", { class: "wallet-meta" }, `${wallet.rdns} · API ${wallet.apiVersion}`),
        actionButton("Connect", () => connect(wallet), { class: "wallet-connect" }),
      ),
    ),
  );
  if (wallets.length === 0) walletList.append(h("li", {}, "No DApp Connector 4.x wallet found in window.midnight."));
};

// ── layout ─────────────────────────────────────────────────────────────────────────────────────────────────────

app.replaceChildren(
  h("h1", {}, "Umbra dApp example"),
  h(
    "p",
    { class: "hint" },
    "Contracts read from the UmbraDB server below, never from the wallet's indexer. ",
    h("span", { id: "isolation" }, `Cross-origin isolated: ${String(globalThis.crossOriginIsolated === true)}.`),
  ),
  h("section", { class: "panel", id: "settings" }, h("h2", {}, "Settings"), h("div", { class: "grid" }, umbraLabel, umbraInput, walletLabel, walletInput, networkLabel, networkInput), saveButton),
  h(
    "section",
    { class: "panel", id: "connect" },
    h("h2", {}, "Wallet"),
    h("div", { class: "row" }, h("label", { for: "password" }, "Private state password "), passwordInput, h("span", { class: "hint" }, " at least 16 characters, typed once per page load")),
    walletList,
    actionButton("Find wallets again", async () => showWallets(), { id: "wallets-refresh" }),
    h("p", {}, "Session: ", sessionStatus, " ", reconnectButton),
  ),
  ...panels.map((panel) => panel.element),
  h("section", { class: "panel", id: "log-panel" }, h("h2", {}, "Log"), log.element),
);

try {
  installShim({ walletUrl: settings.walletUrl });
  log.add("info", `Umbra web client shim started with ${settings.walletUrl}`);
} catch (error) {
  log.add("failed", "the Umbra web client shim did not start", [error instanceof Error ? error.message : String(error)]);
}
showWallets();
app.dataset["ready"] = "true";

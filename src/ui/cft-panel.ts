// The CFT's panel: deploy (account A is the minter), register A and B, mint, transfer, sweep, clearMemos,
// publishMetadata, the two accounts' balances decrypted in the page, the metadata read back through the provider's
// events, and attach by address after a reload. The accounts' secrets live in the private state store only.

import { CftClient, type CftProviders, checkAmount, readMetadata } from "../contracts/cft/client.js";
import type { CftAccountName } from "../contracts/cft/token.js";
import { CFT_ZK_PATH } from "../contracts/cft/token.js";
import type { Session } from "../providers.js";
import { type KeyValueStore, recallContract, rememberContract, type Settings } from "../settings.js";
import { actionButton, h } from "./dom.js";
import type { ContractPanel } from "./panel.js";
import type { StepLog } from "./step-log.js";

const CONTRACT = "cft";
const ADDRESS = /^(0x)?[0-9a-fA-F]{64}$/;

const amountOf = (input: HTMLInputElement): bigint => {
  const text = input.value.trim();
  if (!/^[0-9]+$/.test(text)) throw new Error("an amount is a whole number of the token's smallest unit");
  return checkAmount(BigInt(text));
};

export const cftPanel = (log: StepLog, settings: Settings, store: KeyValueStore, origin: string): ContractPanel => {
  let session: Session | undefined;
  let client: CftClient | undefined;

  const text = (id: string, value: string, size = "16") => h("input", { id, type: "text", size, value, spellcheck: "false" });
  const name = text("cft-name", "Example Token", "24");
  const symbol = text("cft-symbol", "EXT", "8");
  const decimals = h("input", { id: "cft-decimals", type: "number", min: "0", max: "18", value: "2" });
  const address = h("input", { id: "cft-address", type: "text", size: "70", spellcheck: "false", placeholder: "contract address (64 hex digits)" });
  address.value = recallContract(store, settings, CONTRACT) ?? "";
  const attached = h("output", { id: "cft-attached" }, "none");
  const mintAmount = text("cft-mint-amount", "1000", "12");
  const transferAmount = text("cft-transfer-amount", "250", "12");
  const balances = h("pre", { id: "cft-balances", class: "log-details" }, "–");
  const metadata = h("pre", { id: "cft-metadata", class: "log-details" }, "–");

  const providers = async (): Promise<CftProviders> => {
    if (session === undefined) throw new Error("connect a wallet and open the private state first");
    return (await session.providersFor(new URL(CFT_ZK_PATH, origin).href)) as unknown as CftProviders;
  };

  const use = (next: CftClient): string => {
    client = next;
    address.value = next.address;
    attached.value = `${next.address} (accounts here: ${next.accounts().join(", ")})`;
    attached.dataset["ok"] = "true";
    rememberContract(store, settings, CONTRACT, next.address);
    return next.address;
  };

  const need = (): CftClient => {
    if (client === undefined) throw new Error("deploy or attach a token first");
    return client;
  };

  const showBalances = async (): Promise<void> => {
    const read = await log.step("read CFT balances (decrypted in the page)", async () => need().balances());
    if (read === undefined) return;
    balances.textContent = read
      .map(({ account, accountId, holdings }) =>
        holdings === null
          ? `${account}  ${accountId}  not registered`
          : `${account}  ${accountId}  spendable ${holdings.spendable ?? "unknown"}  pending ${holdings.pending ?? "unknown"}  memos ${holdings.credits.length}`,
      )
      .join("\n");
  };

  /** One circuit call as a logged step, then the balances. */
  const action = (label: string, run: (c: CftClient) => Promise<{ txHash: string; blockHeight: number }>) => async (): Promise<void> => {
    const done = await log.step(label, () => run(need()), (r) => `tx ${r.txHash} in block ${r.blockHeight}`);
    if (done !== undefined) await showBalances();
  };

  const deploy = async (): Promise<void> => {
    const deployed = await log.step(
      "deploy CFT (account A, the minter, made and stored in the private state store)",
      async () => use(await CftClient.deploy(await providers(), session!.umbra, { name: name.value, symbol: symbol.value, decimals: Number(decimals.value) })),
      (a) => `address ${a}`,
    );
    if (deployed !== undefined) await showBalances();
  };

  const attach = async (): Promise<void> => {
    const contractAddress = address.value.trim().replace(/^0x/, "").toLowerCase();
    if (!ADDRESS.test(contractAddress)) {
      log.add("failed", "attach CFT: the address must be 64 hex digits");
      return;
    }
    const found = await log.step("attach CFT (accounts from the private state store)", async () => use(await CftClient.attach(await providers(), session!.umbra, contractAddress)), (a) => `address ${a}`);
    if (found !== undefined) await showBalances();
  };

  const readEvents = async (): Promise<void> => {
    const read = await log.step("read MIP-0018 metadata through the provider's events", async () => readMetadata(session!.umbra, need().address));
    if (read !== undefined) metadata.textContent = JSON.stringify({ events: read.events.length, identities: read.identities }, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2);
  };

  const publish = async (): Promise<void> => {
    const published = await log.step(
      "call publishMetadata (A), then read its event back by transaction hash",
      () => need().publishMetadata({ name: name.value, symbol: symbol.value, decimals: Number(decimals.value) }),
      (r) => `tx ${r.txHash} in block ${r.blockHeight}; event read back by transactionHash`,
    );
    if (published !== undefined) {
      metadata.textContent = JSON.stringify(
        { transactionHash: published.txHash, identities: published.metadata.identities },
        (_, v) => (typeof v === "bigint" ? v.toString() : v),
        2,
      );
    }
  };

  const button = (label: string, run: () => Promise<void>, id: string) => actionButton(label, run, { id });
  const call = (label: string, id: string, run: (c: CftClient) => Promise<{ txHash: string; blockHeight: number }>) => button(label, action(`call ${label}`, run), id);
  const accounts: CftAccountName[] = ["A", "B"];

  const element = h(
    "section",
    { class: "panel", id: "cft-panel" },
    h("h2", {}, "Confidential fungible token"),
    h(
      "p",
      { class: "hint" },
      "OpenZeppelin's CFT: two accounts made by this page, A (the minter) and B, their secrets in the private state store. ",
      "Prover keys from 12.3 MB to 180.4 MB are fetched from this page's /zk/cft/ when the wallet asks for them.",
    ),
    h("div", { class: "row" }, "Name ", name, " symbol ", symbol, " decimals ", decimals, " ", button("Deploy", deploy, "cft-deploy")),
    h("div", { class: "row" }, h("label", { for: "cft-address" }, "Address "), address, " ", button("Attach", attach, "cft-attach")),
    h("div", { class: "row" }, "Attached: ", attached),
    h("div", { class: "row" }, ...accounts.map((a) => call(`register ${a}`, `cft-register-${a.toLowerCase()}`, (c) => c.register(a)))),
    h(
      "div",
      { class: "row" },
      "amount ",
      mintAmount,
      " ",
      ...accounts.map((a) => call(`mint to ${a}`, `cft-mint-${a.toLowerCase()}`, (c) => c.mint(a, amountOf(mintAmount)))),
    ),
    h(
      "div",
      { class: "row" },
      "amount ",
      transferAmount,
      " ",
      call("transfer A → B", "cft-transfer-ab", (c) => c.transfer("A", "B", amountOf(transferAmount))),
      call("transfer B → A", "cft-transfer-ba", (c) => c.transfer("B", "A", amountOf(transferAmount))),
    ),
    h(
      "div",
      { class: "row" },
      ...accounts.map((a) => call(`sweep ${a}`, `cft-sweep-${a.toLowerCase()}`, (c) => c.sweep(a))),
      ...accounts.map((a) => call(`clearMemos ${a}`, `cft-clear-${a.toLowerCase()}`, (c) => c.clearMemos(a))),
    ),
    h("div", { class: "row" }, button("publishMetadata", publish, "cft-publish"), " ", button("Read metadata", readEvents, "cft-read-metadata")),
    h("div", { class: "row" }, button("Read balances", showBalances, "cft-read-balances")),
    balances,
    metadata,
  );

  return {
    element,
    setSession(next) {
      session = next;
      client = undefined;
      attached.value = "none";
      attached.dataset["ok"] = "false";
      balances.textContent = "–";
      metadata.textContent = "–";
    },
  };
};

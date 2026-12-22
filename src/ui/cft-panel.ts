// The CFT's panel: deploy (account A is the minter) or attach by address first; then the two accounts' balances
// decrypted in the page, with register, sweep and clearMemos beside each, mint, transfer, publishMetadata, and the
// metadata read back through the provider's events. The accounts' secrets live in the private state store only.

import { type Balance, CftClient, type CftProviders, checkAmount, type MetadataRead, readMetadata } from "../contracts/cft/client.js";
import type { CftAccountName } from "../contracts/cft/token.js";
import { CFT_ZK_PATH } from "../contracts/cft/token.js";
import type { Session } from "../providers.js";
import { type KeyValueStore, recallContract, rememberContract, type Settings } from "../settings.js";
import { actionButton, choice, h, setAvailable } from "./dom.js";
import type { ContractPanel } from "./panel.js";
import type { StepLog } from "./step-log.js";

const CONTRACT = "cft";
const ADDRESS = /^(0x)?[0-9a-fA-F]{64}$/;
const ACCOUNTS: readonly CftAccountName[] = ["A", "B"];

const amountOf = (input: HTMLInputElement): bigint => {
  const text = input.value.trim();
  if (!/^[0-9]+$/.test(text)) throw new Error("an amount is a whole number of the token's smallest unit");
  return checkAmount(BigInt(text));
};

/** An amount of the smallest unit as the token's own figure: its decimals placed, the whole part grouped. */
export const tokenFigure = (value: bigint, decimals: number): string => {
  const digits = value.toString().padStart(decimals + 1, "0");
  const whole = BigInt(digits.slice(0, digits.length - decimals)).toLocaleString("en-US");
  return decimals === 0 ? whole : `${whole}.${digits.slice(-decimals)}`;
};

const json = (value: unknown): string => JSON.stringify(value, (_, v: unknown) => (typeof v === "bigint" ? v.toString() : v), 2);

export const cftPanel = (log: StepLog, settings: Settings, store: KeyValueStore, origin: string, onChange: () => void): ContractPanel => {
  let session: Session | undefined;
  let client: CftClient | undefined;
  /** The token as its contract's state names it, read once when it is deployed or attached. */
  let token: { readonly name: string; readonly symbol: string; readonly decimals: number } | undefined;
  let mintTo: CftAccountName = "A";
  let transferFrom: CftAccountName = "A";

  const text = (id: string, value: string) => h("input", { id, type: "text", value, spellcheck: "false" });
  const name = text("cft-name", "Example Token");
  const symbol = text("cft-symbol", "EXT");
  const decimals = h("input", { id: "cft-decimals", type: "number", min: "0", max: "18", value: "2" });
  const address = h("input", { id: "cft-address", type: "text", spellcheck: "false", placeholder: "contract address (64 hex digits)" });
  address.value = recallContract(store, settings, CONTRACT) ?? "";
  const attached = h("output", { id: "cft-attached", class: "mono" }, "none");
  const tokenName = h("strong", { id: "cft-token" });
  const tokenDecimals = h("span", { class: "hint" });
  const mintAmount = h("input", { id: "cft-mint-amount", type: "text", inputmode: "numeric", value: "1000", spellcheck: "false" });
  const transferAmount = h("input", { id: "cft-transfer-amount", type: "text", inputmode: "numeric", value: "250", spellcheck: "false" });
  const metadata = h("div", { id: "cft-metadata", class: "stack tight grow", "data-text": "–" }, h("span", { class: "hint" }, "Nothing read yet. Publishing sends one event with the token's name, symbol and decimals."));
  const choose = h("div", { class: "boxes" });
  const controls = h("div", { class: "stack", hidden: true });
  /** Buttons that need a session; the rows' buttons are added as the rows are drawn. */
  const needSession = new Set<HTMLButtonElement>();
  const button = (label: string, run: () => Promise<void>, id: string, classes = ""): HTMLButtonElement => {
    const made = actionButton(label, run, { id, class: classes });
    needSession.add(made);
    setAvailable(made, session !== undefined);
    return made;
  };

  const show = (): void => {
    choose.hidden = client !== undefined;
    controls.hidden = client === undefined;
    onChange();
  };

  const providers = async (): Promise<CftProviders> => {
    if (session === undefined) throw new Error("connect a wallet and open the private state first");
    return (await session.providersFor(new URL(CFT_ZK_PATH, origin).href)) as unknown as CftProviders;
  };

  const need = (): CftClient => {
    if (client === undefined) throw new Error("deploy or attach a token first");
    return client;
  };

  // ── balances: one row an account ──
  const rows = h("tbody");
  const balances = h(
    "table",
    { id: "cft-balances", class: "balances", "data-text": "–" },
    h("thead", {}, h("tr", {}, ...["Account", "Spendable", "Pending", "Memos", "Calls"].map((title) => h("th", { scope: "col" }, title)))),
    rows,
  );

  const figure = (value: bigint | null): HTMLElement =>
    value === null
      ? h("span", { class: "hint" }, "unknown")
      : h("div", { class: "stack none" }, h("span", { class: "number" }, token === undefined ? value.toString() : `${tokenFigure(value, token.decimals)} ${token.symbol}`), h("span", { class: "hint" }, `${value} units`));

  /** One circuit call as a logged step, then the balances. */
  const action = (label: string, run: (c: CftClient) => Promise<{ txHash: string; blockHeight: number }>) => async (): Promise<void> => {
    const done = await log.step(label, () => run(need()), (r) => `tx ${r.txHash} in block ${r.blockHeight}`);
    if (done !== undefined) await showBalances();
  };
  const call = (label: string, id: string, run: (c: CftClient) => Promise<{ txHash: string; blockHeight: number }>, classes = "small"): HTMLButtonElement => button(label, action(`call ${label}`, run), id, classes);

  /** The table's rows: what was read, or every call offered when nothing was read yet. */
  const drawBalances = (read: readonly Balance[] | undefined): void => {
    for (const old of rows.querySelectorAll("button")) needSession.delete(old);
    rows.replaceChildren(
      ...ACCOUNTS.map((account) => {
        const entry = read?.find((balance) => balance.account === account);
        const holdings = entry?.holdings ?? null;
        const lower = account.toLowerCase();
        const registered = holdings !== null;
        const known = read !== undefined;
        return h(
          "tr",
          {},
          h("th", { scope: "row" }, h("div", { class: "stack none" }, h("span", { class: "strong" }, account === "A" ? "A, the minter" : "B"), h("span", { class: "mono hint" }, entry?.accountId ?? "no secrets here yet"))),
          h("td", {}, registered ? figure(holdings.spendable) : h("span", { class: "hint" }, known ? "not registered" : "–")),
          h("td", {}, registered ? figure(holdings.pending) : "–"),
          h("td", {}, registered ? String(holdings.credits.length) : "–"),
          h(
            "td",
            {},
            h(
              "div",
              { class: "row" },
              (!known || !registered) && call(`register ${account}`, `cft-register-${lower}`, (c) => c.register(account), registered || !known ? "small" : "small primary"),
              (!known || registered) && call(`sweep ${account}`, `cft-sweep-${lower}`, (c) => c.sweep(account)),
              (!known || registered) && call(`clearMemos ${account}`, `cft-clear-${lower}`, (c) => c.clearMemos(account)),
            ),
          ),
        );
      }),
    );
    // The lines as text, for a script that drives the page.
    balances.dataset["text"] =
      read === undefined
        ? "–"
        : read
            .map(({ account, accountId, holdings }) =>
              holdings === null
                ? `${account}  ${accountId}  not registered`
                : `${account}  ${accountId}  spendable ${holdings.spendable ?? "unknown"}  pending ${holdings.pending ?? "unknown"}  memos ${holdings.credits.length}`,
            )
            .join("\n");
  };

  const showBalances = async (): Promise<void> => {
    const read = await log.step("read CFT balances (decrypted in the page)", async () => need().balances());
    if (read === undefined) return;
    drawBalances(read);
    // B's secrets are made by its register: the accounts held here may have grown.
    if (client !== undefined) attached.value = `${client.address} (accounts here: ${client.accounts().join(", ")})`;
  };

  const showMetadata = (read: MetadataRead, shown: unknown): void => {
    const identity = read.identities[0]?.fields;
    metadata.dataset["text"] = json(shown);
    metadata.replaceChildren(
      identity === undefined
        ? h("span", {}, "No MIP-0018 identity")
        : h("span", {}, `${identity.name ?? "no name"} (${identity.symbol ?? "no symbol"}), ${identity.decimals === undefined ? "no" : String(identity.decimals)} decimals`),
      h("span", { class: "hint" }, `${read.events.length} ${read.events.length === 1 ? "event" : "events"} read through the provider`),
    );
  };

  const use = async (next: CftClient): Promise<string> => {
    const state = (await next.read()).cft;
    client = next;
    token = { name: state.name, symbol: state.symbol, decimals: state.decimals };
    address.value = next.address;
    attached.value = `${next.address} (accounts here: ${next.accounts().join(", ")})`;
    attached.dataset["ok"] = "true";
    tokenName.textContent = `${token.name} (${token.symbol})`;
    tokenDecimals.textContent = `${token.decimals} decimals`;
    rememberContract(store, settings, CONTRACT, next.address);
    drawBalances(undefined);
    show();
    return next.address;
  };

  const leave = (): void => {
    client = undefined;
    token = undefined;
    attached.value = "none";
    attached.dataset["ok"] = "false";
    drawBalances(undefined);
    metadata.dataset["text"] = "–";
    metadata.replaceChildren(h("span", { class: "hint" }, "Nothing read yet. Publishing sends one event with the token's name, symbol and decimals."));
    show();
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
      log.refuse("attach CFT: the address must be 64 hex digits");
      return;
    }
    const found = await log.step("attach CFT (accounts from the private state store)", async () => use(await CftClient.attach(await providers(), session!.umbra, contractAddress)), (a) => `address ${a}`);
    if (found !== undefined) await showBalances();
  };

  const readEvents = async (): Promise<void> => {
    const read = await log.step("read MIP-0018 metadata through the provider's events", async () => readMetadata(session!.umbra, need().address));
    if (read !== undefined) showMetadata(read, { events: read.events.length, identities: read.identities });
  };

  const publish = async (): Promise<void> => {
    const published = await log.step(
      "call publishMetadata (A), then read its event back by transaction hash",
      () => {
        const facts = token ?? { name: name.value, symbol: symbol.value, decimals: Number(decimals.value) };
        return need().publishMetadata({ name: facts.name, symbol: facts.symbol, decimals: facts.decimals });
      },
      (r) => `tx ${r.txHash} in block ${r.blockHeight}; event read back by transactionHash`,
    );
    if (published !== undefined) showMetadata(published.metadata, { transactionHash: published.txHash, identities: published.metadata.identities });
  };

  const other = (account: CftAccountName): CftAccountName => (account === "A" ? "B" : "A");

  choose.append(
    h(
      "div",
      { class: "box" },
      h("strong", {}, "Deploy a new token"),
      h("div", { class: "fields narrow" }, h("label", { class: "field span" }, "Name", name), h("label", { class: "field" }, "Symbol", symbol), h("label", { class: "field" }, "Decimals", decimals)),
      h("div", {}, button("Deploy", deploy, "cft-deploy", "primary")),
    ),
    h(
      "div",
      { class: "box" },
      h("label", { for: "cft-address", class: "strong" }, "Attach to an address"),
      address,
      h("span", { class: "hint grow" }, "Brings back every account whose secrets this browser's store holds for the address."),
      h("div", {}, button("Attach", attach, "cft-attach")),
    ),
  );
  const another = actionButton("Use another", async () => leave(), { id: "cft-detach", class: "small" });
  controls.append(
    h("div", { class: "attached-bar" }, h("span", { class: "tag" }, "Attached"), tokenName, tokenDecimals, attached, another),
    h(
      "div",
      { class: "box flush" },
      h("div", { class: "box-head" }, h("strong", { class: "grow" }, "Balances"), h("span", { class: "hint" }, "decrypted in the page"), button("Read balances", showBalances, "cft-read-balances", "small")),
      h("div", { class: "scroll" }, balances),
    ),
    h(
      "div",
      { class: "boxes three" },
      h(
        "div",
        { class: "box" },
        h("strong", {}, "Mint"),
        h("span", { class: "hint" }, "Called by A. Arrives as pending."),
        choice(
          "Mint to",
          ACCOUNTS.map((account) => ({ value: account, text: `to ${account}`, id: `cft-mint-to-${account.toLowerCase()}` })),
          mintTo,
          (value) => (mintTo = value),
        ),
        h("label", { class: "field" }, "Amount, in the smallest unit", mintAmount),
        h(
          "div",
          {},
          button(
            "mint",
            async () => action(`call mint to ${mintTo}`, (c) => c.mint(mintTo, amountOf(mintAmount)))(),
            "cft-mint",
            "primary",
          ),
        ),
      ),
      h(
        "div",
        { class: "box" },
        h("strong", {}, "Transfer"),
        h("span", { class: "hint" }, "From the sender's spendable to the other's pending."),
        choice(
          "Direction",
          ACCOUNTS.map((account) => ({ value: account, text: `${account} → ${other(account)}`, id: `cft-transfer-dir-${account.toLowerCase()}${other(account).toLowerCase()}` })),
          transferFrom,
          (value) => (transferFrom = value),
        ),
        h("label", { class: "field" }, "Amount, in the smallest unit", transferAmount),
        h(
          "div",
          {},
          button(
            "transfer",
            async () => action(`call transfer ${transferFrom} → ${other(transferFrom)}`, (c) => c.transfer(transferFrom, other(transferFrom), amountOf(transferAmount)))(),
            "cft-transfer",
            "primary",
          ),
        ),
      ),
      h("div", { class: "box" }, h("strong", {}, "MIP-0018 metadata"), metadata, h("div", { class: "row" }, button("publishMetadata", publish, "cft-publish", "primary"), button("Read metadata", readEvents, "cft-read-metadata"))),
    ),
  );
  drawBalances(undefined);

  const element = h(
    "section",
    { class: "contract", id: "cft-panel", role: "tabpanel" },
    h(
      "p",
      { class: "hint" },
      "OpenZeppelin's CFT with two accounts made by this page: A, the minter, and B. Their secrets stay in the private state store. ",
      "Prover keys from 12.3 MB to 180.4 MB are fetched from this page's ",
      h("code", {}, "/zk/cft/"),
      " when the wallet asks for them.",
    ),
    choose,
    controls,
  );

  return {
    key: CONTRACT,
    title: "Confidential fungible token",
    element,
    get attached() {
      return client !== undefined;
    },
    setSession(next) {
      session = next;
      for (const made of needSession) setAvailable(made, next !== undefined);
      leave();
    },
  };
};

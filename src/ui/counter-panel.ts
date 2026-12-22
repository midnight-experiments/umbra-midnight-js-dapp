// The counter's panel: deploy or attach by address first; then the three circuits, and `round` read through the page's
// UmbraDB provider after each. The last deployed or attached address is remembered per network and UmbraDB server.

import { attachCounter, COUNTER_ZK_PATH, type CounterHandle, deployCounter, readRound } from "../contracts/counter.js";
import type { Session } from "../providers.js";
import { type KeyValueStore, recallContract, rememberContract, type Settings } from "../settings.js";
import { actionButton, h, setAvailable } from "./dom.js";
import type { ContractPanel } from "./panel.js";
import type { StepLog } from "./step-log.js";

const CONTRACT = "counter";
const ADDRESS = /^(0x)?[0-9a-fA-F]{64}$/;

export const counterPanel = (log: StepLog, settings: Settings, store: KeyValueStore, origin: string, onChange: () => void): ContractPanel => {
  let session: Session | undefined;
  let handle: CounterHandle | undefined;

  const address = h("input", { id: "counter-address", type: "text", spellcheck: "false", placeholder: "contract address (64 hex digits)" });
  address.value = recallContract(store, settings, CONTRACT) ?? "";
  const round = h("output", { id: "counter-round", class: "figure" }, "–");
  const attached = h("output", { id: "counter-attached", class: "mono" }, "none");
  const amount = h("input", { id: "counter-amount", type: "number", min: "0", max: "65535", value: "1" });
  const choose = h("div", { class: "boxes" });
  const controls = h("div", { class: "stack", hidden: true });

  const show = (): void => {
    choose.hidden = handle !== undefined;
    controls.hidden = handle === undefined;
    onChange();
  };

  const providers = async () => {
    if (session === undefined) throw new Error("connect a wallet and open the private state first");
    return session.providersFor(new URL(COUNTER_ZK_PATH, origin).href);
  };

  const use = (next: CounterHandle): string => {
    handle = next;
    const contractAddress = next.deployTxData.public.contractAddress;
    address.value = contractAddress;
    attached.value = contractAddress;
    attached.dataset["ok"] = "true";
    rememberContract(store, settings, CONTRACT, contractAddress);
    show();
    return contractAddress;
  };

  const leave = (): void => {
    handle = undefined;
    attached.value = "none";
    attached.dataset["ok"] = "false";
    round.value = "–";
    show();
  };

  const showRound = async (): Promise<void> => {
    const contractAddress = handle?.deployTxData.public.contractAddress ?? address.value.trim();
    if (session === undefined || !ADDRESS.test(contractAddress)) return;
    const value = await log.step("read round", () => readRound(session!.umbra, contractAddress), (r) => (r === undefined ? "no such contract" : String(r)));
    if (value !== undefined) round.value = String(value);
  };

  const call = (name: string, run: (h: CounterHandle) => Promise<unknown>) => async (): Promise<void> => {
    if (handle === undefined) {
      log.refuse(`${name}: deploy or attach a counter first`);
      return;
    }
    const target = handle;
    const done = await log.step(`call ${name}`, async () => {
      await run(target);
      return true;
    });
    if (done) await showRound();
  };

  const deploy = async (): Promise<void> => {
    const deployed = await log.step("deploy counter", async () => use(await deployCounter(await providers())), (a) => `address ${a}`);
    if (deployed !== undefined) await showRound();
  };

  const attach = async (): Promise<void> => {
    const contractAddress = address.value.trim().replace(/^0x/, "").toLowerCase();
    if (!ADDRESS.test(contractAddress)) {
      log.refuse("attach: the address must be 64 hex digits");
      return;
    }
    const found = await log.step("attach counter", async () => use(await attachCounter(await providers(), contractAddress)), (a) => `address ${a}`);
    if (found !== undefined) await showRound();
  };

  const decrement = call("decrement", (c) => {
    const value = Number(amount.value);
    if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error("the amount must be a whole number from 0 to 65535");
    return c.callTx.decrement(BigInt(value));
  });

  /** The buttons that need a session. */
  const needSession = [
    actionButton("Deploy", deploy, { id: "counter-deploy", class: "primary" }),
    actionButton("Attach", attach, { id: "counter-attach" }),
    actionButton("Read", showRound, { id: "counter-read", class: "small" }),
    actionButton("increment", call("increment", (c) => c.callTx.increment()), { id: "counter-increment", class: "primary wide" }),
    actionButton("decrement", decrement, { id: "counter-decrement", class: "wide" }),
    actionButton("reset", call("reset", (c) => c.callTx.reset()), { id: "counter-reset", class: "wide" }),
  ] as const;
  const [deployButton, attachButton, readButton, incrementButton, decrementButton, resetButton] = needSession;
  for (const button of needSession) setAvailable(button, false);
  const another = actionButton("Use another", async () => leave(), { id: "counter-detach", class: "small" });

  choose.append(
    h("div", { class: "box" }, h("strong", {}, "Deploy a new counter"), h("span", { class: "hint grow" }, "One transaction, no proof. The address is remembered for this network and server."), h("div", {}, deployButton)),
    h("div", { class: "box" }, h("label", { for: "counter-address", class: "strong" }, "Attach to an address"), address, h("div", {}, attachButton)),
  );
  controls.append(
    h("div", { class: "attached-bar" }, h("span", { class: "tag" }, "Attached"), attached, another),
    h(
      "div",
      { class: "boxes" },
      h(
        "div",
        { class: "box" },
        h("span", { class: "overline" }, "round"),
        round,
        h("div", { class: "row" }, readButton, h("span", { class: "hint" }, "Read through the UmbraDB provider after each call.")),
      ),
      h(
        "div",
        { class: "box calls" },
        h("div", { class: "row" }, incrementButton, h("span", { class: "hint" }, "adds 1; the circuit takes no amount")),
        h("div", { class: "row" }, decrementButton, h("label", { for: "counter-amount", class: "hint" }, "by"), amount),
        h("div", { class: "row" }, resetButton, h("span", { class: "hint" }, "sets round back to 0")),
      ),
    ),
  );

  const element = h(
    "section",
    { class: "contract", id: "counter-panel", role: "tabpanel" },
    h("p", { class: "hint" }, "midnight-js's test counter: ledger ", h("code", {}, "round"), "; circuits ", h("code", {}, "increment"), ", ", h("code", {}, "decrement(amount)"), ", ", h("code", {}, "reset"), "."),
    choose,
    controls,
  );

  return {
    key: CONTRACT,
    title: "Counter",
    element,
    get attached() {
      return handle !== undefined;
    },
    setSession(next) {
      session = next;
      for (const button of needSession) setAvailable(button, next !== undefined);
      leave();
    },
  };
};

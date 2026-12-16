// The counter's panel: deploy, attach by address, the three circuits, and `round` read through the page's UmbraDB
// provider after each. The last deployed or attached address is remembered per network and UmbraDB server.

import { attachCounter, COUNTER_ZK_PATH, type CounterHandle, deployCounter, readRound } from "../contracts/counter.js";
import type { Session } from "../providers.js";
import { type KeyValueStore, recallContract, rememberContract, type Settings } from "../settings.js";
import { actionButton, h } from "./dom.js";
import type { ContractPanel } from "./panel.js";
import type { StepLog } from "./step-log.js";

const CONTRACT = "counter";
const ADDRESS = /^(0x)?[0-9a-fA-F]{64}$/;

export const counterPanel = (log: StepLog, settings: Settings, store: KeyValueStore, origin: string): ContractPanel => {
  let session: Session | undefined;
  let handle: CounterHandle | undefined;

  const address = h("input", { id: "counter-address", type: "text", size: "70", spellcheck: "false", placeholder: "contract address (64 hex digits)" });
  address.value = recallContract(store, settings, CONTRACT) ?? "";
  const round = h("output", { id: "counter-round" }, "–");
  const attached = h("output", { id: "counter-attached" }, "none");
  const amount = h("input", { id: "counter-amount", type: "number", min: "0", max: "65535", value: "1" });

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
    return contractAddress;
  };

  const showRound = async (): Promise<void> => {
    const contractAddress = handle?.deployTxData.public.contractAddress ?? address.value.trim();
    if (session === undefined || !ADDRESS.test(contractAddress)) return;
    const value = await log.step("read round", () => readRound(session!.umbra, contractAddress), (r) => (r === undefined ? "no such contract" : String(r)));
    if (value !== undefined) round.value = String(value);
  };

  const call = (name: string, run: (h: CounterHandle) => Promise<unknown>) => async (): Promise<void> => {
    if (handle === undefined) {
      log.add("failed", `${name}: deploy or attach a counter first`);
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
      log.add("failed", "attach: the address must be 64 hex digits");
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

  const element = h(
    "section",
    { class: "panel", id: "counter-panel" },
    h("h2", {}, "Counter"),
    h("p", { class: "hint" }, "midnight-js's test counter: ledger round; circuits increment, decrement(amount), reset."),
    h("div", { class: "row" }, actionButton("Deploy", deploy, { id: "counter-deploy" })),
    h("div", { class: "row" }, h("label", { for: "counter-address" }, "Address "), address, " ", actionButton("Attach", attach, { id: "counter-attach" })),
    h("div", { class: "row" }, "Attached: ", attached),
    h(
      "div",
      { class: "row" },
      actionButton("increment", call("increment", (c) => c.callTx.increment()), { id: "counter-increment" }),
      h("span", { class: "hint" }, " adds 1; the circuit takes no amount"),
    ),
    h(
      "div",
      { class: "row" },
      actionButton("decrement", decrement, { id: "counter-decrement" }),
      h("label", { for: "counter-amount" }, " by "),
      amount,
      h("span", { class: "hint" }, " the amount is for decrement only"),
    ),
    h("div", { class: "row" }, actionButton("reset", call("reset", (c) => c.callTx.reset()), { id: "counter-reset" })),
    h("div", { class: "row" }, "round: ", round, " ", actionButton("Read", showRound, { id: "counter-read" })),
  );

  return {
    element,
    setSession(next) {
      session = next;
      handle = undefined;
      attached.value = "none";
      attached.dataset["ok"] = "false";
      round.value = "–";
    },
  };
};

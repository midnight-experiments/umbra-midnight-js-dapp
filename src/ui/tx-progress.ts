// Where a transaction is, shown above the contract's controls while its action runs: proved by the wallet, approved
// and submitted, then in a block the page's UmbraDB shows. It follows the connector calls the page makes and the
// session's events, so no panel drives it.

import type { ConnectorErrorLog } from "../connector-errors.js";
import type { SessionEvent } from "../providers.js";
import { h, onBusy } from "./dom.js";
import type { StepLog } from "./step-log.js";

const PROVE = 0;
const SUBMIT = 1;
const BLOCK = 2;
const DONE = 3;

export class TxProgress {
  /** What the wallet waits for, when the page knows. */
  readonly hint = h("span", { class: "tx-hint" });
  readonly #label = h("span", { class: "tx-label" });
  readonly #stages = ["Prove in the wallet", "Approve and submit", "In a block on UmbraDB"].map((text) => h("li", { "data-state": "todo" }, h("span", { class: "stage-mark" }), h("span", { class: "stage-name" }, text)));
  readonly element = h("div", { class: "tx-progress", "aria-live": "polite", hidden: true }, this.#label, this.hint, h("ol", { class: "stages" }, ...this.#stages));
  #stage = -1;
  #proof = true;

  constructor(
    connectorLog: ConnectorErrorLog,
    readonly log: StepLog,
  ) {
    connectorLog.onStart(({ method }) => {
      if (method === "check" || method === "prove") this.#show(PROVE, true);
      // A deploy holds no proof: its first connector call is the balancing.
      else if (method === "balanceUnsealedTransaction") this.#show(SUBMIT, this.#stage >= 0 && this.#proof);
    });
    onBusy((busy) => {
      if (busy) return;
      this.#stage = -1;
      this.element.hidden = true;
    });
  }

  /** A session event: the wallet submitted the transaction, or UmbraDB shows it in a block. */
  event(event: SessionEvent): void {
    if (this.#stage < 0) return;
    if (event.kind === "submitted") this.#show(BLOCK, this.#proof);
    else if (event.kind === "finalized") this.#show(DONE, this.#proof);
  }

  #show(stage: number, proof: boolean): void {
    if (stage < this.#stage) return;
    if (this.#stage < 0) this.#label.textContent = `${this.log.current ?? "transaction"}…`;
    this.#stage = stage;
    this.#proof = proof;
    this.#stages.forEach((item, index) => {
      const skipped = index === PROVE && !proof;
      item.dataset["state"] = skipped ? "skipped" : index < stage ? "done" : index === stage ? "active" : "todo";
      item.querySelector(".stage-mark")!.textContent = skipped ? "–" : index < stage ? "✓" : index === stage ? "" : String(index + 1);
      if (index === PROVE) item.querySelector(".stage-name")!.textContent = proof ? "Prove in the wallet" : "No proof for a deploy";
    });
    this.element.hidden = false;
  }
}

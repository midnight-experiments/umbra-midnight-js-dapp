// The page's log: one line per step, with its status and duration, and every failure in full.

import type { ConnectorErrorLog } from "../connector-errors.js";
import { describeError } from "../describe-error.js";
import { h } from "./dom.js";

export type StepStatus = "started" | "done" | "failed" | "info";

export class StepLog {
  readonly element: HTMLOListElement;
  /** The newest line again, for a bar that stays in view: the log itself is below the panels. */
  readonly latest: HTMLElement;
  readonly #started = performance.now();

  constructor(readonly connectorLog: ConnectorErrorLog) {
    this.element = h("ol", { class: "log", "aria-live": "polite" });
    this.latest = h("div", { class: "log-latest", "data-status": "info", hidden: true });
  }

  add(status: StepStatus, text: string, details: readonly string[] = []): void {
    const at = ((performance.now() - this.#started) / 1000).toFixed(1).padStart(7, " ");
    const item = h("li", { class: `log-${status}`, "data-status": status }, h("span", { class: "log-at" }, `${at} s`), " ", h("span", { class: "log-status" }, status), " ", text);
    if (details.length > 0) item.append(h("pre", { class: "log-details" }, details.join("\n")));
    this.element.prepend(item);
    const first = details[0]?.split("\n")[0];
    this.latest.replaceChildren(h("span", { class: "log-status" }, status), " ", status === "failed" && first !== undefined ? `${text}: ${first}` : text);
    this.latest.className = `log-latest log-${status}`;
    this.latest.dataset.status = status;
    this.latest.hidden = false;
  }

  /**
   * Runs one step, logged with its duration. A failure is logged with its causes and the connector errors raised
   * while it ran, and returned as `undefined`; the page keeps going.
   */
  async step<T>(name: string, run: () => Promise<T>, describe?: (value: T) => string): Promise<T | undefined> {
    const mark = this.connectorLog.mark();
    const started = performance.now();
    this.add("started", name);
    try {
      const value = await run();
      const ms = Math.round(performance.now() - started);
      this.add("done", `${name} (${ms} ms)${describe === undefined ? "" : `: ${describe(value)}`}`);
      return value;
    } catch (error) {
      const ms = Math.round(performance.now() - started);
      this.add("failed", `${name} (${ms} ms)`, describeError(error, this.connectorLog.since(mark)));
      console.warn(`${name} failed`, error);
      return undefined;
    }
  }
}

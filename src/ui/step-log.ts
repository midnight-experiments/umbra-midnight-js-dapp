// The page's log: one line per step, with its status and duration, and every failure in full. A step's line is
// written when it starts and rewritten in place when it ends.

import type { ConnectorErrorLog } from "../connector-errors.js";
import { describeError } from "../describe-error.js";
import { h } from "./dom.js";

export type StepStatus = "started" | "done" | "failed" | "info";

export class StepLog {
  readonly element: HTMLOListElement;
  readonly #started = performance.now();
  readonly #running: string[] = [];
  readonly #changeListeners = new Set<() => void>();
  readonly #refusalListeners = new Set<(title: string, lines: readonly string[]) => void>();
  #failures = 0;

  constructor(readonly connectorLog: ConnectorErrorLog) {
    this.element = h("ol", { class: "log", "aria-live": "polite" });
  }

  /** The name of the step running now, the innermost one. */
  get current(): string | undefined {
    return this.#running.at(-1);
  }

  /** How many failed lines the log has had. */
  get failures(): number {
    return this.#failures;
  }

  /** Called after every line written or rewritten. */
  onChange(listener: () => void): void {
    this.#changeListeners.add(listener);
  }

  /** Called with what the page shows beside the controls when a step fails or an action is refused. */
  onRefusal(listener: (title: string, lines: readonly string[]) => void): void {
    this.#refusalListeners.add(listener);
  }

  #write(item: HTMLLIElement, at: string, status: StepStatus, text: string, details: readonly string[]): void {
    item.className = `log-${status}`;
    item.dataset["status"] = status;
    item.replaceChildren(h("span", { class: "log-at" }, `${at} s`), " ", h("span", { class: "log-status" }, status), " ", h("span", { class: "log-text" }, text));
    if (details.length > 0) item.append(h("pre", { class: "log-details" }, details.join("\n")));
    if (status === "failed") this.#failures += 1;
    for (const listener of this.#changeListeners) listener();
  }

  #at(): string {
    return ((performance.now() - this.#started) / 1000).toFixed(1);
  }

  add(status: StepStatus, text: string, details: readonly string[] = []): HTMLLIElement {
    const item = h("li");
    this.element.prepend(item);
    this.#write(item, this.#at(), status, text, details);
    return item;
  }

  /** A failed line for an action the page did not start, shown beside the controls too. */
  refuse(text: string, lines: readonly string[] = []): void {
    this.add("failed", text, lines);
    for (const listener of this.#refusalListeners) listener(text, lines);
  }

  /**
   * Runs one step, logged with its duration. A failure is logged with its causes and the connector errors raised
   * while it ran, and returned as `undefined`; the page keeps going.
   */
  async step<T>(name: string, run: () => Promise<T>, describe?: (value: T) => string): Promise<T | undefined> {
    const mark = this.connectorLog.mark();
    const started = performance.now();
    const at = this.#at();
    const item = this.add("started", name);
    this.#running.push(name);
    const end = (): void => {
      const index = this.#running.lastIndexOf(name);
      if (index >= 0) this.#running.splice(index, 1);
    };
    try {
      const value = await run();
      const ms = Math.round(performance.now() - started);
      end();
      this.#write(item, at, "done", `${name} (${ms} ms)${describe === undefined ? "" : `: ${describe(value)}`}`, []);
      return value;
    } catch (error) {
      const ms = Math.round(performance.now() - started);
      const lines = describeError(error, this.connectorLog.since(mark));
      end();
      this.#write(item, at, "failed", `${name} (${ms} ms)`, lines);
      for (const listener of this.#refusalListeners) listener(`${name} failed`, lines);
      console.warn(`${name} failed`, error);
      return undefined;
    }
  }
}

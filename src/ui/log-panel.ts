// The log's place on the page: fixed on the right edge, collapsed to a narrow rail until it is opened. The rail shows
// that a step runs and how many steps failed since the log was last open.

import { choice, h, icon } from "./dom.js";
import type { StepLog } from "./step-log.js";

const CHEVRON_LEFT = "M15 5l-7 7 7 7";
const CHEVRON_RIGHT = "M9 5l7 7-7 7";

export const logPanel = (log: StepLog): HTMLElement => {
  let open = false;
  let seenFailures = 0;

  const running = h("span", { class: "spinner", hidden: true });
  const failed = h("span", { class: "rail-failed", hidden: true });
  const rail = h("button", { type: "button", id: "log-open", class: "rail", "aria-expanded": "false" }, icon(CHEVRON_LEFT), h("span", { class: "rail-name" }, "Log"), running, failed);

  const filter = choice(
    "Show",
    [
      { value: "all", text: "All", id: "log-show-all" },
      { value: "failed", text: "Failed", id: "log-show-failed" },
    ],
    "all",
    (value) => log.element.classList.toggle("only-failed", value === "failed"),
  );
  const collapse = h("button", { type: "button", id: "log-close", class: "small", "aria-expanded": "true" }, "Collapse", icon(CHEVRON_RIGHT, 14));
  const body = h("div", { class: "log-body", hidden: true }, h("div", { class: "log-head" }, h("h2", {}, "Log"), filter, collapse), log.element);

  const show = (): void => {
    const unseen = log.failures - seenFailures;
    running.hidden = log.current === undefined;
    failed.hidden = unseen <= 0;
    failed.textContent = String(unseen);
    rail.setAttribute("aria-label", unseen > 0 ? `Open the log, ${unseen} failed since it was closed` : "Open the log");
  };

  const setOpen = (next: boolean): void => {
    open = next;
    seenFailures = log.failures;
    rail.hidden = open;
    body.hidden = !open;
    // The page and the wallet's frame make room for the open log (style.css).
    document.documentElement.classList.toggle("log-open", open);
    show();
  };

  rail.addEventListener("click", () => setOpen(true));
  collapse.addEventListener("click", () => setOpen(false));
  log.onChange(() => {
    if (open) seenFailures = log.failures;
    show();
  });
  show();

  return h("aside", { id: "log-panel", class: "log-panel", "aria-label": "Log" }, rail, body);
};

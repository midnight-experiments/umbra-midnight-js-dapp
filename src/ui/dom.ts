// A small element builder: the page uses no UI framework.

type Attributes = Record<string, string | boolean | undefined>;
type Child = Node | string | null | undefined | false;

export const h = <K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Attributes = {}, ...children: Child[]): HTMLElementTagNameMap[K] => {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === undefined || value === false) continue;
    element.setAttribute(name, value === true ? "" : value);
  }
  for (const child of children) if (child !== null && child !== undefined && child !== false) element.append(child);
  return element;
};

const SVG = "http://www.w3.org/2000/svg";

/** An icon drawn with strokes from one path, in the text's colour; decoration only. */
export const icon = (path: string, size = 16): SVGSVGElement => {
  const svg = document.createElementNS(SVG, "svg");
  for (const [name, value] of Object.entries({ width: String(size), height: String(size), viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) {
    svg.setAttribute(name, value);
  }
  const shape = document.createElementNS(SVG, "path");
  shape.setAttribute("d", path);
  svg.append(shape);
  return svg;
};

// ── one action at a time ───────────────────────────────────────────────────────────────────────────────────────
// A wallet takes one transaction at a time, so the page runs one action at a time: while one runs, every action
// button is disabled.

const actions = new Set<HTMLButtonElement>();
const busyListeners = new Set<(busy: boolean) => void>();
let busy = false;

const refresh = (): void => {
  for (const button of actions) button.disabled = busy || button.dataset["unavailable"] === "true";
};

const setBusy = (next: boolean): void => {
  busy = next;
  refresh();
  for (const listener of busyListeners) listener(busy);
};

/** Called when an action starts and when it ends. */
export const onBusy = (listener: (busy: boolean) => void): void => {
  busyListeners.add(listener);
};

/** Whether an action button can be used at all, apart from another action running: a call needs a session, say. */
export const setAvailable = (button: HTMLButtonElement, available: boolean): void => {
  if (available) delete button.dataset["unavailable"];
  else button.dataset["unavailable"] = "true";
  refresh();
};

/** A button that runs `action`. No action starts while another runs. */
export const actionButton = (label: string, action: () => Promise<void>, attributes: Attributes = {}): HTMLButtonElement => {
  const button = h("button", { type: "button", ...attributes }, label);
  actions.add(button);
  button.addEventListener("click", () => {
    if (busy) return;
    setBusy(true);
    void action().finally(() => setBusy(false));
  });
  return button;
};

/** Two or more choices of which one is pressed; `onPick` is told the pressed one's value. */
export const choice = <V extends string>(label: string, options: readonly { readonly value: V; readonly text: string; readonly id: string }[], initial: V, onPick: (value: V) => void): HTMLElement => {
  const buttons = options.map((option) => h("button", { type: "button", id: option.id, class: "small", "aria-pressed": String(option.value === initial) }, option.text));
  buttons.forEach((button, index) =>
    button.addEventListener("click", () => {
      for (const other of buttons) other.setAttribute("aria-pressed", String(other === button));
      onPick(options[index]!.value);
    }),
  );
  return h("div", { class: "choice", role: "group", "aria-label": label }, ...buttons);
};

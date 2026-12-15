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

/** A button that runs `action` once at a time: it is disabled while the action runs. */
export const actionButton = (label: string, action: () => Promise<void>, attributes: Attributes = {}): HTMLButtonElement => {
  const button = h("button", { type: "button", ...attributes }, label);
  button.addEventListener("click", () => {
    if (button.dataset["busy"] === "true") return;
    button.dataset["busy"] = "true";
    button.disabled = true;
    void action().finally(() => {
      delete button.dataset["busy"];
      button.disabled = false;
    });
  });
  return button;
};

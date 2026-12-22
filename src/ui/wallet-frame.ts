// The Umbra web client's frame as this page places it. The connector shim hides the frame until the wallet asks to be
// shown (for its words field or an approval) and hides it again after. This page gives the shim its own frame, so that
// the popup stands beside the log instead of over it (style.css, `.wallet-frame`), and so that the page can keep the
// frame on screen between the wallet's requests: the wallet's own status is then readable at any time. A frame kept on
// screen has a bar above it with "Hide"; the bar stands outside the frame, since the wallet takes an approval only
// while nothing covers it.

import { WALLET_NAME } from "../connector-shim/protocol.js";
import type { WalletFrame } from "../connector-shim/shim.js";
import { h, icon } from "./dom.js";

export class PageWalletFrame {
  #element: HTMLIFrameElement | undefined;
  #bar: HTMLElement | undefined;
  #asked = false;
  #keptOpen = false;
  readonly #listeners = new Set<() => void>();

  /** What `installShim` takes as `createFrame`. `allow` is set before the frame navigates, when its policy is taken. */
  readonly create = (url: string): WalletFrame => {
    const element = document.createElement("iframe");
    // The clipboard is for the wallet's own Copy buttons, beside its addresses.
    element.setAttribute("allow", "cross-origin-isolated; clipboard-write");
    element.title = WALLET_NAME;
    element.className = "wallet-frame";
    element.hidden = true;
    element.src = url;
    const hide = h("button", { type: "button", id: "wallet-hide", class: "small" }, "Hide", icon("M6 6l12 12M18 6L6 18", 14));
    hide.addEventListener("click", () => this.setKeptOpen(false));
    const bar = h("div", { class: "wallet-bar", hidden: true }, h("span", {}, `${WALLET_NAME}, kept open`), hide);
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && this.#keptOpen) this.setKeptOpen(false);
    });
    document.body.append(bar, element);
    this.#element = element;
    this.#bar = bar;
    const page = this;
    return {
      get contentWindow() {
        return element.contentWindow;
      },
      get hidden() {
        return !page.#asked;
      },
      set hidden(value: boolean | string) {
        page.#asked = value === false;
        page.#apply();
      },
    };
  };

  /** Whether the wallet itself asks to be on screen now. */
  get asked(): boolean {
    return this.#asked;
  }

  get keptOpen(): boolean {
    return this.#keptOpen;
  }

  /** Keeps the frame on screen whether or not the wallet asks for it. */
  setKeptOpen(open: boolean): void {
    this.#keptOpen = open;
    this.#apply();
  }

  /** Called when the wallet asks to be shown or hidden, and when the page keeps it open or stops. */
  onChange(listener: () => void): void {
    this.#listeners.add(listener);
  }

  #apply(): void {
    if (this.#element !== undefined) {
      this.#element.hidden = !(this.#asked || this.#keptOpen);
      this.#element.classList.toggle("with-bar", this.#keptOpen);
    }
    if (this.#bar !== undefined) this.#bar.hidden = !this.#keptOpen;
    for (const listener of this.#listeners) listener();
  }
}

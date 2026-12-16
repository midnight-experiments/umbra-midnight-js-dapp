import type { Session } from "../providers.js";

/** One contract's part of the page. Each panel builds its own providers from the session, with its own keys. */
export type ContractPanel = {
  readonly element: HTMLElement;
  /** Called when a session opens, or with `undefined` when it ends. */
  setSession(session: Session | undefined): void;
};

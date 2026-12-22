import type { Session } from "../providers.js";

/** One contract's part of the page. Each panel builds its own providers from the session, with its own keys. */
export type ContractPanel = {
  /** The panel's key among the page's tabs. */
  readonly key: string;
  /** The tab's name. */
  readonly title: string;
  readonly element: HTMLElement;
  /** Whether a contract is deployed or attached in the panel now. */
  readonly attached: boolean;
  /** Called when a session opens, or with `undefined` when it ends. */
  setSession(session: Session | undefined): void;
};

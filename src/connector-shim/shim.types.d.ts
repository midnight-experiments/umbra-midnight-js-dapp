// The type surface of `./shim.ts`, which the page imports as `#connector-shim` (package.json `imports`). The copy is
// kept verbatim, and under TypeScript 7's DOM types its `iframe()` does not type-check (`HTMLIFrameElement.hidden` is
// `boolean | string` there, the shim's `WalletFrame.hidden` is `boolean`), so the type check reads this file instead
// while the bundler and the tests run the copy. `npm run shim:check` fails when the copy changes; then compare this
// file with the new `shim.ts`.

import type { InitialAPI } from "./protocol.js";

export interface MessageEventLike {
  readonly data: unknown;
  readonly origin: string;
  readonly source: unknown;
}

export interface ShimWindow {
  midnight?: Record<string, unknown> | undefined;
  addEventListener(type: "message", listener: (event: MessageEventLike) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEventLike) => void): void;
}

export interface WalletFrame {
  readonly contentWindow: { postMessage(message: unknown, targetOrigin: string, transfer?: Transferable[]): void } | null;
  hidden: boolean;
}

export interface ShimOptions {
  readonly walletUrl: string;
  readonly window?: ShimWindow;
  readonly createFrame?: (url: string) => WalletFrame;
}

export interface Shim {
  readonly api: InitialAPI;
  readonly frame: WalletFrame;
  close(): void;
}

export declare function installShim(options: ShimOptions): Shim;

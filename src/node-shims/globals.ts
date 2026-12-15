// Node's global `Buffer` for the page's bundle: the Compact runtime, `platform-js` and the Bech32m address codec call
// `Buffer.from` without importing it. Imported first by the entry, before any of them runs.

import { Buffer } from "buffer";

globalThis.Buffer ??= Buffer as unknown as typeof globalThis.Buffer;

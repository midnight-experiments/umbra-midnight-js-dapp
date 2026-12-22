# The code

Each part of the repository, the providers the page builds, how the page is served, the copied connector shim, and
the patch to midnight-js.

## The parts

- **`src/main.ts`, `src/ui/`**: the page (plain TypeScript and DOM): settings (with a "Test" of the UmbraDB URL), the wallet list, the counter panel, and a step log with timings in a
  column on the right that stays in view. On a narrow window the log goes below the panels and its newest line is
  repeated in a bar at the bottom. The wallet's frame is a popup in the top right corner, over the top of the log.
  A connected session and an attached contract carry a check mark.
- **`src/providers.ts`**: midnight-js's providers for a connector wallet and UmbraDB ("The providers", below).
- **`src/connector-errors.ts`**: a thin wrapper of the connector's `ConnectedAPI` that records each connector error's
  `code` and `reason` before rethrowing it; midnight-js's `ProviderFailedError` drops both.
- **`src/connector-shim/`**: verbatim copies of the Umbra web client's connector shim and protocol (see `SOURCE`),
  bundled with the page. The shim frames the web client's connector page and puts it in `window.midnight`.
- **`contracts/counter/`**: `counter.compact` and the compiler output: generated JavaScript, prover and verifier keys,
  ZKIR, `contract-info.json` and the integrity manifest.
- **`src/umbradb-provider/`**: a midnight-js `PublicDataProvider` that reads UmbraDB's chain routes
  (`/chain/…`) and contract routes (`/contracts/…`). It is self-contained, uses `fetch` and nothing
  else of its platform, and runs in a browser page and in Node 24.
- **`patches/`**: a change to the installed midnight-js packages, applied at install, that makes `tx` optional in
  finalized-transaction records. UmbraDB keeps no transaction bytes, so a record of a transaction the page did not
  submit itself (an attach after a reload, for one) has no `tx`.

## The providers

| Provider | Built from |
|---|---|
| `publicDataProvider` | `umbradbPublicDataProvider({ url: <UmbraDB URL> })` (`src/umbradb-provider/`) |
| `midnightProvider` | `keepSubmissions` around the connector's midnight provider (`dappConnectorWalletProviders`) |
| `walletProvider` | the connector's wallet provider (`dappConnectorWalletProviders`) |
| `proofProvider` | `connectorProofProvider` (`src/proving.ts`): the wallet's `check` and `prove`, given the page's key material one artifact per ask (see "Its keys" in [contracts.md](contracts.md#its-keys)) |
| `zkConfigProvider` | `FetchZkConfigProvider(<page origin>/zk/<contract>/)`, given a `fetch` it can call unbound |
| `privateStateProvider` | `levelPrivateStateProvider({ privateStoragePasswordProvider, accountId: shieldedCoinPublicKey })` |
| `config` | `{ networkId: <Network>, ttlSeconds: 3600 }` |

`connected` is the wrapped `ConnectedAPI`. One connection opens one session; each contract panel builds its own
proof and zk config providers from it (`session.providersFor(<key URL>)`).

## Serving

`vite.config.ts` serves the page with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy:
require-corp` in dev and preview, on `127.0.0.1:10600`; the shim frames the wallet with `allow="cross-origin-isolated"` (the page's own frame adds `clipboard-write`, for the wallet's Copy buttons).
The counter's `compiler/`, `keys/` and `zkir/` are served at `/zk/counter/` and copied into the build; the CFT's at
`/zk/cft/` from `CFT_MANAGED_DIR`, not copied (see "Its keys" in [contracts.md](contracts.md#its-keys)).

Three Node built-ins reach the bundle through midnight-js's dependencies: `Buffer` as a global (`compact-runtime`,
`platform-js`, the Bech32m address codec) from the `buffer` package (`src/node-shims/globals.ts`, imported first);
`events` for `abstract-level` from the `events` package; `assert` for the address codec's `@subsquid/scale-codec`,
aliased to `src/node-shims/assert.ts`. Ledger and Compact runtime WebAssembly go through `vite-plugin-wasm`.

### Bundle size

`vite build` (Vite 8.4.3), measured 2026-12-15:

| | Raw | gzip -9 |
|---|---|---|
| Loaded by the page up to a deploy (JS, CSS, ledger 9 and Compact runtime WebAssembly, counter verifier keys and manifest) | 13.29 MB | 5.50 MB |
| of which the ledger 9 WebAssembly | 10.83 MB | 4.80 MB |
| of which JavaScript (`index` 454 kB, `compose-options` 413 kB) | 0.87 MB | 0.23 MB |
| The whole `dist/` (adds the ledger 8 path midnight-js loads only for ledger 8 contracts, and the counter's prover keys, 58 kB each, fetched per call) | 25.53 MB | 10.67 MB |

With the CFT panel (its generated contract code, 203 kB, and the MIP-0018 and decryption code), the page's `index`
chunk is 533 kB (from 454 kB); the CFT's keys are not in `dist/`.

## The connector shim copy

`src/connector-shim/protocol.ts` and `shim.ts` are byte-for-byte copies from the Umbra web client at the commit in
`src/connector-shim/SOURCE`, which also records each file's git blob id. `npm run shim:check` compares the copies
with those ids; given a web client checkout, it also checks the commit there and fails when the files changed at its
`HEAD` (or `--ref <commit>`), reading git objects only, never the checkout's working tree. The page imports the copy
directly and type-checks it.

When the wallet ends the connection (its page reloaded, or the user logged out in it), the shim fails every waiting
and later call of that connection `Disconnected`. The page ends its session at the first such failure, says so in the
session line and the log, and offers "Connect again" for the same wallet.

## The `tx`-optional patch

`scripts/apply-patches.mjs` applies each `patches/<scope>+<name>+<version>.patch` (a unified diff relative to the
package root) to every installed copy of that package. It changes:

| Package | File | Change |
|---|---|---|
| `@midnight-ntwrk/midnight-js-contracts` 5.0.1 | `dist/index.js` | `requireRecordHandle` returns a record without `tx` unchecked; a present handle is checked as before |
| `@midnight-ntwrk/midnight-js-contracts` 5.0.1 | `dist/index.d.ts` | Doc comments of `TxFailedError` and the found contract's `public` |
| `@midnight-ntwrk/midnight-js-types` 5.0.1 | `dist/index.d.ts` | `tx?` in `Ledger9FinalizedTxData` and `Ledger8FinalizedTxData`; doc of `FinalizedTxRead` |

Both packages ship ES modules only (no CommonJS build). The script stops the install with a non-zero exit when an
installed copy has another version or a hunk does not match exactly once; a second install finds the hunks applied
and changes nothing. When midnight-js is upgraded, rewrite the patch for the new version, or drop it once a release
carries the change.

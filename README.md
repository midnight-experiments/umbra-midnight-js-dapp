# Umbra dApp example

An example dApp page that deploys and calls Midnight contracts with midnight-js 5.0.1 through any DApp Connector 4.x
wallet, reading the chain from an UmbraDB server instead of the Midnight indexer. It runs the counter of midnight-js's
test kit; the page is laid out in contract panels, so another contract adds a panel.

- **`src/main.ts`, `src/ui/`**: the page (plain TypeScript and DOM): settings, the wallet list, the private state
  password, the counter panel, a step log with timings.
- **`src/providers.ts`**: midnight-js's providers for a connector wallet and UmbraDB (below).
- **`src/connector-errors.ts`**: a thin wrapper of the connector's `ConnectedAPI` that records each connector error's
  `code` and `reason` before rethrowing it; midnight-js's `ProviderFailedError` drops both.
- **`src/connector-shim/`**: verbatim copies of the Umbra web client's connector shim and protocol (see `SOURCE`),
  bundled with the page. The shim frames the web client's connector page and puts it in `window.midnight`.
- **`contracts/counter/`**: `counter.compact` and the compiler output: generated JavaScript, prover and verifier keys,
  ZKIR, `contract-info.json` and the integrity manifest.
- **`src/umbradb-provider/`**: a midnight-js `PublicDataProvider` that reads UmbraDB's chain routes
  (`/mod-chain/v1/…`) and contract routes (`/mod-contracts/v1/…`). It is self-contained, uses `fetch` and nothing
  else of its platform, and runs in a browser page and in Node 24.
- **`patches/`**: a change to the installed midnight-js packages, applied at install, that makes `tx` optional in
  finalized-transaction records. UmbraDB keeps no transaction bytes, so a record of a transaction the page did not
  submit itself (an attach after a reload, for one) has no `tx`.

## Install, check, build, run

```sh
npm ci                 # also applies patches/ (scripts/apply-patches.mjs, run as postinstall)
npm run typecheck
npm test
npm run dev            # http://127.0.0.1:10600, with the isolation headers
npm run build && npm run preview    # the built page on the same address
npm run check:browser  # headless Chrome against the built page (below)
npm run shim:check -- <web client checkout>   # the shim copies against the web client
```

Node 24 or later. Every dependency is pinned to an exact version from the npm registry.

## Using the page

1. **Settings** (kept in local storage; "Save and reload" applies them):

   | Setting | Default | What for |
   |---|---|---|
   | UmbraDB URL | `http://127.0.0.1:10620` | every chain read of the page; the wallet's `indexerUri` is never read |
   | Wallet URL | `http://127.0.0.1:10610/connector.html` | the Umbra web client's connector page, framed by the shim |
   | Network | `preprod` | `connect(networkId)` and the network transactions are built for |

2. **Wallet**: type the private state password (at least 16 characters, midnight-js's rules: three character
   classes, no runs or sequences), then "Connect" on one of the listed wallets. The page lists every entry of
   `window.midnight` whose `apiVersion` starts with "4." (name, icon, reverse DNS), the Umbra web client's shim among
   them. The password is held in the page's memory until the page closes and encrypts the private state store
   (IndexedDB, through `level`), whose account is the wallet's `shieldedCoinPublicKey`. After connecting, the page
   writes one record to the store, reads it back and removes it.
3. **Counter**: "Deploy", or "Attach" to an address (the last one deployed or attached is remembered per network and
   UmbraDB URL); then `increment`, `decrement` by an amount, `reset`; `round` is read through the UmbraDB provider
   after each. Attaching keeps a private state the store already holds for the contract.
4. **Log**: each step with its status and duration, each wallet call with its duration, "submitted by the wallet"
   and "in block N on UmbraDB" per transaction. A failure shows its message, every cause, and the connector errors
   the wallet raised meanwhile as `wallet <method>: <code>: <reason>`.

## The providers

| Provider | Built from |
|---|---|
| `publicDataProvider` | `umbradbPublicDataProvider({ url: <UmbraDB URL> })` (`src/umbradb-provider/`) |
| `midnightProvider` | `keepSubmissions` around the connector's midnight provider (`dappConnectorWalletProviders`) |
| `walletProvider` | the connector's wallet provider (`dappConnectorWalletProviders`) |
| `proofProvider` | `connectorProofProvider` (`src/proving.ts`): the wallet's `check` and `prove`, given the page's key material one artifact per ask (see "Its keys" under the CFT panel) |
| `zkConfigProvider` | `FetchZkConfigProvider(<page origin>/zk/<contract>/)`, given a `fetch` it can call unbound |
| `privateStateProvider` | `levelPrivateStateProvider({ privateStoragePasswordProvider, accountId: shieldedCoinPublicKey })` |
| `config` | `{ networkId: <Network>, ttlSeconds: 3600 }` |

`connected` is the wrapped `ConnectedAPI`. One connection opens one session; each contract panel builds its own
proof and zk config providers from it (`session.providersFor(<key URL>)`).

## What the wallet must answer

Measured with the stand-in wallet in `test/stand-in-wallet.ts` (and in Chrome by `npm run check:browser`), in order:

| When | Connector call | Shape midnight-js needs |
|---|---|---|
| Connect | `connect(networkId)` | the page's network id, e.g. `"preprod"` |
| Session | `getShieldedAddresses()` | `shieldedCoinPublicKey` and `shieldedEncryptionPublicKey` as Bech32m of that network |
| Session | `getProvingProvider(keyMaterialProvider)` | once per contract panel; `check` and `prove` functions back |
| Deploy | `balanceUnsealedTransaction(tx)` | `tx`: a proven, unbound ledger 9 transaction as hex without `0x`; no options. Answer `{ tx }`: balanced, bound, even-length hex without `0x` |
| Deploy | `submitTransaction(tx)` | the balanced hex; resolves when submitted (the page then waits for UmbraDB) |
| Call | `check(preimage, keyLocation)` | `keyLocation` is `contract:<address>/<circuit>?vk=<verifier key hash>`; one entry per transcript operation back |
| Call | `prove(preimage, keyLocation, overwriteBindingInput)` | `overwriteBindingInput` is a `bigint`; a tagged `proof` back |
| Call | `balanceUnsealedTransaction(tx)`, `submitTransaction(tx)` | as for a deploy |

The submission id midnight-js follows is the first identifier of the transaction the wallet balanced. With the wallet's
fee intent merged in, that may be the fee intent's identifier (the ledger's order of identifiers is not the segments'):
`keepSubmissions` keeps whatever id the submission returned, with the hash of the transaction actually submitted, and
the provider follows that hash, so either shape resolves.

A deploy holds no proof, so it calls neither `check` nor `prove`. For a call, the wallet's prover asks the page's key
material provider for `getZKIR`, `getProverKey` and `getVerifierKey` of that same key location. The page never calls
`getConfiguration`.

## What the UmbraDB server must answer

The routes of `src/umbradb-provider/` (requests per method below), with `mod-chain` and `mod-contracts`. The page is
cross-origin isolated (`Cross-Origin-Embedder-Policy: require-corp`), and reads UmbraDB with CORS `fetch` calls from
`http://127.0.0.1:10600` (plain `GET`s, no custom headers, so no preflight): every answer, errors included, must carry
`Access-Control-Allow-Origin` with the page's origin or `*`. A CORS answer needs no `Cross-Origin-Resource-Policy`.

## Serving

`vite.config.ts` serves the page with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy:
require-corp` in dev and preview, on `127.0.0.1:10600`; the shim frames the wallet with `allow="cross-origin-isolated"`.
The counter's `compiler/`, `keys/` and `zkir/` are served at `/zk/counter/` and copied into the build; the CFT's at
`/zk/cft/` from `CFT_MANAGED_DIR`, not copied (see "Its keys").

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

## The counter contract

`contracts/counter/counter.compact` is midnight-js's `testkit-js/testkit-js-e2e/src/contract/counter.compact` at
`v5.0.0`; the witness `privateIncrement` counts calls in the private state (`src/contracts/counter.ts`). It is
compiled with Compact 0.36.1, whose output checks runtime 0.21.0, the `@midnight-ntwrk/compact-runtime` midnight-js
5.0.1 uses: `npm run compile:counter` (needs the `compact` tool). The compiled keys equal the Git LFS objects of
midnight-js's own compiled counter (the `increment` prover key's SHA-256 matches its pointer).

## The CFT panel

OpenZeppelin's confidential fungible token (CFT, `@openzeppelin/compact-contracts` 0.4.0-alpha.5) as the CFT client
wraps it (`contracts/cft/`, provenance in `contracts/cft/SOURCE`). The page makes two accounts, A and B: each is two
random 32-byte secrets kept as that account's private state in the private state store (IndexedDB, encrypted with the
session's password), never shown or logged. A deploys the token and is its only minter.

| Action | Circuit | Who |
|---|---|---|
| Deploy (name, symbol, decimals) | constructor; no proof | A, made at deploy |
| register A / register B | `register` | B's secrets are made at its first register |
| mint to A or B | `mint` | A |
| sweep A / B | `sweep`: pending into spendable | the account |
| transfer A → B, B → A | `transfer`: from spendable to the other's pending | the sender |
| clearMemos A / B | `clearMemos`: only once both amounts are known | the account |
| publishMetadata | `publishMetadata`: one MIP-0018 `Misc` event; read back by its transaction hash | A |
| Read balances | none: the state's ElGamal ciphertexts decrypted in the page with each account's key | |
| Read metadata | none: the provider's events, `Misc`, classified as MIP-0018 | |
| Attach | none: every account whose secrets this browser's store holds for the address | |

Each action is a step in the log with its status and duration. Each proof has its own line: the time from the page's
`prove` call to the wallet's answer, per circuit. The wallet's memory is in another origin's frame, which the page
cannot measure; the line says so, and the wallet reports it. Each artifact fetched for the wallet has a line with its
size, URL and time.

`src/contracts/cft/client.ts` checks what the contract would refuse before a call (not registered, not the minter,
not enough spendable, nothing pending, unknown amounts before `clearMemos`) and records each account's amounts in its
private state as hints, so a later decryption needs no discrete-log search; without a hint or a memo sum the search
runs up to 2^32.

### Its keys

| Circuit | Prover key | Verifier key | ZKIR (`.bzkir`) | Rows (inferred from the key) |
|---|---|---|---|---|
| `register` | 12,327,551 bytes | 2,313 | 2,015 | 2^13 |
| `sweep` | 12,328,545 | 2,313 | 3,009 | 2^13 |
| `clearMemos` | 12,327,011 | 2,313 | 1,475 | 2^13 |
| `mint` | 49,292,838 | 2,313 | 4,998 | 2^15 |
| `transfer` | 98,578,616 | 2,313 | 7,704 | 2^16 |
| `publishMetadata` | 180,374,561 | 2,121 | 15,121 | 2^17 |

The repository holds the generated contract code, the manifests, the ZKIR and the verifier keys (448 kB). The prover
keys stay where the contract was compiled: dev and preview serve the whole directory at `/zk/cft/` from
`CFT_MANAGED_DIR` (default `~/todo/Umbra/experiments/00078-passport-dapp/cft-client/contract/managed`), streamed with
`Content-Length`, `application/octet-stream` (`application/json` for the manifests), and the page's
`Cross-Origin-Opener-Policy`, `Cross-Origin-Embedder-Policy` and `Cross-Origin-Resource-Policy: same-origin`; a
missing file is a plain 404, never the HTML fallback. At start the server checks that the directory is the
repository's build (its manifest's hash of `contract/index.js` equals the committed file's) and that it was compiled
for the installed `@midnight-ntwrk/compact-runtime` (0.21.0); otherwise every `/zk/cft/` request is a 404 naming why.
`vite build` does not copy the CFT's keys: a deployment places `<compiled>/compiler/`, `keys/` and `zkir/` at
`/zk/cft/` of the page's origin, served with the same headers (the page's origin needs no CORS for them).

A key crosses to the wallet once per key location and connection. The page fetches only the artifact the wallet asks
for and keeps no artifact's bytes: the array handed to the shim is a view of the fetch's one `ArrayBuffer`. midnight-js's
own `dappConnectorProofProvider` fetches all three artifacts on every ask and again for the ledger's `lookupKey`, five
prover-key downloads per proof; the page uses its own (`src/proving.ts`), and answers `lookupKey`, from which the
ledger reads only the verifier key, without the prover key. The shim copies the bytes once before transferring them, so
the page holds two copies of a key for the moment of the transfer. A fetch that fails fails the proof with a message
naming the URL.

### Not supported yet

- None of the CFT's six circuits sends, receives or mints a shielded or unshielded coin (its balances are ciphertexts in
  the contract's state), so none spends a coin the contract owns, which midnight-js could not do on the provider's empty
  zswap state. The escrow and allowance circuits of OpenZeppelin's module are not exported by the wrapper.
- A 2^16 and 2^17 proof in the wallet's page prover is not measured here; the wallet decides between its page prover
  and a proof server, and the page never knows which.
- The accounts exist only in the browser profile that made them: attaching elsewhere is refused, and A's minter secret
  cannot be moved.

## The connector shim copy

`src/connector-shim/protocol.ts` and `shim.ts` are byte-for-byte copies from the Umbra web client at the commit in
`src/connector-shim/SOURCE`, which also records each file's git blob id. `npm run shim:check` compares the copies
with those ids; given a web client checkout, it also checks the commit there and fails when the files changed at its
`HEAD` (or `--ref <commit>`), reading git objects only, never the checkout's working tree. The page imports the copy
directly and type-checks it.

When the wallet ends the connection (its page reloaded, or the user logged out in it), the shim fails every waiting
and later call of that connection `Disconnected`. The page ends its session at the first such failure, says so in the
session line and the log, and offers "Connect again" for the same wallet.

## Headless Chrome check

`npm run check:browser` (after `npm run build`; `-- --dev` for the dev server; `CHROME=` for another browser) starts
`vite preview` on 10600, opens the page in headless Chrome with a stand-in wallet injected into `window.midnight`, and
answers the UmbraDB URL with the tests' route mock and the wallet URL itself, so nothing leaves the machine. It checks:
no console error at load; `crossOriginIsolated`; the wallet list (the stand-in with its icon, the Umbra web client shim,
not a 3.x wallet); connect and the private state store on IndexedDB; the counter's deploy fetching its verifier keys
from the page's origin and reaching `balanceUnsealedTransaction` as hex, whose refusal the page shows with its code and
reason. Then the stand-in carries transactions: it balances as the wallet does (its own intent at the lowest free
segment, bound, in Node) and submits to a chain played with the route mock. The CFT panel deploys, registers A and B,
mints, sweeps, transfers and publishes its metadata, each proof's ZKIR and keys fetched from `/zk/cft/` (the real prover
keys, up to 180.4 MB) and handed to the stand-in, which answers an empty proof. Node runs the TypeScript test modules
with `--experimental-transform-types` and `scripts/ts-resolve.mjs`.

## Provider smoke check

`npm run provider:smoke -- <UmbraDB URL> <contract address>` runs the provider against a real server with GET requests
only: the head and protocol version, a block by height and by hash, the contract's state (latest and at the deploy's
height, deserialized with the ledger), its deploy record, two pages of events walked by the route's cursor, the events
of one transaction by hash, and refusals (an unknown contract, a block and a state above the head, an empty range). It
prints a JSON report with every request sent. It is not a unit test; the tests use no network.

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

## The provider

```ts
import { getAllContractEvents, umbradbPublicDataProvider } from "./umbradb-provider";

const umbra = umbradbPublicDataProvider({ url: "https://umbradb.example.org" }); // pollIntervalMs, pageSize, fetch
const providers = {
  publicDataProvider: umbra,
  midnightProvider: umbra.keepSubmissions(midnightProvider), // keeps each submitted transaction in memory
  // walletProvider, proofProvider, zkConfigProvider, privateStateProvider as usual
};
```

`keepSubmissions` must wrap the `MidnightProvider`: UmbraDB finds transactions by hash only, so `watchForTxData`
knows only the ids of transactions submitted through the wrapper. A record of such a transaction carries the
submitted handle as `tx`; any other record has no `tx`, and placeholders where UmbraDB keeps nothing (`txId`,
`identifiers`, `unshielded`, `fees`). Every failure of something UmbraDB or the provider does not implement is an
`Error` whose message starts with `UmbraDB public data provider:` and says what to do instead.

The server it reads must run `mod-chain` and `mod-contracts`, with the contract core modules synced from genesis.

### Requests per method

Addresses and hashes are sent as lowercase `0x` hex; every hex value returned is given without `0x`.

| Method | Requests |
|---|---|
| `queryLatestProtocolVersion`, `queryBlock()` | `GET /mod-chain/v1/head`, reused for 1,000 ms unless an answer since showed a higher block |
| `queryBlock({ blockHeight })`, `({ blockHash })` | `GET /mod-chain/v1/block?height=` or `?hash=` |
| `queryContractState`, `queryZSwapAndContractState`, `queryUnshieldedBalances` | `GET /mod-contracts/v1/state?address=[&height=]`; a hash not seen in a recent head or block read first takes `GET /mod-chain/v1/block?hash=` |
| `queryDeployContractState` | `GET /mod-contracts/v1/deploy?address=`, then `GET /mod-contracts/v1/state?address=&height=<deploy height>` |
| `watchForContractState`, `watchForUnshieldedBalances` | `GET /mod-contracts/v1/state?address=`, polled |
| `watchForTxData` | `GET /mod-chain/v1/transaction?hash=<kept hash>`, polled |
| `watchForDeployTxData` | a kept deploy: as `watchForTxData`; otherwise `GET /mod-contracts/v1/deploy?address=`, polled, then `GET /mod-chain/v1/transaction?hash=<deploy txHash>` |
| `contractStateObservable`, `unshieldedBalancesObservable` (`latest`) | `GET /mod-contracts/v1/state?address=`, polled; per skipped change `…&height=<R − 1>`; the recording block's hash is the answer's `state.hash` |
| `queryContractEvents` | `GET /mod-contracts/v1/events?address=[&types=][&fromHeight=][&toHeight=]&limit=`, then `?address=&cursor=&limit=`; with `transactionHash`, first `GET /mod-chain/v1/transaction?hash=` |
| `contractEventsObservable` | the events route, polled, from the height of the previous pass |

### Refusals

Each refusal the provider passes on names the route and what was asked (`… for contract 0x… at height 12 answered
404 height-not-stored: <the server's text>`). Read as an answer, not a failure: the head's 503
`no-committed-height` (no head yet), the block route's `no-block` and `height-ahead` (no such block), the state route's
`contract-not-found` (no contract) and `height-ahead` (retried for 60 s). Every other code fails with the server's
words, among them the state route's `height-not-stored` (no stored block or ledger parameters at that height: not a
missing contract), `ledger-8-state` and `state-too-large`. An events page that reports `unresolvedSites` above 0 (a
server running the development-only fast log reader) fails the read, as an event whose `fields` are null does, since
events may be missing.

## Tests

`test/` runs against `test/mock-umbradb.ts`, an in-process `fetch` that answers like the routes; no network. Waits and
streams are driven with fake timers. `test/tx-optional-patch.test.ts` drives midnight-js's own `submitTx` to show the
patched check. `test/counter-page.test.ts` runs the page's providers and the counter through midnight-js against
`test/stand-in-wallet.ts` (a connector wallet that records its calls, asks for key material, answers proofs with
empty proof bytes and binds without a fee) and `test/test-chain.ts` (each submitted transaction in a new block of the
mock, deploys stored, calls' transcripts run on the contract state and their `Misc` logs stored as events).
The stand-in balances as the Umbra web client does: its own intent merged at the lowest segment the transaction leaves
free (segment 2 for a deploy, 1 for a call), so the submission id is the balanced transaction's first identifier,
which may be that intent's. `test/cft-page.test.ts` runs the CFT the same way, with the committed compiler output and
each prover key replaced by a few bytes certified by a rewritten manifest. `test/zk-assets.test.ts` serves a generated
64 MB sparse file through the key route.

## Licence

Apache License, Version 2.0 (`LICENSE`).

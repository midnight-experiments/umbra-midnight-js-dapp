# Umbra dApp example

An example dApp page that deploys and calls Midnight contracts with midnight-js 5.0.1 through any DApp Connector 4.x
wallet, reading the chain from an UmbraDB server instead of the Midnight indexer. It runs the counter of midnight-js's
test kit; the page is laid out in contract panels, so another contract adds a panel.

- **`src/main.ts`, `src/ui/`**: the page (plain TypeScript and DOM): settings (with a "Test" of the UmbraDB URL), the wallet list, the counter panel, and a step log with timings in a
  column on the right that stays in view. On a narrow window the log goes below the panels and its newest line is
  repeated in a bar at the bottom. The wallet's frame is a popup in the top right corner, over the top of the log.
  A connected session and an attached contract carry a check mark.
- **`src/providers.ts`**: midnight-js's providers for a connector wallet and UmbraDB (below).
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

2. **Wallet**: "Connect" on one of the listed wallets. The page lists every entry of
   `window.midnight` whose `apiVersion` starts with "4." (name, icon, reverse DNS), the Umbra web client's shim among
   them. The page asks for no password: midnight-js's private state store (IndexedDB, through `level`) needs one, and
   the page gives it one fixed, public password (`src/store-password.ts`), so the store is not protected: anyone with
   the browser profile can read it. The store's account is the wallet's `shieldedCoinPublicKey`. After connecting, the
   page writes one record to the store, reads it back and removes it.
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

The routes of `src/umbradb-provider/` (requests per method below), as UmbraDB names them from `07fe26334` on
(`/chain/…`, `/contracts/…`). A server from before that revision answers 404 to every one of them, and the provider
does not fall back to the older paths.

- **Build**: checked against `midnightntwrk/umbradb` `main` at `07fe26334`. A later build is not promised to work.
- **Database**: one synced by that build. The build refuses at start a database an earlier build made
  (`migration-checksum-changed`); such a database is synced again from an empty one.
- **Modules**: `mod-chain` and `mod-contracts`, with the core modules they read: `core-chain-events`,
  `core-block-parsed`, `core-ledger-state` (which needs `core-tx-results`), `core-ledger-parameters`,
  `core-contract-states` and `core-contract-logs`. The contract core modules run from genesis; all but
  `core-contract-logs` cannot start mid-chain.
- **CORS**: the core entry's `apiCorsOrigins` names the page's origin (`["http://127.0.0.1:10600"]`) or is `"*"`.
  The page is cross-origin isolated (`Cross-Origin-Embedder-Policy: require-corp`), and reads UmbraDB with CORS
  `fetch` calls from `http://127.0.0.1:10600` (plain `GET`s, no custom headers, so no preflight): every answer,
  errors included, must carry `Access-Control-Allow-Origin` with the page's origin or `*`. A CORS answer needs no
  `Cross-Origin-Resource-Policy`. The provider reads no response header.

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
page's fixed, public password, so not protected), never shown or logged. A deploys the token and is its only minter.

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

## Preprod run driver

`scripts/run-preprod.mjs` drives a real Chrome through the page with the Umbra web client as its wallet, as a user
would, once the page (10600) and the wallet (10610) are being served. It writes the page's settings and the wallet's
Config, opens the page, picks the wallet, puts the wallet's words into the words
field inside the wallet's frame, approves the connection, and runs a scenario:

- `counter`: deploy, `increment` twice (`round` 2), reload, connect again, attach by the remembered address,
  `increment` (`round` 3); `--counter-extra` adds `decrement(1)` and `reset`.
- `cft`: deploy, register A and B, mint to A, read both balances, `publishMetadata`, read the metadata through events;
  `--cft-sweep`, `--cft-transfer` (sweep A, transfer A → B, sweep B) and `--cft-clear-memos` add the rest.
- or a comma list of single actions (`--help` lists them).

Right after connecting, each scenario reads the wallet as the page's code can (`connect` again, which the wallet
approves again on the same connection, then `getConnectionStatus`, `getConfiguration`, `getShieldedAddresses`,
`getDustAddress`, `getDustBalance` and `getShieldedBalances`; the balances wait for the wallet's sync) and records the
answers and the frame's status line (`Syncing: …`, then `Synced: <kind> sync in <s> s, <MB> MB received in <n>
requests. <n> Dust chains.`). It then checks from the frame's own origin that what Config points at answers: Config's
node and the wallet server's `/midnight-node` accept a WebSocket (opened and closed at once, nothing sent), the proof
server gives its version, and the material source gives a Dust proving file and the first bytes of the 2^17
parameters. Each scenario also checks that the page's script cannot read the frame's document, local storage or
IndexedDB.

**It sends nothing by default.** Without `--send` it stops at the first approval of a transaction: it records the
approval's text and refuses it, and the page must show the refusal's code `Rejected` and its reason. `--send` approves
transactions; `--refuse-first` then refuses the first one, checks the page shows `Rejected`, and clicks again.

```sh
npm run run:preprod -- --scenario counter \
  --wallet-server https://preprod-umbradb.zkdojo.com --wallet-node ws://192.168.100.82:9944 \
  --wallet-prover http://127.0.0.1:10610/prover --wallet-material http://127.0.0.1:10610/srs --wallet-page-rows 17 \
  --words-file <env file> --words-var <NAME> --profile-dir <kept profile> --out <record directory>   # add --send to send
```

Options (each also `UMBRA_RUN_<NAME>` in the environment; `--help` prints them with their defaults): `--page-url`,
`--wallet-url`, `--umbradb-url`, `--network` (page settings and `connect`); `--wallet-server`, `--wallet-node`,
`--wallet-proving page|server`, `--wallet-prover` (the proof server; with `page`, the page prover's fallback for a
circuit above `--wallet-page-rows` or one the page fails), `--wallet-material`, `--wallet-threads`, `--wallet-page-rows`
(Config `pageRows`, 0–17: the largest dApp circuit, as log2 of its rows, the page prover takes), `--wallet-config
<JSON>` (wallet Config keys of `umbra-wallet-config`; only the keys given are changed); `--action-timeout-min` (45, per
action; the wallet gives a dApp proof 60 minutes) and `--sync-timeout-min` (120, for the reads after connecting, which
wait for the wallet's first sync); `--headed`; `--profile-dir` to keep the Chrome profile (the wallet's synced data,
the page's private state store) between runs; `--reset-page-store` to delete the page origin's IndexedDB in it first;
`--node-direct <URL>` to also try that node from the frame. On a network other than Preprod add `--wallet-config
'{"genesis":""}'`: the driver writes the wallet's `network`, and the wallet's default `genesis` is Preprod's, so the
wallet otherwise refuses the server.

- **The words** are read from the env file at run time and put into the frame's words field from the frame's own
  script context (key events follow the browser's focused frame and could reach the page's inputs). The page
  asks for no password any more; the driver still draws one (random per run, or with `--profile-dir` kept in
  `<profile>/umbra-run-page-password`, mode 600) for a page that has the field, and a profile whose store was written
  with it needs `--reset-page-store` once. Words and password are never printed or written: every text of the record is redacted of the password and of
  any run of three or more consecutive words of the phrase, no screenshot is taken while the words field is in the
  frame, and the record is scanned for both at the end (a find fails the run). `--self-check` proves the redaction,
  the words file reader and the scan on a throwaway phrase; every run does it first.
- **Config** is written in the wallet origin's local storage by a top-level visit to the wallet's URL (the connector
  page outside a frame only says what it is for), then read back from inside the frame: the page and the wallet are
  the same site, so the frame shares that storage.
- **Memory**: Chrome runs with origin-keyed processes, so the wallet's frame and its workers have a renderer process
  of their own, found by the CPU time a short busy loop in the frame adds; its resident set size is sampled every
  second during each step (peak per step in `steps.jsonl`, every sample in `memory.jsonl`).
  `measureUserAgentSpecificMemory()` (made eager) is read in the frame and the page before and after each transaction
  step and every 10 s during it, by scope (the prover's workers are `DedicatedWorkerGlobalScope`); `performance.memory`
  gives the JS heap only. `--shared-process` keeps the frame in the page's process; the peaks then include the page.
- **The record** (`--out`): `steps.jsonl` (per step: times, result, checks, the page's log lines, each approval's text
  and decision, transaction hashes, blocks, contract addresses, proof times as the page logs them, key material
  fetched, the frame's screen texts and console lines, the wallet's `[umbra-proof]` lines parsed (location, rows,
  path, fallback, ms, prover memory), the proof path they give, each approval's time from the page's click, memory), `page-console.log`, `wallet-console.log`, `shots/` (after each step and each approval),
  `run.json` (settings, Config, preflight, where the browser was left) and `summary.md`. A failure ends the run with
  exit code 1 and records the page's error with the connector `code` and `reason`; `--headed --keep-open` leaves Chrome
  as it is until Ctrl-C.

**Rehearsal.** `npm run build`, then `npm run run:preprod:rehearse -- stand-in|fake [options]` serves `dist/` on the
page URL's port and plays the rest here (`scripts/run-preprod/rehearsal.mjs`): UmbraDB and the chain with the tests'
route mock on 10692 (or `--rehearse-umbradb real` to read `--umbradb-url`), and the wallet either as the headless
stand-in in `window.midnight` (`stand-in`, no screens) or as `scripts/run-preprod/fake-connector.html` on 10691
(`fake`): the real connector page's words field, approvals that arm after 500 ms of visibility, Config from local
storage, workers that hold memory for the sync and each proof, balancing and submitting done by the rehearsal. A
rehearsal types a throwaway phrase and refuses `--words-file`.

## Provider smoke check

`npm run provider:smoke -- <UmbraDB URL> <contract address>` runs the provider against a real server with GET requests
only: the head and protocol version, a block by height and by hash, the contract's state (latest and at the deploy's
height, deserialized with the ledger), its deploy record, two pages of events walked by the route's cursor, the events
of one transaction by hash, and refusals (an unknown contract, a block and a state above the head, an empty range). It
prints a JSON report with every request sent. It is not a unit test; the tests use no network. The contract must have
been deployed under ledger 9 (the state route refuses a state recorded under ledger 8) and hold at least six events
the server decodes.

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

`keepSubmissions` must wrap the `MidnightProvider`: this provider finds transactions by hash only (it does not use
UmbraDB's lookup by identifier), so `watchForTxData` knows only the ids of transactions submitted through the wrapper.
A record of such a transaction carries the submitted handle as `tx`; any other record has no `tx`, and placeholders
where the provider reads nothing (`txId`, `identifiers`, `unshielded`, `fees`). A stream of past contract states
(`all`, `txId`, `blockHeight`, `blockHash`) is refused: the provider polls the state route and reads neither
UmbraDB's state history nor its contract topics. Every failure of something UmbraDB or the provider does not
implement is an `Error` whose message starts with `UmbraDB public data provider:` and says what to do instead.

The server it reads is described under "What the UmbraDB server must answer" above.

### Requests per method

Addresses and hashes are sent as lowercase `0x` hex; every hex value returned is given without `0x`.

| Method | Requests |
|---|---|
| `queryLatestProtocolVersion`, `queryBlock()` | `GET /chain/head`, reused for 1,000 ms unless an answer since showed a higher block |
| `queryBlock({ blockHeight })`, `({ blockHash })` | `GET /chain/block?height=` or `?hash=` |
| `queryContractState`, `queryZSwapAndContractState`, `queryUnshieldedBalances` | `GET /contracts/state?address=[&height=]`; a hash not seen in a recent head or block read first takes `GET /chain/block?hash=` |
| `queryDeployContractState` | `GET /contracts/deploy?address=`, then `GET /contracts/state?address=&height=<deploy height>` |
| `watchForContractState`, `watchForUnshieldedBalances` | `GET /contracts/state?address=`, polled |
| `watchForTxData` | `GET /chain/transaction?hash=<kept hash>`, polled |
| `watchForDeployTxData` | a kept deploy: as `watchForTxData`; otherwise `GET /contracts/deploy?address=`, polled, then `GET /chain/transaction?hash=<deploy txHash>` |
| `contractStateObservable`, `unshieldedBalancesObservable` (`latest`) | `GET /contracts/state?address=`, polled; per skipped change `…&height=<R − 1>`; the recording block's hash is the answer's `state.hash` |
| `queryContractEvents` | `GET /contracts/events?address=[&types=][&fromHeight=][&toHeight=]&limit=`, then `?address=&cursor=&limit=`; with `transactionHash`, first `GET /chain/transaction?hash=` |
| `contractEventsObservable` | the events route, polled, from the height of the previous pass |

An event's `raw` is the events route's `data` without `0x`: the logged value's bytes (the struct as Compact lays it
out, its trailing zero bytes dropped, so empty for an all-zero struct), and `""` where the route gives null. They are
not the bytes the Midnight indexer gives as `raw`. The route's `logicalSegment` and `physicalSegment` are not part of
midnight-js's event and are not read.

Every event of one answer carries the same `maxId`, the bound of the height the first events request was read at
(the events route's `height`). With `transactionHash` that is the first events request after the transaction lookup;
a hash with no stored transaction in the filter's heights gives `[]` and sends no events request.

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

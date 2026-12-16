# Umbra dApp example

An example dApp page that deploys and calls Midnight contracts with midnight-js 5.0.1, reading contract data from an
UmbraDB server instead of the Midnight indexer. The page itself comes later; this repository holds, for now, the two
pieces it runs on:

- **`src/umbradb-provider/`**: a midnight-js `PublicDataProvider` that reads UmbraDB's chain routes
  (`/mod-chain/v1/…`) and contract routes (`/mod-contracts/v1/…`). It is self-contained, uses `fetch` and nothing
  else of its platform, and runs in a browser page and in Node 24.
- **`patches/`**: a change to the installed midnight-js packages, applied at install, that makes `tx` optional in
  finalized-transaction records. UmbraDB keeps no transaction bytes, so a record of a transaction the page did not
  submit itself (an attach after a reload, for one) has no `tx`.

## Install, check, build

```sh
npm install        # also applies patches/ (scripts/apply-patches.mjs, run as postinstall)
npm run typecheck
npm test
npm run build
```

Node 24 or later. Every dependency is pinned to an exact version from the npm registry.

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
| `queryLatestProtocolVersion`, `queryBlock()` | `GET /mod-chain/v1/head`, reused for 1,000 ms |
| `queryBlock({ blockHeight })`, `({ blockHash })` | `GET /mod-chain/v1/block?height=` or `?hash=` |
| `queryContractState`, `queryZSwapAndContractState`, `queryUnshieldedBalances` | `GET /mod-contracts/v1/state?address=[&height=]`; a hash not seen in a recent head or block read first takes `GET /mod-chain/v1/block?hash=` |
| `queryDeployContractState` | `GET /mod-contracts/v1/deploy?address=`, then `GET /mod-contracts/v1/state?address=&height=<deploy height>` |
| `watchForContractState`, `watchForUnshieldedBalances` | `GET /mod-contracts/v1/state?address=`, polled |
| `watchForTxData` | `GET /mod-chain/v1/transaction?hash=<kept hash>`, polled |
| `watchForDeployTxData` | a kept deploy: as `watchForTxData`; otherwise `GET /mod-contracts/v1/deploy?address=`, polled, then `GET /mod-chain/v1/transaction?hash=<deploy txHash>` |
| `contractStateObservable`, `unshieldedBalancesObservable` (`latest`) | `GET /mod-contracts/v1/state?address=`, polled; per skipped change `…&height=<R − 1>`; `GET /mod-chain/v1/block?height=` when the hash of a recording block is not in the answer |
| `queryContractEvents` | `GET /mod-contracts/v1/events?address=[&types=][&fromHeight=][&toHeight=]&limit=`, then `?address=&cursor=&limit=`; with `transactionHash`, first `GET /mod-chain/v1/transaction?hash=` |
| `contractEventsObservable` | the events route, polled, from the height of the previous pass |

## Tests

`test/` runs against `test/mock-umbradb.ts`, an in-process `fetch` that answers like the routes; no network. Waits and
streams are driven with fake timers. `test/tx-optional-patch.test.ts` drives midnight-js's own `submitTx` to show the
patched check.

## Licence

Apache License, Version 2.0 (`LICENSE`).

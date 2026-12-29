# The UmbraDB provider

A midnight-js `PublicDataProvider` over UmbraDB's chain and contract routes (`src/umbradb-provider/`): how to build
it, the requests each method makes, and what it refuses.

```ts
import { getAllContractEvents, umbradbPublicDataProvider } from "./umbradb-provider";

const umbra = umbradbPublicDataProvider({ url: "https://umbradb.example.org" }); // pollIntervalMs, pageSize, fetch
const providers = {
  publicDataProvider: umbra,
  midnightProvider: umbra.keepSubmissions(midnightProvider), // keeps each submitted transaction in memory
  // walletProvider, proofProvider, zkConfigProvider, privateStateProvider as usual
};
```

### The midnight-js it needs

UmbraDB keeps no transaction bytes, so the provider leaves `tx` out of the record of a transaction it did not see
submitted. midnight-js from npm refuses such a record, on `findDeployedContract` after a reload for one. A project
that uses the provider therefore takes these two packages from
[midnight-experiments/midnight-js](https://github.com/midnight-experiments/midnight-js), midnight-js 5.0.1 with `tx`
optional, and every other midnight-js package from npm at 5.0.1:

```json
"@midnight-ntwrk/midnight-js-contracts": "https://github.com/midnight-experiments/midnight-js/releases/download/v5.0.1-umbradb.1/midnight-ntwrk-midnight-js-contracts-5.0.1-umbradb.1.tgz",
"@midnight-ntwrk/midnight-js-types": "https://github.com/midnight-experiments/midnight-js/releases/download/v5.0.1-umbradb.1/midnight-ntwrk-midnight-js-types-5.0.1-umbradb.1.tgz"
```

List both: npm takes one that is left out from its registry, without the change and without a warning.
`npm ls @midnight-ntwrk/midnight-js-contracts @midnight-ntwrk/midnight-js-types` shows `5.0.1+umbradb.1` for each.

### Transaction records

`keepSubmissions` must wrap the `MidnightProvider`: this provider finds transactions by hash only (it does not use
UmbraDB's lookup by identifier), so `watchForTxData` knows only the ids of transactions submitted through the wrapper.
A record of such a transaction carries the submitted handle as `tx`; any other record has no `tx`, and placeholders
where the provider reads nothing (`txId`, `identifiers`, `unshielded`, `fees`). A stream of past contract states
(`all`, `txId`, `blockHeight`, `blockHash`) is refused: the provider polls the state route and reads neither
UmbraDB's state history nor its contract topics. Every failure of something UmbraDB or the provider does not
implement is an `Error` whose message starts with `UmbraDB public data provider:` and says what to do instead.

The server it reads is described in [server.md](server.md).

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
| `contractStateObservable`, `unshieldedBalancesObservable` (`latest`) | `GET /contracts/state?address=`, polled; per skipped change `…&height=<R − 1>`; the recording block's hash is in the answer |
| `queryContractEvents` | `GET /contracts/events?address=[&types=][&fromHeight=][&toHeight=]&limit=`, then `?address=&cursor=&limit=`; with `transactionHash`, first `GET /chain/transaction?hash=` |
| `contractEventsObservable` | the events route, polled, from the height of the previous pass |

An event's `raw` is the events route's `data` without `0x`: the logged value's bytes (the struct as Compact lays it
out, its trailing zero bytes dropped, so empty for an all-zero struct), and `""` where the route gives null. They are
not the bytes the Midnight indexer gives as `raw`. The route's `logicalSegment` and `physicalSegment` are not part of
midnight-js's event and are not read.

Every event of one answer carries the same `maxId`, the bound of the height the first events request was read at
(the events route's `height`). With `transactionHash` that is the first events request after the transaction lookup;
a hash with no stored transaction in the filter's heights gives `[]` and sends no events request.

The state route's answer is the state's bytes, with the asked and the recording block in its `X-Umbra-Block-…` and
`X-Umbra-State-…` headers, or, from an older server, JSON with the ledger parameters too. The provider reads both,
told apart by the `Content-Type`. After the bytes, `queryContractState` and `queryZSwapAndContractState` also take
`GET /chain/parameters?height=<the asked block's height>`; the other methods need no parameters.

### Refusals

Each refusal the provider passes on names the route and what was asked (`… for contract 0x… at height 12 answered
404 height-not-stored: <the server's text>`). Read as an answer, not a failure: the head's 503
`no-committed-height` (no head yet), the block route's `no-block` and `height-ahead` (no such block), the state route's
`contract-not-found` (no contract) and `height-ahead` (retried for 60 s). Every other code fails with the server's
words, among them the state route's `height-not-stored` (no stored block or ledger parameters at that height: not a
missing contract), `ledger-8-state` and `state-too-large`. An events page that reports `unresolvedSites` above 0 (a
server running the development-only fast log reader) fails the read, as an event whose `fields` are null does, since
events may be missing.

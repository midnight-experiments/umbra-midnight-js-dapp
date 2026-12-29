# Umbra dApp example

An example dApp page that deploys and calls Midnight contracts with midnight-js 5.0.1 through any DApp Connector 4.x
wallet, reading the chain from an [UmbraDB](https://github.com/midnightntwrk/umbradb) server instead of the Midnight
indexer.

- **Two contract panels**: the counter of midnight-js's test kit, and OpenZeppelin's confidential fungible token (CFT).
- **An UmbraDB provider**: a midnight-js `PublicDataProvider` over UmbraDB's chain and contract routes, self-contained,
  for a browser page or Node 24.
- **Any connector wallet**: the page lists every DApp Connector 4.x wallet it finds; the
  [Umbra web client](https://github.com/midnight-experiments/umbra-web-client)'s connector page is the default.

## Quick start

Needs Node 24 or later, and two things running at the addresses of the page's Settings: an UmbraDB server, and a DApp
Connector wallet, by default the Umbra web client's connector page on port 10610 (`npm run dev:port -- 10610` in its
checkout).

```sh
npm ci
npm run dev            # the page: http://127.0.0.1:10600
npm run build && npm run preview    # the built page on the same address
```

In the page: Connect on a listed wallet, Deploy the counter or Attach to an address, then call `increment`,
`decrement` or `reset`. The log, a panel on the right edge, shows each step and its time. [docs/using.md](docs/using.md) walks
through the page.

## Configuration

The page's Settings are kept in local storage:

| Setting | Default | What for |
|---|---|---|
| UmbraDB URL | `http://127.0.0.1:10620` | Every chain read of the page |
| Wallet URL | `http://127.0.0.1:10610/connector.html` | The Umbra web client's connector page |
| Network | `preprod` | The network the wallet connects to and transactions are built for |

A build takes other defaults from `VITE_UMBRADB_URL`, `VITE_WALLET_URL` and `VITE_NETWORK_ID`, for a deployment:

```sh
VITE_NETWORK_ID=preview VITE_UMBRADB_URL=https://<umbradb> VITE_WALLET_URL=https://<wallet>/connector.html npm run build
```

`dist/` is then a static site; what its host must send and hold: [docs/using.md](docs/using.md#deploying-a-build).

The CFT panel also needs `CFT_MANAGED_DIR` set before `npm run dev`: the `contract/managed` directory of a
[cft-client](https://github.com/SundaeSwap-finance/cft-client) checkout, compiled with Compact 0.36.1
([docs/contracts.md](docs/contracts.md#its-keys)).

## UmbraDB server configuration

The UmbraDB server the page reads from needs:

| | |
|---|---|
| Modules | `mod-chain` and `mod-contracts` |
| `apiCorsOrigins` | The page's origin, `http://127.0.0.1:10600`, or `"*"` |
| Build | Checked against UmbraDB `main` at `07fe26334` |

The core modules those two read, and the CORS rules: [docs/server.md](docs/server.md).

## The contracts

| Panel | What it does |
|---|---|
| Counter | The counter of midnight-js's test kit: deploy or attach, `increment`, `decrement`, `reset` |
| CFT | OpenZeppelin's confidential fungible token with two accounts, A and B: register, mint, sweep, transfer, and MIP-0018 metadata |

Where each contract comes from, the CFT's actions and its keys: [docs/contracts.md](docs/contracts.md).

## The UmbraDB provider

```ts
import { umbradbPublicDataProvider } from "./umbradb-provider";

const umbra = umbradbPublicDataProvider({ url: "https://umbradb.example.org" });
const providers = {
  publicDataProvider: umbra,
  midnightProvider: umbra.keepSubmissions(midnightProvider), // keeps each submitted transaction in memory
  // walletProvider, proofProvider, zkConfigProvider, privateStateProvider as usual
};
```

It reads UmbraDB's `/chain/…` and `/contracts/…` routes with `fetch` and nothing else of its platform. A project that
uses it needs the `midnight-js-contracts` and `midnight-js-types` packages of
[midnight-experiments/midnight-js](https://github.com/midnight-experiments/midnight-js). How to install them, the
requests each method makes and what it refuses: [docs/provider.md](docs/provider.md). The connector calls the page
makes of the wallet: [docs/wallet.md](docs/wallet.md).

## How it is built

Plain TypeScript and DOM, served by Vite, cross-origin isolated; every dependency is pinned to an exact version.
Those two midnight-js packages make `tx` optional in a finalized-transaction record, since UmbraDB keeps no
transaction bytes. [docs/library.md](docs/library.md) describes each part, the providers, the serving, the midnight-js
packages and the copied connector shim.

## Tests

```sh
npm run typecheck
npm test                                  # against an in-process mock of UmbraDB; no network
npm run build && npm run check:browser    # headless Chrome against the built page, with a stand-in wallet
```

[docs/tests.md](docs/tests.md) describes them and the provider's smoke check against a real server.
[docs/preprod-run.md](docs/preprod-run.md) describes the script that drives a real Chrome through the page on Preprod;
it sends nothing unless told to.

## Related repositories

| Repository | What it holds |
|---|---|
| [umbradb](https://github.com/midnightntwrk/umbradb) | The server the page reads the chain from |
| [umbra-web-client](https://github.com/midnight-experiments/umbra-web-client) | The wallet whose connector page the page frames by default |
| [midnight-js](https://github.com/midnightntwrk/midnight-js) | The library the page deploys and calls contracts with |
| [midnight-experiments/midnight-js](https://github.com/midnight-experiments/midnight-js) | The releases of `midnight-js-contracts` and `midnight-js-types` this page installs |
| [cft-client](https://github.com/SundaeSwap-finance/cft-client) | Where the CFT's compiled contract and keys come from |

## Licence

Apache License, Version 2.0 ([`LICENSE`](LICENSE)).

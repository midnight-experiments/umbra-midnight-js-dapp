# Using the page

The header, the settings, the UmbraDB test, connecting a wallet, the contract tabs and the log. The CFT tab's actions
are in [contracts.md](contracts.md).

1. **Header**: the state of the UmbraDB server (with the newest block the page has seen), the network and the wallet,
   then "Settings".
2. **Settings** (behind the header's button; kept in local storage; "Save and reload" applies them):

   | Setting | Default | What for |
   |---|---|---|
   | UmbraDB URL | `http://127.0.0.1:10620` | every chain read of the page; the wallet's `indexerUri` is never read |
   | Wallet URL | `http://127.0.0.1:10610/connector.html` | the Umbra web client's connector page, framed by the shim |
   | Network | `preprod` | `connect(networkId)` and the network transactions are built for |

3. **UmbraDB server**: the page tests the saved URL when it loads (`/chain/head`, then one `mod-contracts` read) and
   on "Test".
4. **Wallet**: "Connect" on one of the listed wallets. The page lists every entry of
   `window.midnight` whose `apiVersion` starts with "4." (name, icon, reverse DNS), the Umbra web client's shim among
   them. The page asks for no password: midnight-js's private state store (IndexedDB, through `level`) needs one, and
   the page gives it one fixed, public password (`src/store-password.ts`), so the store is not protected: anyone with
   the browser profile can read it. The store's account is the wallet's `shieldedCoinPublicKey`. After connecting, the
   page writes one record to the store, reads it back and removes it.
   - **Umbra web client**: its words field and its approvals open in a popup on the page, beside the log. Someone
     with no wallet makes one there ("Create new wallet"). While it is connected, "Open wallet" keeps that popup on
     screen between requests, with the wallet's balances and addresses; "Hide" on the bar above it, "Hide wallet" or
     Escape puts it away. The page's frame gives the wallet `clipboard-write`, for its Copy buttons.
   - **A wallet in a browser extension** answers in its own window; the page only says that it waits.
5. **Contract**: one tab a contract. A tab offers "Deploy" or "Attach" to an address (the last one deployed or
   attached is remembered per network and UmbraDB URL), then the contract's calls; "Use another" goes back.
   - **Counter**: `increment`, `decrement` by an amount, `reset`; `round` is read through the UmbraDB provider after
     each. Attaching keeps a private state the store already holds for the contract.
   - While a transaction runs, a strip above the controls shows where it is: proved in the wallet, approved and
     submitted, in a block on UmbraDB. The page runs one action at a time.
   - A failure is shown above the controls and in the log.
6. **Log**: a panel on the right edge, collapsed until opened; collapsed, it shows that a step runs and how many
   failed since it was last open. It lists each step with its status and duration, each wallet call with its duration,
   "submitted by the wallet" and "in block N on UmbraDB" per transaction. A failure shows its message, every cause,
   and the connector errors the wallet raised meanwhile as `wallet <method>: <code>: <reason>`.

On Preprod and Preview the page's footer links to the network's faucet: the wallet pays each transaction's fee, in Dust. Night from a
faucet generates no Dust until it is registered: the Umbra web client's popup has a button for that under the Night balance
("Register for Dust"). A counter deploy costs about 3.4 DUST, which 1,000 registered NIGHT generates in about seven
minutes.


## Deploying a build

`npm run build` makes `dist/`, a static site, with the defaults the build was given:

```sh
VITE_NETWORK_ID=preview VITE_UMBRADB_URL=https://<umbradb> VITE_WALLET_URL=https://<wallet>/connector.html npm run build
```

- **Headers**: the host must send `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy:
  require-corp` on every answer. `dist/_headers` says so in the form Cloudflare Pages and Netlify read.
- **UmbraDB**: the server must serve `mod-chain` and `mod-contracts` for that network and allow the page's origin
  (`apiCorsOrigins`).
- **Wallet**: the Umbra web client's own build, for the same network, at the wallet URL
  ([its running.md](https://github.com/midnight-experiments/umbra-web-client/blob/main/docs/running.md)). Its UmbraDB
  server must serve `mod-shielded`, `mod-dust` and `mod-unshielded` and allow the wallet's origin.
- **CFT keys**: not in `dist/` (349 MB); [contracts.md](contracts.md#its-keys) says where a deployment places them.
  Without them the counter works and the CFT tab does not.
- **Faucet link**: shown on Preprod and Preview.
- A browser that already holds settings keeps them; Settings in the page changes them.

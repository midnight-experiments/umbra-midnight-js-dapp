# Using the page

The page's settings, connecting a wallet, the counter panel and the log. The CFT panel is in [contracts.md](contracts.md).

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

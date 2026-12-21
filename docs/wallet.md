# What the wallet must answer

The connector calls the page makes, in order, and the shape midnight-js needs of each answer.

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

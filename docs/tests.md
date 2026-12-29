# Tests

The unit tests, the headless Chrome check and the provider's smoke check. The run on Preprod is in
[preprod-run.md](preprod-run.md).

## The unit tests

`test/` runs against `test/mock-umbradb.ts`, an in-process `fetch` that answers like the routes; no network. Waits and
streams are driven with fake timers. `test/tx-optional.test.ts` drives midnight-js's own `submitTx` to check
that the installed midnight-js packages accept a record without `tx`. `test/counter-page.test.ts` runs the page's
providers and the counter through midnight-js against `test/stand-in-wallet.ts` (a connector wallet that records its
calls, asks for key material, answers proofs with empty proof bytes and binds without a fee) and `test/test-chain.ts`
(each submitted transaction in a new block of the mock, deploys stored, calls' transcripts run on the contract state
and their `Misc` logs stored as events).
The stand-in balances as the Umbra web client does: its own intent merged at the lowest segment the transaction leaves
free (segment 2 for a deploy, 1 for a call), so the submission id is the balanced transaction's first identifier,
which may be that intent's. `test/cft-page.test.ts` runs the CFT the same way, with the committed compiler output and
each prover key replaced by a few bytes certified by a rewritten manifest. `test/zk-assets.test.ts` serves a generated
64 MB sparse file through the key route.

## Headless Chrome check

`npm run check:browser` (after `npm run build`; `-- --dev` for the dev server; `CHROME=` for another browser) starts
`vite preview` on 10600, opens the page in headless Chrome with a stand-in wallet injected into `window.midnight`, and
answers the UmbraDB URL with the tests' route mock and the wallet URL itself, so nothing leaves the machine. It checks:
no console error at load; `crossOriginIsolated`; the wallet list (the stand-in with its icon, the Umbra web client shim,
not a 3.x wallet); connect and the private state store on IndexedDB; the UmbraDB test run at load; the log collapsed
until opened; the counter's deploy fetching its verifier keys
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
prints a JSON report with every request sent. It is not a unit test; the tests use no network. The contract must have
been deployed under ledger 9 (the state route refuses a state recorded under ledger 8) and hold at least six events
the server decodes.

# The contracts

The counter and the CFT panel: where each contract comes from, what the page does with it, and where its keys are
served from.

## The counter contract

`contracts/counter/counter.compact` is midnight-js's `testkit-js/testkit-js-e2e/src/contract/counter.compact` at
`v5.0.0`; the witness `privateIncrement` counts calls in the private state (`src/contracts/counter.ts`). It is
compiled with Compact 0.37.0, whose output checks runtime 0.22.0, the `@midnight-ntwrk/compact-runtime` midnight-js
6.0.0 uses: `npm run compile:counter` (needs the `compact` tool). The compiled keys equal the Git LFS objects of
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

The balances are a table with one row an account: spendable, pending and memos, in the token's decimals with the raw
units under them. A row offers `register` until its account is registered, then `sweep` and `clearMemos`.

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
`CFT_MANAGED_DIR`, which must name the `contract/managed` directory of a
[cft-client](https://github.com/SundaeSwap-finance/cft-client) checkout at the commit in `contracts/cft/SOURCE`,
compiled with Compact 0.37.0: `compact compile +0.37.0 contract/CftToken.compact contract/managed` there, as its own
script uses 0.36.1. Set it before `npm run dev`; without it the CFT panel's keys are not served. They are streamed with
`Content-Length`, `application/octet-stream` (`application/json` for the manifests), and the page's
`Cross-Origin-Opener-Policy`, `Cross-Origin-Embedder-Policy` and `Cross-Origin-Resource-Policy: same-origin`; a
missing file is a plain 404, never the HTML fallback. At start the server checks that the directory is the
repository's build (its manifest's hash of `contract/index.js` equals the committed file's) and that it was compiled
for the installed `@midnight-ntwrk/compact-runtime` (0.22.0); otherwise every `/zk/cft/` request is a 404 naming why.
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

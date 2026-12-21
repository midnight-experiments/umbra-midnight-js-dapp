# Preprod run driver

A script that drives a real Chrome through the page on Preprod, with the Umbra web client as its wallet.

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

**It sends nothing by default.** Without `--send` (or `UMBRA_RUN_SEND=1` in the environment) it stops at the first
approval of a transaction: it records the
approval's text and refuses it, and the page must show the refusal's code `Rejected` and its reason. `--send` approves
transactions; `--refuse-first` then refuses the first one, checks the page shows `Rejected`, and clicks again.

```sh
npm run run:preprod -- --scenario counter \
  --wallet-server https://preprod-umbradb.zkdojo.com --wallet-node wss://preprod-rpc.zkdojo.com \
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
  with it needs `--reset-page-store` once. The words are never printed or written, and the password is written to that
  file only: every text of the record is redacted of the password and of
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

# The UmbraDB server

The build, the database, the modules and the CORS setting the page needs of an UmbraDB server.

The routes of `src/umbradb-provider/` (requests per method in [provider.md](provider.md#requests-per-method)), as UmbraDB names them from `07fe26334` on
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
  `Cross-Origin-Resource-Policy`. The provider reads the state route's `Content-Type` and, when it answers the
  state's bytes, its `X-Umbra-Block-…` and `X-Umbra-State-…` headers, which `Access-Control-Expose-Headers` must name
  (UmbraDB does).

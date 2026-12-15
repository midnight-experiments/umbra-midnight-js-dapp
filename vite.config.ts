import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, resolve } from "node:path";

import type { Plugin } from "vite";
import wasm from "vite-plugin-wasm";
import { defineConfig } from "vitest/config";

const PORT = 10600;

/**
 * Cross-origin isolation for the page, so the wallet framed in it can be isolated too (its threaded prover needs it).
 * Under `require-corp` every cross-origin response the page loads must allow it: the UmbraDB server answers the page's
 * `fetch` calls with CORS.
 */
const ISOLATION_HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

/** Each contract's compiler output served at `/zk/<name>/`: what `FetchZkConfigProvider` reads. */
const ZK_CONTRACTS: Record<string, string> = {
  counter: "contracts/counter/managed",
};
const ZK_DIRS = ["compiler", "keys", "zkir"];

const zkFiles = (): { url: string; path: string }[] =>
  Object.entries(ZK_CONTRACTS).flatMap(([name, dir]) =>
    ZK_DIRS.flatMap((sub) =>
      readdirSync(resolve(dir, sub))
        .filter((file) => statSync(resolve(dir, sub, file)).isFile())
        .map((file) => ({ url: `/zk/${name}/${sub}/${file}`, path: resolve(dir, sub, file) })),
    ),
  );

const CONTENT_TYPES: Record<string, string> = { ".json": "application/json" };

/** Serves the contracts' keys, ZKIR and manifests in development and copies them into the build. */
const zkAssets = (): Plugin => ({
  name: "zk-assets",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const path = (req.url ?? "").split("?")[0];
      const file = zkFiles().find((f) => f.url === path);
      if (file === undefined) return next();
      for (const [name, value] of Object.entries(ISOLATION_HEADERS)) res.setHeader(name, value);
      res.setHeader("Content-Type", CONTENT_TYPES[extname(file.path)] ?? "application/octet-stream");
      res.end(readFileSync(file.path));
    });
  },
  generateBundle() {
    for (const file of zkFiles()) this.emitFile({ type: "asset", fileName: file.url.slice(1), source: readFileSync(file.path) });
  },
});

export default defineConfig({
  plugins: [wasm(), zkAssets()],
  // Node's `assert` for a dependency of midnight-js's Bech32m codec; `buffer` and `events` are npm packages.
  resolve: { alias: { assert: resolve("src/node-shims/assert.ts") } },
  build: { target: "es2023", chunkSizeWarningLimit: 8192 },
  server: { host: "127.0.0.1", port: PORT, strictPort: true, headers: ISOLATION_HEADERS },
  preview: { host: "127.0.0.1", port: PORT, strictPort: true, headers: ISOLATION_HEADERS },
  test: { include: ["test/**/*.test.ts"] },
});

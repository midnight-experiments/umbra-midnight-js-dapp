import { readdirSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";

import type { Plugin, PreviewServer, ViteDevServer } from "vite";
import wasm from "vite-plugin-wasm";
import { defineConfig } from "vitest/config";

import { checkManagedDir, ZK_DIRS, type ZkContract, zkAssetsMiddleware } from "./scripts/zk-assets.ts";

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

/**
 * The CFT's compiler output: 349 MB, prover keys up to 180.4 MB, so it is served from where it was compiled and never
 * copied. `CFT_MANAGED_DIR` names that directory.
 */
const CFT_MANAGED_DIR = resolve(process.env["CFT_MANAGED_DIR"] ?? `${process.env["HOME"] ?? ""}/todo/Umbra/experiments/00078-passport-dapp/cft-client/contract/managed`);

const runtimeVersion = (JSON.parse(readFileSync(resolve("node_modules/@midnight-ntwrk/compact-runtime/package.json"), "utf8")) as { version: string }).version;

/** The counter's compiler output, in the repository, served and copied into the build. */
const COUNTER: ZkContract = { name: "counter", dir: resolve("contracts/counter/managed") };

const cftContract = async (): Promise<ZkContract> => {
  const check = await checkManagedDir(CFT_MANAGED_DIR, resolve("contracts/cft/managed/contract/index.js"), runtimeVersion);
  if (check.ok) return { name: "cft", dir: CFT_MANAGED_DIR };
  console.warn(`zk-assets: the CFT's keys are not served: ${check.reason}; set CFT_MANAGED_DIR to its compiled contract directory`);
  return { name: "cft", dir: CFT_MANAGED_DIR, unavailable: `${check.reason}; set CFT_MANAGED_DIR` };
};

/** Serves the contracts' keys, ZKIR and manifests in dev and preview; copies only the counter's into the build. */
const zkAssets = (): Plugin => {
  const middleware = cftContract().then((cft) => zkAssetsMiddleware([COUNTER, cft], { ...ISOLATION_HEADERS, "Cross-Origin-Resource-Policy": "same-origin" }));
  const use = (server: ViteDevServer | PreviewServer): void => {
    server.middlewares.use((req: IncomingMessage, res: ServerResponse, next: () => void) => void middleware.then((m) => m(req, res, next)));
  };
  return {
    name: "zk-assets",
    configureServer: use,
    configurePreviewServer: use,
    generateBundle() {
      // The page's two headers on every path, in the form Cloudflare Pages and Netlify read; another host sets them its own way.
      this.emitFile({ type: "asset", fileName: "_headers", source: `/*\n${Object.entries(ISOLATION_HEADERS).map(([name, value]) => `  ${name}: ${value}\n`).join("")}` });
      for (const sub of ZK_DIRS) {
        for (const file of readdirSync(resolve(COUNTER.dir, sub))) {
          const path = resolve(COUNTER.dir, sub, file);
          if (statSync(path).isFile()) this.emitFile({ type: "asset", fileName: `zk/counter/${sub}/${file}`, source: readFileSync(path) });
        }
      }
    },
  };
};

export default defineConfig({
  plugins: [wasm(), zkAssets()],
  // Node's `assert` for a dependency of midnight-js's Bech32m codec; `buffer` and `events` are npm packages.
  resolve: { alias: { assert: resolve("src/node-shims/assert.ts") } },
  build: { target: "es2023", chunkSizeWarningLimit: 8192 },
  server: { host: "127.0.0.1", port: PORT, strictPort: true, headers: ISOLATION_HEADERS },
  preview: { host: "127.0.0.1", port: PORT, strictPort: true, headers: ISOLATION_HEADERS },
  test: { include: ["test/**/*.test.ts"] },
});

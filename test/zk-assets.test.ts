// The page's key route: a large prover key streamed with its length, type and isolation headers; a missing artifact a
// plain 404 (never the dev server's HTML fallback); and the check that the served directory is the repository's build.

import { createHash } from "node:crypto";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkManagedDir, zkAssetsMiddleware } from "../scripts/zk-assets.ts";

const HEADERS = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Resource-Policy": "same-origin" };
const BIG = 64 * 1024 * 1024 + 17;
const COMMITTED = join(import.meta.dirname, "../contracts/cft/managed");

let dir: string;
let server: Server;
let base: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "zk-assets-"));
  for (const sub of ["compiler", "keys", "zkir"]) mkdirSync(join(dir, sub));
  // A sparse file: its size on the wire without its bytes on disk.
  writeFileSync(join(dir, "keys", "big.prover"), "");
  truncateSync(join(dir, "keys", "big.prover"), BIG);
  writeFileSync(join(dir, "keys", "big.verifier"), new Uint8Array([1, 2, 3]));
  writeFileSync(join(dir, "compiler", "contract-manifest.json"), "{}");
  const middleware = zkAssetsMiddleware(
    [
      { name: "cft", dir },
      { name: "gone", dir: join(dir, "nowhere"), unavailable: "its directory is missing" },
    ],
    HEADERS,
  );
  server = createServer((req, res) =>
    middleware(req, res, () => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<!doctype html><title>fallback</title>");
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

describe("the key route", () => {
  it("streams a large prover key with its length, an octet-stream type and the isolation headers", async () => {
    const head = await fetch(`${base}/zk/cft/keys/big.prover`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(BIG));
    expect(head.headers.get("content-type")).toBe("application/octet-stream");
    for (const [name, value] of Object.entries(HEADERS)) expect(head.headers.get(name)).toBe(value);

    const got = await fetch(`${base}/zk/cft/keys/big.prover`);
    expect(got.headers.get("content-length")).toBe(String(BIG));
    const bytes = new Uint8Array(await got.arrayBuffer());
    expect(bytes.length).toBe(BIG);
    expect(bytes.every((b) => b === 0)).toBe(true);
  });

  it("serves JSON as JSON and small files byte for byte", async () => {
    const manifest = await fetch(`${base}/zk/cft/compiler/contract-manifest.json`);
    expect(manifest.headers.get("content-type")).toBe("application/json");
    expect(await manifest.text()).toBe("{}");
    expect([...new Uint8Array(await (await fetch(`${base}/zk/cft/keys/big.verifier`)).arrayBuffer())]).toEqual([1, 2, 3]);
  });

  it("answers a missing artifact, another folder or a path outside with a plain 404, never the HTML fallback", async () => {
    for (const path of ["/zk/cft/keys/none.prover", "/zk/cft/contract/index.js", "/zk/cft/keys/%2e%2e%2fsecret", "/zk/cft/keys/a/b"]) {
      const answer = await fetch(`${base}${path}`);
      expect([path, answer.status, answer.headers.get("content-type")]).toEqual([path, 404, "text/plain; charset=utf-8"]);
      expect(answer.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
    }
    const gone = await fetch(`${base}/zk/gone/keys/big.prover`);
    expect([gone.status, await gone.text()]).toEqual([404, "the gone contract's files are not served: its directory is missing"]);
    expect((await fetch(`${base}/zk/other/keys/big.prover`)).headers.get("content-type")).toBe("text/html");
    expect((await fetch(`${base}/zk/cft/keys/big.verifier`, { method: "POST" })).status).toBe(405);
  });
});

describe("the served directory check", () => {
  const index = join(COMMITTED, "contract/index.js");

  it("accepts the repository's own build at the installed runtime version", async () => {
    expect(await checkManagedDir(COMMITTED, index, "0.21.0")).toEqual({ ok: true });
  });

  it("refuses another runtime version, another build, and a directory without a manifest", async () => {
    expect(await checkManagedDir(COMMITTED, index, "0.22.0")).toEqual({ ok: false, reason: `${COMMITTED} was compiled for Compact runtime 0.21.0, the installed one is 0.22.0` });
    const other = mkdtempSync(join(tmpdir(), "zk-other-"));
    try {
      cpSync(COMMITTED, other, { recursive: true });
      const edited = join(other, "contract/index.js");
      writeFileSync(edited, `${readFileSync(edited, "utf8")}\n// another build\n`);
      const hash = createHash("sha256").update(readFileSync(edited)).digest("hex");
      const result = await checkManagedDir(COMMITTED, edited, "0.21.0");
      expect(result.ok).toBe(false);
      expect(!result.ok && result.reason).toContain(`(contract/index.js 05ca1d35383f22af11e4cfb5b526a4621fa7d6a9dc74c80b7e5c267272d1d806 there, ${hash} here)`);
      rmSync(join(other, "compiler/contract-manifest.json"));
      copyFileSync(index, join(other, "contract/index.js"));
      expect(await checkManagedDir(other, index, "0.21.0")).toEqual({ ok: false, reason: `${other} holds no compiler/contract-manifest.json` });
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});

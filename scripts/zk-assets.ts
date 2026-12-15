// Serves each contract's compiler output at `/zk/<name>/{compiler,keys,zkir}/<file>`, what `FetchZkConfigProvider`
// reads, from a directory on disk. A file is streamed, never read whole, so a 180 MB prover key costs no server memory;
// every answer carries its length, its type and the page's cross-origin isolation headers. A path under a contract's
// prefix that names no file is a 404, never the dev server's HTML fallback, which midnight-js would take for a key.

import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join } from "node:path";

/** A contract's files; `unavailable` says why they cannot be served, and every request under its prefix gets it. */
export type ZkContract = { readonly name: string; readonly dir: string; readonly unavailable?: string };

export const ZK_DIRS = ["compiler", "keys", "zkir"] as const;
const FILE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const CONTENT_TYPES: Record<string, string> = { ".json": "application/json" };

export type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

/** The middleware; `headers` go on every answer under `/zk/<name>/`. */
export const zkAssetsMiddleware = (contracts: readonly ZkContract[], headers: Readonly<Record<string, string>>): Middleware => (req, res, next) => {
  const path = (req.url ?? "").split("?")[0] ?? "";
  const match = /^\/zk\/([^/]+)\/(.*)$/.exec(path);
  const contract = match === null ? undefined : contracts.find((c) => c.name === match[1]);
  if (match === null || contract === undefined) return next();
  const plain = (status: number, text: string): void => {
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Content-Length": Buffer.byteLength(text) });
    res.end(req.method === "HEAD" ? undefined : text);
  };
  if (req.method !== "GET" && req.method !== "HEAD") return plain(405, `${req.method} is not served under /zk/`);
  if (contract.unavailable !== undefined) return plain(404, `the ${contract.name} contract's files are not served: ${contract.unavailable}`);
  const [sub, file, ...rest] = (match[2] ?? "").split("/");
  if (!(ZK_DIRS as readonly string[]).includes(sub ?? "") || file === undefined || !FILE.test(file) || rest.length > 0) return plain(404, `no ZK artifact at ${path}`);
  const full = join(contract.dir, sub as string, file);
  let size: number;
  try {
    const stat = statSync(full);
    if (!stat.isFile()) return plain(404, `no ZK artifact at ${path}`);
    size = stat.size;
  } catch {
    return plain(404, `no ZK artifact at ${path} (the ${contract.name} contract's files are read from ${contract.dir})`);
  }
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  res.writeHead(200, { "Content-Type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream", "Content-Length": size });
  if (req.method === "HEAD") return void res.end();
  const stream = createReadStream(full);
  stream.on("error", () => res.destroy());
  stream.pipe(res);
};

/** A compiled contract directory checked against the copy in the repository and the installed Compact runtime. */
export type ManagedCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

const sha256 = async (bytes: Uint8Array): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>)), (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * Checks that `dir` holds the same build as the repository's `committedContract` (its manifest's hash of
 * `contract/index.js` equals the committed file's) and that the build's runtime version is `runtimeVersion`. A key set
 * of another build would make deploys whose verifier keys the page's contract code does not match.
 */
export const checkManagedDir = async (dir: string, committedContract: string, runtimeVersion: string): Promise<ManagedCheck> => {
  const manifestPath = join(dir, "compiler", "contract-manifest.json");
  if (!existsSync(manifestPath)) return { ok: false, reason: `${dir} holds no compiler/contract-manifest.json` };
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { "runtime-version"?: string; contract?: { "index.js"?: { hash?: string } } };
  if (manifest["runtime-version"] !== runtimeVersion) {
    return { ok: false, reason: `${dir} was compiled for Compact runtime ${manifest["runtime-version"]}, the installed one is ${runtimeVersion}` };
  }
  const committed = await sha256(readFileSync(committedContract));
  const built = manifest.contract?.["index.js"]?.hash;
  if (built !== committed) return { ok: false, reason: `${dir} is another build than ${committedContract} (contract/index.js ${built} there, ${committed} here)` };
  for (const sub of ZK_DIRS) if (!existsSync(join(dir, sub))) return { ok: false, reason: `${dir} has no ${sub}/` };
  return { ok: true };
};

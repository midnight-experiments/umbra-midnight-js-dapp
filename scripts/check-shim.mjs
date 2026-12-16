// Checks the connector shim copies in src/connector-shim/ against the commit their SOURCE note names.
//
//   node scripts/check-shim.mjs                      the copies still have the git blob ids SOURCE records
//   node scripts/check-shim.mjs <web client checkout> [--ref <ref>]
//                                                    also: the checkout has those blobs at SOURCE's commit, and the
//                                                    files at <ref> (default HEAD) are still the same
//
// A git blob id is the SHA-1 of "blob <size>\0" followed by the bytes, so a copy is compared with the web client's
// file byte for byte without the web client being present. Exits non-zero on any difference.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const shimDir = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "src", "connector-shim");

const fail = (message) => {
  console.error(`shim:check: ${message}`);
  process.exit(1);
};

const blobId = (bytes) => createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

const parseSource = () => {
  const text = readFileSync(join(shimDir, "SOURCE"), "utf8");
  const commit = /^commit: ([0-9a-f]{40})$/m.exec(text)?.[1];
  const files = [...text.matchAll(/^file: (\S+) -> (\S+) blob ([0-9a-f]{40})$/gm)].map(([, upstream, copy, blob]) => ({ upstream, copy, blob }));
  if (commit === undefined || files.length === 0) fail("src/connector-shim/SOURCE names no commit or no file");
  return { commit, files };
};

const git = (checkout, ...args) => {
  try {
    return execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (error) {
    return fail(`git ${args.join(" ")} in ${checkout} failed: ${String(error.stderr ?? error.message).trim()}`);
  }
};

const args = process.argv.slice(2);
const refAt = args.indexOf("--ref");
const ref = refAt === -1 ? "HEAD" : args[refAt + 1];
if (ref === undefined) fail("--ref needs a value");
const checkout = args.find((arg, index) => !arg.startsWith("--") && (refAt === -1 || index !== refAt + 1));

const { commit, files } = parseSource();
for (const file of files) {
  const actual = blobId(readFileSync(join(shimDir, file.copy)));
  if (actual !== file.blob) fail(`${file.copy} was changed here (blob ${actual}, SOURCE says ${file.blob}); change it in the web client instead`);
}

if (checkout !== undefined) {
  git(checkout, "cat-file", "-e", `${commit}^{commit}`);
  for (const file of files) {
    const atCommit = git(checkout, "rev-parse", `${commit}:${file.upstream}`);
    if (atCommit !== file.blob) fail(`${file.upstream} at ${commit} is blob ${atCommit}; SOURCE says ${file.blob}`);
  }
  const resolved = git(checkout, "rev-parse", `${ref}^{commit}`);
  const changed = files.filter((file) => git(checkout, "rev-parse", `${resolved}:${file.upstream}`) !== file.blob);
  if (changed.length > 0) {
    fail(
      `the web client changed ${changed.map((file) => file.upstream).join(", ")} between ${commit.slice(0, 7)} and ${ref} (${resolved.slice(0, 7)}): ` +
        "copy the files again and update SOURCE",
    );
  }
  console.log(`shim:check: the copies equal the web client's files at ${commit.slice(0, 7)} and at ${ref} (${resolved.slice(0, 7)})`);
} else {
  console.log(`shim:check: the copies equal the web client's files at ${commit.slice(0, 7)} (by git blob id)`);
}

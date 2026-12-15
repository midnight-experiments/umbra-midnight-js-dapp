// Applies every patch in patches/ to every installed copy of the package it names, after `npm install`.
//
// A patch file is named `<scope>+<name>+<version>.patch` and holds a unified diff with paths relative to the package
// root. Each hunk must match the installed file exactly once (line numbers are ignored, context is not). A file whose
// hunks are all present already is left as it is, so a second install changes nothing. Anything else stops the
// install with a non-zero exit: an installed copy of another version, a hunk that matches nowhere or more than once,
// a file where some hunks are applied and others are not.

import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const patchDir = join(root, "patches");

const fail = (message) => {
  console.error(`apply-patches: ${message}`);
  process.exit(1);
};

const parsePatchName = (file) => {
  const match = /^(.+)\+([^+]+)\+([^+]+)\.patch$/.exec(file);
  if (match === null) fail(`${file}: expected the name <scope>+<name>+<version>.patch`);
  return { name: `${match[1]}/${match[2]}`, version: match[3] };
};

const parseDiff = (file, text) => {
  const files = [];
  let current;
  let hunk;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      current = { path: undefined, hunks: [] };
      files.push(current);
      hunk = undefined;
    } else if (line.startsWith("+++ ")) {
      if (current === undefined) fail(`${file}: '+++' before 'diff --git'`);
      current.path = line.slice(4).replace(/^b\//, "");
    } else if (line.startsWith("--- ") || line.startsWith("index ")) {
      continue;
    } else if (line.startsWith("@@")) {
      if (current === undefined) fail(`${file}: hunk before 'diff --git'`);
      hunk = { old: [], new: [] };
      current.hunks.push(hunk);
    } else if (hunk !== undefined && line.length > 0) {
      const body = line.slice(1);
      if (line[0] === " ") {
        hunk.old.push(body);
        hunk.new.push(body);
      } else if (line[0] === "-") hunk.old.push(body);
      else if (line[0] === "+") hunk.new.push(body);
      else if (line[0] !== "\\") fail(`${file}: unexpected line in a hunk: ${line}`);
    } else if (hunk !== undefined) {
      // An empty line inside a hunk is an empty context line written without its leading space.
      hunk.old.push("");
      hunk.new.push("");
    }
  }
  for (const entry of files) {
    if (entry.path === undefined || entry.hunks.length === 0) fail(`${file}: a file section has no path or no hunk`);
    for (const h of entry.hunks) {
      // A trailing empty line comes from the end of the patch text, not from the diff.
      while (h.old.at(-1) === "" && h.new.at(-1) === "") {
        h.old.pop();
        h.new.pop();
      }
    }
  }
  return files;
};

const count = (text, needle) => {
  let n = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) n += 1;
  return n;
};

// Every node_modules directory under the project, including nested ones, where a copy of `name` can live.
const packageCopies = (name) => {
  const copies = [];
  const visit = (nodeModules) => {
    if (!existsSync(nodeModules)) return;
    const candidate = join(nodeModules, name);
    if (existsSync(join(candidate, "package.json"))) copies.push(candidate);
    for (const entry of readdirSync(nodeModules, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      if (entry.name.startsWith("@")) {
        for (const scoped of readdirSync(join(nodeModules, entry.name), { withFileTypes: true })) {
          if (scoped.isDirectory()) visit(join(nodeModules, entry.name, scoped.name, "node_modules"));
        }
      } else visit(join(nodeModules, entry.name, "node_modules"));
    }
  };
  visit(join(root, "node_modules"));
  return copies;
};

// Checks one file and returns what to do with it; nothing is written until every file of every patch is checked.
const planFile = (label, path, hunks) => {
  if (!existsSync(path)) fail(`${label}: ${path} does not exist`);
  const text = readFileSync(path, "utf8");
  const states = hunks.map((h, index) => {
    const before = h.old.join("\n");
    const after = h.new.join("\n");
    const pending = count(text, before);
    const done = count(text, after);
    if (pending === 1 && done === 0) return "pending";
    if (pending === 0 && done === 1) return "done";
    return fail(`${label}: hunk ${index + 1} of ${path} matches ${pending} time(s) unpatched and ${done} time(s) patched; expected exactly one`);
  });
  if (states.every((s) => s === "done")) return { path, result: "already applied" };
  if (states.some((s) => s === "done")) fail(`${label}: ${path} is partly patched; reinstall the package`);
  let patched = text;
  for (const h of hunks) patched = patched.replace(h.old.join("\n"), () => h.new.join("\n"));
  return { path, result: "applied", patched };
};

if (!existsSync(patchDir)) fail(`no patches directory at ${patchDir}`);
const patches = readdirSync(patchDir).filter((f) => f.endsWith(".patch")).sort();
if (patches.length === 0) fail("no patch files found");

const plans = [];
for (const file of patches) {
  const { name, version } = parsePatchName(file);
  const diff = parseDiff(file, readFileSync(join(patchDir, file), "utf8"));
  const copies = packageCopies(name);
  if (copies.length === 0) fail(`${file}: ${name} is not installed`);
  for (const copy of copies) {
    const installed = JSON.parse(readFileSync(join(copy, "package.json"), "utf8")).version;
    if (installed !== version) {
      fail(`${file}: ${copy} is version ${installed}; the patch is for ${version}. Update the patch with the dependency.`);
    }
    for (const entry of diff) plans.push({ label: `${name}@${version} ${entry.path}`, copy, ...planFile(file, join(copy, entry.path), entry.hunks) });
  }
}
for (const plan of plans) {
  if (plan.patched !== undefined) writeFileSync(plan.path, plan.patched);
  console.log(`apply-patches: ${plan.label}: ${plan.result} (${plan.copy.slice(root.length + 1)})`);
}

// The run's two secrets, the wallet's words and the page's private state password: reading the words from an env file,
// making the password, and keeping both out of everything the run writes. Nothing here prints a secret; errors name
// the file and the variable only.

import { randomBytes, randomInt } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { validatePassword } from "@midnight-ntwrk/midnight-js-utils";

/** A run of this many consecutive words of the phrase, or more, is redacted; single words are common English. */
export const MIN_REDACTED_RUN = 3;
export const REDACTED = "[redacted]";

/**
 * The value of `name` in an env file (`NAME=value`, `export NAME=value`, optionally quoted), its words joined by single
 * spaces. Throws naming the file and variable, never a value.
 */
export const readWords = (file, name) => {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(`the words file ${file} cannot be read (${error.code ?? "error"})`);
  }
  let value;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (match === null || match[1] !== name) continue;
    value = match[2].trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) value = value.slice(1, -1);
  }
  if (value === undefined) throw new Error(`the words file ${file} has no variable ${name}`);
  const words = value.trim().split(/\s+/).filter(Boolean);
  if (words.length < 12 || words.length > 24 || !words.every((w) => /^[a-z]+$/i.test(w))) {
    throw new Error(`the variable ${name} in ${file} is not 12 to 24 words of letters (its content is not shown)`);
  }
  return words.join(" ");
};

/** A throwaway phrase of `count` random lowercase pseudo-words, for rehearsals and the self-check. */
export const throwawayPhrase = (count = 24) =>
  Array.from({ length: count }, () => Array.from({ length: randomInt(4, 9) }, () => String.fromCharCode(97 + randomInt(26))).join("")).join(" ");

/** A random private state password that midnight-js's own rules accept. */
export const makePassword = () => {
  for (;;) {
    const candidate = `${randomBytes(18).toString("base64url")}-${randomInt(10)}Q`;
    try {
      validatePassword(candidate);
      return candidate;
    } catch {
      // Rarely a random draw holds a run or a sequence: draw again.
    }
  }
};

/**
 * The private state password kept in `file`: read when the file exists, else drawn as {@link makePassword} does and
 * written with mode 600. The page's store lives in a kept Chrome profile and is encrypted with this password, so a
 * later run with the same profile must type the same one. A file whose text midnight-js does not accept is refused.
 */
export const keptPassword = (file) => {
  if (existsSync(file)) {
    const kept = readFileSync(file, "utf8").trim();
    try {
      validatePassword(kept);
    } catch {
      throw new Error(`the password kept in ${file} is not one midnight-js accepts: delete it, and the page's store with --reset-page-store`);
    }
    return kept;
  }
  const drawn = makePassword();
  writeFileSync(file, `${drawn}\n`, { mode: 0o600, flag: "wx" });
  return drawn;
};

const tokens = (text) => [...text.matchAll(/[a-z]+/gi)].map((m) => ({ word: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length }));

/**
 * A function that removes the secrets from a text: the password wherever it appears, and every run of at least
 * {@link MIN_REDACTED_RUN} consecutive words of the phrase (the whole phrase included), whatever separates them
 * (spaces, line breaks, quotes and commas of a JSON array) and in any letter case.
 */
export const redactor = ({ phrase, password }) => {
  const words = phrase === undefined ? [] : phrase.toLowerCase().split(/\s+/).filter(Boolean);
  return (input) => {
    let text = String(input);
    if (password !== undefined && password !== "") text = text.split(password).join(REDACTED);
    if (words.length === 0) return text;
    const found = tokens(text);
    const spans = [];
    for (let i = 0; i < found.length; i++) {
      let best = 0;
      for (let p = 0; p < words.length; p++) {
        let n = 0;
        while (i + n < found.length && p + n < words.length && found[i + n].word === words[p + n]) n++;
        if (n > best) best = n;
      }
      if (best >= MIN_REDACTED_RUN) {
        spans.push([found[i].start, found[i + best - 1].end]);
        i += best - 1;
      }
    }
    for (const [start, end] of spans.reverse()) text = `${text.slice(0, start)}${REDACTED}${text.slice(end)}`;
    return text;
  };
};

/** Whether a text still holds a secret: the password, or a run the redactor would remove. */
export const holdsSecret = (secrets, text) => redactor(secrets)(text) !== String(text);

/** The text files under `dir` (recursively) that hold a secret; screenshots are not text and are not read. */
export const leakScan = (secrets, dir) => {
  const leaks = [];
  const walk = (path) => {
    for (const name of readdirSync(path)) {
      const full = join(path, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(jsonl?|md|log|txt)$/.test(name) && holdsSecret(secrets, readFileSync(full, "utf8"))) leaks.push(full);
    }
  };
  walk(dir);
  return leaks;
};

/** Proves the redaction on a throwaway phrase and password; returns the cases, each with its pass. */
export const selfCheck = () => {
  const phrase = throwawayPhrase(24);
  const password = makePassword();
  const words = phrase.split(" ");
  const redact = redactor({ phrase, password });
  const run = (n, from = 5) => words.slice(from, from + n).join(" ");
  const cases = [
    ["the whole phrase", `opened with ${phrase} ok`, true],
    ["the whole phrase over line breaks", words.join("\n"), true],
    ["the phrase as a JSON array", JSON.stringify(words), true],
    ["the phrase in capitals", phrase.toUpperCase(), true],
    ["a run of three words", `x ${run(3)} y`, true],
    ["a run of twelve words inside other text", `before ${run(12, 2)} after`, true],
    ["two separate runs", `${run(4, 0)} and ${run(4, 10)}`, true],
    ["the password", `password=${password};`, true],
    ["a single word is left", `the word ${words[7]} alone`, false],
    ["two words are left", `${words[1]} ${words[2]}`, false],
    ["text without secrets is left", "proof of increment: the wallet answered 1234 ms", false],
  ];
  const results = cases.map(([name, input, secret]) => {
    const output = redact(input);
    const pass = secret ? output !== input && !holdsSecret({ phrase, password }, output) && output.includes(REDACTED) : output === input;
    return { name, pass };
  });

  // The words file reader and the leak scan, on throwaway files.
  const dir = mkdtempSync(join(tmpdir(), "umbra-run-self-check-"));
  try {
    const env = join(dir, "words.env");
    writeFileSync(env, `# comment\nOTHER=x\nexport THROWAWAY_WORDS="${phrase}"\nSHORT=one two\n`);
    const attempt = (run) => {
      try {
        return { value: run() };
      } catch (error) {
        return { error: error.message };
      }
    };
    const read = attempt(() => readWords(env, "THROWAWAY_WORDS"));
    results.push({ name: "the words file reader takes a quoted, exported variable", pass: read.value === phrase });
    const missing = attempt(() => readWords(env, "ABSENT"));
    results.push({ name: "a missing variable is refused by name", pass: missing.error?.includes("ABSENT") === true });
    const short = attempt(() => readWords(env, "SHORT"));
    results.push({ name: "a value that is not 12 to 24 words is refused without showing it", pass: short.error !== undefined && !short.error.includes("one two") });
    const record = join(dir, "record");
    mkdirSync(record);
    writeFileSync(join(record, "clean.log"), redact(`typed ${phrase}\n`));
    results.push({ name: "the leak scan passes a redacted record", pass: leakScan({ phrase, password }, record).length === 0 });
    writeFileSync(join(record, "leak.jsonl"), JSON.stringify({ text: run(5, 9) }));
    results.push({ name: "the leak scan finds an unredacted run", pass: leakScan({ phrase, password }, record).length === 1 });
    const keptFile = join(dir, "kept-password");
    const first = attempt(() => keptPassword(keptFile));
    const again = attempt(() => keptPassword(keptFile));
    results.push({ name: "a kept password is drawn once, written mode 600, and read back the same", pass: first.value !== undefined && again.value === first.value && (statSync(keptFile).mode & 0o777) === 0o600 });
    writeFileSync(keptFile, "short\n");
    results.push({ name: "a kept password midnight-js refuses is refused without showing it", pass: attempt(() => keptPassword(keptFile)).error?.includes("short") === false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return results;
};

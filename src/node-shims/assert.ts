// Node's `assert` for the page's bundle, as far as its dependencies use it: the Bech32m codec midnight-js decodes the
// wallet's coin public key with calls `assert(value, message)` and `assert.strictEqual(actual, expected, message)`.

class AssertionError extends Error {
  override readonly name = "AssertionError";
}

const ok: (value: unknown, message?: string | Error) => asserts value = (value, message) => {
  if (value) return;
  if (message instanceof Error) throw message;
  throw new AssertionError(message ?? "assertion failed");
};

const strictEqual = (actual: unknown, expected: unknown, message?: string | Error): void => {
  ok(Object.is(actual, expected), message ?? `expected ${String(expected)}, got ${String(actual)}`);
};

const assert = Object.assign((value: unknown, message?: string | Error): void => ok(value, message), { ok, strictEqual, AssertionError });

export default assert;
export { AssertionError, ok, strictEqual };

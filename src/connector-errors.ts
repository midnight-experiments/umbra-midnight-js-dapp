// A thin wrapper of a DApp Connector `ConnectedAPI` that records every connector error before rethrowing it.
//
// midnight-js wraps a wallet's refusal in its own `ProviderFailedError`, whose cause is rebuilt without the connector
// error's `code` and `reason`. The page passes midnight-js the wrapped API and reads the code and reason from the log.

import type { APIError, ConnectedAPI, KeyMaterialProvider, ProvingProvider } from "@midnightntwrk/dapp-connector-api";

import { circuitOf } from "./proving.js";

export type ConnectorFailure = {
  /** Increases by one per failure, so a caller can ask for the failures after a mark. */
  readonly seq: number;
  /** The connector method that failed; `check` and `prove` are the proving provider's. */
  readonly method: string;
  readonly code: string;
  readonly reason: string;
  readonly message: string;
};

/** A finished connector call; `circuit` for the proving provider's `check` and `prove` of a contract circuit. */
export type ConnectorCall = { readonly method: string; readonly ms: number; readonly failed: boolean; readonly circuit?: string };

/** A connector call about to be made. */
export type ConnectorStart = { readonly method: string; readonly circuit?: string };

/** A connector error: an `Error`-like value told apart by `type`, as the connector API defines it. */
export const isConnectorError = (error: unknown): error is APIError =>
  typeof error === "object" &&
  error !== null &&
  (error as { type?: unknown }).type === "DAppConnectorAPIError" &&
  typeof (error as { code?: unknown }).code === "string";

export class ConnectorErrorLog {
  readonly #failures: ConnectorFailure[] = [];
  readonly #listeners = new Set<(failure: ConnectorFailure) => void>();
  readonly #callListeners = new Set<(call: ConnectorCall) => void>();
  readonly #startListeners = new Set<(call: ConnectorStart) => void>();
  #seq = 0;

  /** The sequence number of the last failure recorded, 0 before any. */
  mark(): number {
    return this.#seq;
  }

  /** The failures recorded after `mark`, oldest first. */
  since(mark: number): ConnectorFailure[] {
    return this.#failures.filter((failure) => failure.seq > mark);
  }

  onFailure(listener: (failure: ConnectorFailure) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Every finished connector call, failed or not, with its duration: the page's step log. */
  onCall(listener: (call: ConnectorCall) => void): () => void {
    this.#callListeners.add(listener);
    return () => this.#callListeners.delete(listener);
  }

  /** Every connector call as it is made: what the page is waiting on the wallet for. */
  onStart(listener: (call: ConnectorStart) => void): () => void {
    this.#startListeners.add(listener);
    return () => this.#startListeners.delete(listener);
  }

  starting(call: ConnectorStart): void {
    for (const listener of this.#startListeners) listener(call);
  }

  called(call: ConnectorCall): void {
    for (const listener of this.#callListeners) listener(call);
  }

  record(method: string, error: unknown): void {
    if (!isConnectorError(error)) return;
    this.#seq += 1;
    const failure: ConnectorFailure = { seq: this.#seq, method, code: error.code, reason: String(error.reason), message: String(error.message) };
    this.#failures.push(failure);
    // Keeps the log bounded on a long session; the page reads only recent failures.
    if (this.#failures.length > 100) this.#failures.shift();
    for (const listener of this.#listeners) listener(failure);
  }
}

const recording =
  <A extends unknown[], R>(log: ConnectorErrorLog, method: string, call: (...args: A) => Promise<R>, circuitOfArgs?: (...args: A) => string | undefined) =>
  async (...args: A): Promise<R> => {
    const circuit = circuitOfArgs?.(...args);
    const done = (failed: boolean): void => log.called({ method, ms: performance.now() - started, failed, ...(circuit === undefined ? {} : { circuit }) });
    const started = performance.now();
    log.starting({ method, ...(circuit === undefined ? {} : { circuit }) });
    try {
      const result = await call(...args);
      done(false);
      return result;
    } catch (error) {
      log.record(method, error);
      done(true);
      throw error;
    }
  };

const recordingProvingProvider = (provider: ProvingProvider, log: ConnectorErrorLog): ProvingProvider => ({
  check: recording(
    log,
    "check",
    (preimage: Uint8Array, keyLocation: string) => provider.check(preimage, keyLocation),
    (_, keyLocation) => circuitOf(keyLocation),
  ),
  prove: recording(
    log,
    "prove",
    (preimage: Uint8Array, keyLocation: string, overwriteBindingInput?: bigint) => provider.prove(preimage, keyLocation, overwriteBindingInput),
    (_, keyLocation) => circuitOf(keyLocation),
  ),
});

/**
 * The same connection, each method recording a connector error in `log` before rethrowing it unchanged. The proving
 * provider `getProvingProvider` returns is wrapped the same way. Methods are called on the original object, so a
 * wallet's frozen or class-based `ConnectedAPI` works as before.
 */
export const recordingConnectedAPI = (api: ConnectedAPI, log: ConnectorErrorLog): ConnectedAPI => {
  const wrapped: Record<string, unknown> = {};
  for (const key in api) {
    const value = (api as unknown as Record<string, unknown>)[key];
    wrapped[key] = typeof value === "function" ? recording(log, key, (...args: unknown[]) => (value as (...a: unknown[]) => Promise<unknown>).apply(api, args)) : value;
  }
  wrapped["getProvingProvider"] = recording(log, "getProvingProvider", async (keyMaterialProvider: KeyMaterialProvider) =>
    recordingProvingProvider(await api.getProvingProvider(keyMaterialProvider), log),
  );
  return Object.freeze(wrapped) as unknown as ConnectedAPI;
};

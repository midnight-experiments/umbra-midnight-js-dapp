// Turns a failure into the lines the page shows: the error, each cause under it, and the connector errors the wallet
// raised meanwhile, with their code and reason (midnight-js's wrapper keeps neither).

import { type ConnectorFailure, isConnectorError } from "./connector-errors.js";

const line = (error: unknown): string => {
  if (isConnectorError(error)) return `${error.message} (connector error ${error.code}: ${error.reason})`;
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return `${error.name}${typeof code === "string" ? ` [${code}]` : ""}: ${error.message}`;
  }
  return String(error);
};

export const describeError = (error: unknown, failures: readonly ConnectorFailure[] = []): string[] => {
  const lines = [line(error)];
  const seen = new Set<unknown>([error]);
  let cause = error instanceof Error ? error.cause : undefined;
  while (cause !== undefined && cause !== null && !seen.has(cause)) {
    seen.add(cause);
    lines.push(`caused by ${line(cause)}`);
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  for (const failure of failures) lines.push(`wallet ${failure.method}: ${failure.code}: ${failure.reason}`);
  return lines;
};

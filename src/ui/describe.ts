// The log lines of connector calls and session events.

import type { ConnectorCall } from "../connector-errors.js";
import type { SessionEvent } from "../providers.js";

const megabytes = (bytes: number): string => (bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${bytes} bytes`);

/**
 * A finished connector call. A proof's line gives the time from the page's `prove` call to the wallet's answer, per
 * circuit; the wallet's memory is in another origin's frame, which the page cannot measure.
 */
export const describeCall = ({ method, ms, failed, circuit }: ConnectorCall): string => {
  const time = `${Math.round(ms)} ms`;
  if (method === "prove" && circuit !== undefined) {
    return `proof of ${circuit}: the wallet ${failed ? "failed" : "answered"} ${time} after the page's prove call (the wallet frame's memory is not visible to the page; the wallet reports it)`;
  }
  return `wallet ${method}${circuit === undefined ? "" : ` (${circuit})`} ${failed ? "failed" : "answered"} in ${time}`;
};

export const describeSessionEvent = (event: SessionEvent): string => {
  switch (event.kind) {
    case "submitted":
      return `transaction ${event.txId} submitted by the wallet in ${Math.round(event.ms)} ms`;
    case "finalized":
      return `transaction ${event.txHash} in block ${event.height} on UmbraDB (${event.status}), waited ${Math.round(event.ms)} ms`;
    case "key-material":
      return "error" in event
        ? `key material ${event.call}(${event.circuitId}): ${event.url} failed after ${Math.round(event.ms)} ms: ${event.error}`
        : `key material ${event.call}(${event.circuitId}): ${megabytes(event.bytes)} from ${event.url} in ${Math.round(event.ms)} ms`;
  }
};

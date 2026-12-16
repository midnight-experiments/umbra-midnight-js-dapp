// Ends the page's session when the wallet reports the connection gone. A connector wallet tells it only by failing a
// call `Disconnected` (the Umbra web client's shim does so after the wallet's page reloads or the user logs out), so
// the page watches the connector error log and drops the session at the first such failure; the user connects again.

import type { ConnectorErrorLog, ConnectorFailure } from "./connector-errors.js";

/** The text the page shows when a session ends this way. */
export const disconnectedText = (failure: ConnectorFailure): string => `disconnected by the wallet (${failure.method}: ${failure.reason}); connect again`;

/**
 * Calls `onDisconnected` once per session, at the first `Disconnected` failure recorded while `isOpen()` holds.
 * Returns the function that stops watching.
 */
export const watchDisconnection = (log: ConnectorErrorLog, isOpen: () => boolean, onDisconnected: (failure: ConnectorFailure) => void): (() => void) =>
  log.onFailure((failure) => {
    if (failure.code === "Disconnected" && isOpen()) onDisconnected(failure);
  });

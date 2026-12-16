/** Every message this provider raises starts with this text, so a dApp can tell its failures from midnight-js's. */
export const MESSAGE_PREFIX = "UmbraDB public data provider:";

/** A failure of the provider: something UmbraDB or the provider does not implement, or an answer it cannot use. */
export class UmbraDBProviderError extends Error {
  override readonly name: string = "UmbraDBProviderError";

  constructor(message: string, options?: ErrorOptions) {
    super(`${MESSAGE_PREFIX} ${message}`, options);
  }
}

/** A refusal from an UmbraDB route, with the server's own text passed through. */
export class UmbraDBRouteError extends UmbraDBProviderError {
  override readonly name: string = "UmbraDBRouteError";

  constructor(
    readonly route: string,
    readonly status: number,
    readonly code: string | undefined,
    serverMessage: string,
  ) {
    super(`${route} answered ${status}${code === undefined ? "" : ` ${code}`}: ${serverMessage}`);
  }
}

/** A plain refusal of a feature: what is missing and what to use instead. */
export const notImplemented = (what: string, instead: string): UmbraDBProviderError =>
  new UmbraDBProviderError(`${what} is not implemented; ${instead}`);

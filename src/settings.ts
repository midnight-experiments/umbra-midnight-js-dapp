// The page's settings, kept in local storage: which UmbraDB server it reads, which wallet page the connector shim
// frames, and the network. The page never takes the UmbraDB URL from the wallet, so it reads the same server whatever
// wallet is connected.

export type Settings = {
  /** The UmbraDB server's API base URL the page reads contracts and transactions from. */
  readonly umbradbUrl: string;
  /** The Umbra web client's connector page, framed by the connector shim. */
  readonly walletUrl: string;
  /** The network id passed to `connect` and used to build transactions. */
  readonly networkId: string;
};

/**
 * The defaults of a build: the addresses and the network it was given (`VITE_UMBRADB_URL`, `VITE_WALLET_URL`,
 * `VITE_NETWORK_ID`), each this machine's local one when not given.
 */
export const defaultsFrom = (env: Readonly<Record<string, unknown>>): Settings => {
  const given = (name: string, local: string): string => {
    const value = env[name];
    return typeof value === "string" && value.trim() !== "" ? value.trim() : local;
  };
  return {
    umbradbUrl: given("VITE_UMBRADB_URL", "http://127.0.0.1:10620"),
    walletUrl: given("VITE_WALLET_URL", "http://127.0.0.1:10610/connector.html"),
    networkId: given("VITE_NETWORK_ID", "preprod"),
  };
};

// Vite gives a build's variables in `import.meta.env`; a script run by Node has none.
export const DEFAULT_SETTINGS: Settings = defaultsFrom((import.meta as { env?: Record<string, unknown> }).env ?? {});

/** The part of `Storage` the page uses. */
export type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const SETTINGS_KEY = "umbra-dapp-example:settings";

const httpUrl = (name: string, value: string): string => {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (url === undefined || (url.protocol !== "http:" && url.protocol !== "https:") || url.hostname === "") {
    throw new Error(`${name} must be an http or https URL with a host, got "${value}"`);
  }
  return value;
};

/** The settings checked; throws naming the first bad field. */
export const checkSettings = (settings: Settings): Settings => {
  const networkId = settings.networkId;
  if (networkId === "" || networkId.trim() !== networkId) throw new Error("the network must be a non-empty id without spaces around it");
  return { umbradbUrl: httpUrl("The UmbraDB URL", settings.umbradbUrl.trim()), walletUrl: httpUrl("The wallet URL", settings.walletUrl.trim()), networkId };
};

/** The stored settings, each field the default when absent or unreadable. */
export const loadSettings = (store: KeyValueStore): Settings => {
  let stored: Partial<Record<keyof Settings, unknown>> = {};
  try {
    const parsed: unknown = JSON.parse(store.getItem(SETTINGS_KEY) ?? "{}");
    if (typeof parsed === "object" && parsed !== null) stored = parsed;
  } catch {
    // Unreadable settings fall back to the defaults.
  }
  const pick = (key: keyof Settings): string => {
    const value = stored[key];
    return typeof value === "string" ? value : DEFAULT_SETTINGS[key];
  };
  return { umbradbUrl: pick("umbradbUrl"), walletUrl: pick("walletUrl"), networkId: pick("networkId") };
};

export const saveSettings = (store: KeyValueStore, settings: Settings): Settings => {
  const checked = checkSettings(settings);
  store.setItem(SETTINGS_KEY, JSON.stringify(checked));
  return checked;
};

/**
 * The key of a contract address remembered for one kind of contract on one network and UmbraDB server, so a reload
 * attaches to a contract that server can find.
 */
const contractKey = (settings: Settings, contract: string): string =>
  `umbra-dapp-example:contract:${contract}:${settings.networkId}:${settings.umbradbUrl}`;

export const rememberContract = (store: KeyValueStore, settings: Settings, contract: string, address: string): void =>
  store.setItem(contractKey(settings, contract), address);

export const recallContract = (store: KeyValueStore, settings: Settings, contract: string): string | undefined =>
  store.getItem(contractKey(settings, contract)) ?? undefined;

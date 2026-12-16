// midnight-js's providers for a page with a DApp Connector wallet that reads the chain from UmbraDB:
//
//   publicDataProvider    the UmbraDB provider, on the page's own UmbraDB URL (never the wallet's indexerUri)
//   midnightProvider      the connector's submission, wrapped by keepSubmissions so the provider can follow it
//   walletProvider        the connector's balancing and shielded keys
//   proofProvider         the connector's proving provider, given the contract's key material one artifact per ask
//   zkConfigProvider      the contract's keys, ZKIR and compiler description, fetched over HTTP
//   privateStateProvider  level on IndexedDB, encrypted with the session's password, scoped by the coin public key

import { dappConnectorWalletProviders } from "@midnight-ntwrk/midnight-js-dapp-connector-proof-provider";
import { FetchZkConfigProvider } from "@midnight-ntwrk/midnight-js-fetch-zk-config-provider";
import { type LevelFactory, levelPrivateStateProvider } from "@midnight-ntwrk/midnight-js-level-private-state-provider";
import { CostModel } from "@midnight-ntwrk/midnight-js-protocol/v9";
import type {
  FinalizedTx,
  FinalizedTxRead,
  MidnightProvider,
  MidnightProviders,
  PrivateStateProvider,
  WalletProvider,
} from "@midnight-ntwrk/midnight-js-types";
import { createMidnightProviders, validatePassword } from "@midnight-ntwrk/midnight-js-utils";
import type { ConnectedAPI } from "@midnightntwrk/dapp-connector-api";

import { connectorProofProvider, type KeyMaterialEvent, pageKeyMaterial } from "./proving.js";
import { type Fetch, type UmbraDBPublicDataProvider, umbradbPublicDataProvider } from "./umbradb-provider/index.js";

/** How long a transaction the page builds stays valid. The connector takes no TTL, so the wallet's own intent may differ. */
export const TTL_SECONDS = 3600;

export type SessionConfig = {
  /** The connection, already wrapped by `recordingConnectedAPI` when the page wants connector errors recorded. */
  readonly connected: ConnectedAPI;
  readonly umbradbUrl: string;
  readonly networkId: string;
  /** Encrypts the private state store; checked against midnight-js's password rules before anything is opened. */
  readonly password: string;
  /** Defaults: the global `fetch`, IndexedDB through `level`, polls every 1,000 ms. Tests replace them. */
  readonly umbradbFetch?: Fetch;
  readonly zkFetch?: typeof fetch;
  readonly levelFactory?: LevelFactory;
  readonly pollIntervalMs?: number;
  /**
   * Told when a transaction is handed to the wallet for submission, when UmbraDB has it in a block, and when an
   * artifact is fetched for the wallet's prover.
   */
  readonly onEvent?: (event: SessionEvent) => void;
};

export type SessionEvent =
  | { readonly kind: "submitted"; readonly txId: string; readonly ms: number }
  | { readonly kind: "finalized"; readonly target: string; readonly txHash: string; readonly height: number; readonly status: string; readonly ms: number }
  | ({ readonly kind: "key-material" } & KeyMaterialEvent);

/**
 * The UmbraDB provider with its two waits reported. A proxy, not a copy: the provider's methods run on the provider
 * itself, which keeps the submissions `keepSubmissions` recorded.
 */
const observed = (umbra: UmbraDBPublicDataProvider, onEvent: (event: SessionEvent) => void): UmbraDBPublicDataProvider =>
  new Proxy(umbra, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      if (property !== "watchForTxData" && property !== "watchForDeployTxData") return (value as (...a: unknown[]) => unknown).bind(target);
      return async (subject: string, ...rest: unknown[]) => {
        const started = performance.now();
        const record = (await (value as (...a: unknown[]) => Promise<FinalizedTxRead>).call(target, subject, ...rest)) as FinalizedTxRead;
        onEvent({ kind: "finalized", target: subject, txHash: record.txHash, height: record.blockHeight, status: String(record.status), ms: performance.now() - started });
        return record;
      };
    },
  });

/**
 * What one connection shares between contracts. A contract's providers add its own key material:
 * {@link Session.providersFor} builds them once per key URL.
 */
export type Session = {
  readonly umbra: UmbraDBPublicDataProvider;
  readonly walletProvider: WalletProvider;
  readonly midnightProvider: MidnightProvider;
  readonly privateStateProvider: PrivateStateProvider;
  /** The private state store's account: the connector's `shieldedCoinPublicKey`. */
  readonly accountId: string;
  providersFor(zkBaseUrl: string): Promise<MidnightProviders>;
};

export const openSession = async (config: SessionConfig): Promise<Session> => {
  validatePassword(config.password);
  const umbra = umbradbPublicDataProvider({
    url: config.umbradbUrl,
    ...(config.umbradbFetch === undefined ? {} : { fetch: config.umbradbFetch }),
    ...(config.pollIntervalMs === undefined ? {} : { pollIntervalMs: config.pollIntervalMs }),
  });
  const { walletProvider, midnightProvider } = await dappConnectorWalletProviders(config.connected);
  const accountId = walletProvider.getCoinPublicKey();
  const password = config.password;
  const privateStateProvider = levelPrivateStateProvider({
    privateStoragePasswordProvider: () => password,
    accountId,
    ...(config.levelFactory === undefined ? {} : { levelFactory: config.levelFactory }),
  });
  const onEvent = config.onEvent;
  const keptByUmbra = umbra.keepSubmissions(midnightProvider);
  const kept: MidnightProvider =
    onEvent === undefined
      ? keptByUmbra
      : {
          supportedEras: keptByUmbra.supportedEras,
          submitTx: async (tx: FinalizedTx) => {
            const started = performance.now();
            const txId = await keptByUmbra.submitTx(tx);
            onEvent({ kind: "submitted", txId, ms: performance.now() - started });
            return txId;
          },
        };
  const publicDataProvider = onEvent === undefined ? umbra : observed(umbra, onEvent);
  const built = new Map<string, Promise<MidnightProviders>>();

  const providersFor = (zkBaseUrl: string): Promise<MidnightProviders> => {
    let providers = built.get(zkBaseUrl);
    if (providers === undefined) {
      providers = (async () => {
        // `FetchZkConfigProvider` calls its fetch as a method of itself; in a page its default is the window's own
        // `fetch`, which then throws "Illegal invocation". A wrapper calls it unbound.
        const zkFetch = config.zkFetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
        const zkConfigProvider = new FetchZkConfigProvider(zkBaseUrl, { fetchFunc: zkFetch });
        const keyMaterial = pageKeyMaterial(zkConfigProvider, zkBaseUrl, onEvent === undefined ? undefined : (event) => onEvent({ kind: "key-material", ...event }));
        const proofProvider = await connectorProofProvider(
          (kmp) => config.connected.getProvingProvider(kmp),
          keyMaterial,
          CostModel.initialCostModel(),
        );
        return createMidnightProviders({
          publicDataProvider,
          midnightProvider: kept,
          walletProvider,
          proofProvider,
          zkConfigProvider,
          privateStateProvider,
          config: { networkId: config.networkId, ttlSeconds: TTL_SECONDS },
        });
      })();
      // A failed build is not kept, so the next attempt asks the wallet again.
      providers.catch(() => built.delete(zkBaseUrl));
      built.set(zkBaseUrl, providers);
    }
    return providers;
  };

  return { umbra, walletProvider, midnightProvider: kept, privateStateProvider, accountId, providersFor };
};

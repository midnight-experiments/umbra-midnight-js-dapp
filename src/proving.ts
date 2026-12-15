// The page's side of proving with a connector wallet: the key material the wallet asks for, and the proof provider
// midnight-js proves transactions with.
//
// midnight-js's own `dappConnectorProofProvider` answers each wallet ask (`getZKIR`, `getProverKey`, `getVerifierKey`)
// by fetching all three artifacts of the circuit, and answers the ledger's `lookupKey` the same way: a proof costs five
// downloads of its prover key, up to three of them alive at once. A large prover key (the CFT's `publishMetadata` is
// 180.4 MB) must cross once. Here each ask fetches only the artifact asked for and keeps no artifact bytes: the
// `Uint8Array` handed over is a view of the one `ArrayBuffer` the fetch produced, released once the shim has copied it
// to the wallet. Only each circuit's verifier key (about 2 KB) is kept, to check key locations and for `lookupKey`.

import type { KeyMaterialProvider, ProvingProvider as WalletProvingProvider } from "@midnightntwrk/dapp-connector-api";
import { InvalidArgumentError } from "@midnight-ntwrk/midnight-js-protocol/errors";
import { type CostModel, Transaction } from "@midnight-ntwrk/midnight-js-protocol/v9";
import { hashVerifierKey, parseContractKeyLocation } from "@midnight-ntwrk/midnight-js-protocol/v9/compact-js";
import { createProofProviderFromHandlers, type ProofProvider } from "@midnight-ntwrk/midnight-js-types";

/** The artifacts of a contract, by circuit: what `FetchZkConfigProvider` serves. */
export type ArtifactSource = {
  getProverKey(circuitId: string): Promise<Uint8Array>;
  getVerifierKey(circuitId: string): Promise<Uint8Array>;
  getZKIR(circuitId: string): Promise<Uint8Array>;
};

export type KeyMaterialCall = "getZKIR" | "getProverKey" | "getVerifierKey";

/** One artifact fetched for the wallet, or the failure of that fetch. */
export type KeyMaterialEvent = {
  readonly call: KeyMaterialCall;
  readonly circuitId: string;
  readonly url: string;
  readonly ms: number;
} & ({ readonly bytes: number } | { readonly error: string });

const ARTIFACT_PATH: Record<KeyMaterialCall, (circuitId: string) => string> = {
  getProverKey: (c) => `keys/${encodeURIComponent(c)}.prover`,
  getVerifierKey: (c) => `keys/${encodeURIComponent(c)}.verifier`,
  getZKIR: (c) => `zkir/${encodeURIComponent(c)}.bzkir`,
};

const SOURCE_CALL: Record<KeyMaterialCall, keyof ArtifactSource> = { getProverKey: "getProverKey", getVerifierKey: "getVerifierKey", getZKIR: "getZKIR" };

/** The circuit a contract key location names, or `undefined` for a location that is not a contract's. */
export const circuitOf = (keyLocation: string): string | undefined => parseContractKeyLocation(keyLocation)?.circuitId;

export type PageKeyMaterial = {
  /** What the wallet is given: each call fetches one artifact. */
  readonly forWallet: KeyMaterialProvider;
  /**
   * The ledger's `lookupKey`: while proving a call it reads only the verifier key (to pick the proof's version) and
   * copies whatever it is given into its own memory, which never shrinks; so the prover key and ZKIR are given empty.
   */
  lookupKey(keyLocation: string): Promise<{ proverKey: Uint8Array; verifierKey: Uint8Array; ir: Uint8Array }>;
};

/**
 * The key material of one contract's artifacts, served from `baseUrl` by `source`. A key location must name a circuit
 * of the source whose verifier key hashes to the location's: a contract deployed from another build is refused.
 */
export const pageKeyMaterial = (source: ArtifactSource, baseUrl: string, onEvent?: (event: KeyMaterialEvent) => void): PageKeyMaterial => {
  const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const verifierKeys = new Map<string, Promise<Uint8Array>>();

  const fetchArtifact = async (call: KeyMaterialCall, circuitId: string): Promise<Uint8Array> => {
    const url = new URL(ARTIFACT_PATH[call](circuitId), base).href;
    const started = performance.now();
    try {
      const bytes = await source[SOURCE_CALL[call]](circuitId);
      onEvent?.({ call, circuitId, url, ms: performance.now() - started, bytes: bytes.byteLength });
      return bytes;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      onEvent?.({ call, circuitId, url, ms: performance.now() - started, error: reason });
      throw new Error(`the page could not fetch ${url} for ${call}(${circuitId}): ${reason}`, { cause: error });
    }
  };

  const verifierKey = (circuitId: string): Promise<Uint8Array> => {
    let key = verifierKeys.get(circuitId);
    if (key === undefined) {
      key = fetchArtifact("getVerifierKey", circuitId);
      // A failed fetch is not kept, so the next ask fetches again.
      key.catch(() => verifierKeys.delete(circuitId));
      verifierKeys.set(circuitId, key);
    }
    return key;
  };

  /** The circuit of a contract key location, after checking the location's verifier key hash against the source's. */
  const circuitFor = async (keyLocation: string): Promise<string> => {
    const location = parseContractKeyLocation(keyLocation);
    if (location === undefined) throw new InvalidArgumentError(`'${keyLocation}' is not a contract key location`);
    const served = hashVerifierKey(await verifierKey(location.circuitId));
    if (served !== location.verifierKeyHash) {
      throw new InvalidArgumentError(
        `the verifier key of ${location.circuitId} at ${new URL(ARTIFACT_PATH.getVerifierKey(location.circuitId), base).href} hashes to ${served}, ` +
          `but the transaction's key location names ${location.verifierKeyHash}: the page serves another build of the contract`,
      );
    }
    return location.circuitId;
  };

  return {
    forWallet: {
      getZKIR: async (keyLocation) => fetchArtifact("getZKIR", await circuitFor(keyLocation)),
      getProverKey: async (keyLocation) => fetchArtifact("getProverKey", await circuitFor(keyLocation)),
      getVerifierKey: async (keyLocation) => verifierKey(await circuitFor(keyLocation)),
    },
    lookupKey: async (keyLocation) => ({ proverKey: new Uint8Array(0), verifierKey: await verifierKey(await circuitFor(keyLocation)), ir: new Uint8Array(0) }),
  };
};

/**
 * A ledger 9 `ProofProvider` that proves through the wallet's proving provider, with `keyMaterial` for the wallet's
 * asks and the ledger's lookups. Ledger 8 transactions are not served.
 */
export const connectorProofProvider = async (
  getProvingProvider: (keyMaterialProvider: KeyMaterialProvider) => Promise<WalletProvingProvider>,
  keyMaterial: PageKeyMaterial,
  costModel: CostModel,
): Promise<ProofProvider> => {
  const wallet = await getProvingProvider(keyMaterial.forWallet);
  const proving = {
    check: (preimage: Uint8Array, keyLocation: string) => wallet.check(preimage, keyLocation),
    prove: (preimage: Uint8Array, keyLocation: string, overwriteBindingInput?: bigint) => wallet.prove(preimage, keyLocation, overwriteBindingInput),
    lookupKey: (keyLocation: string) => keyMaterial.lookupKey(keyLocation),
  };
  return createProofProviderFromHandlers({
    v8: undefined,
    v9: (tx, config) => {
      if (config?.timeout !== undefined) throw new InvalidArgumentError("proveTxConfig.timeout is not supported: the wallet proving API takes no timeout");
      return tx.deserialize({ v9: Transaction }).prove(proving, costModel);
    },
  });
};

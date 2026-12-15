// The DApp Connector wallets a page can use: every entry of `window.midnight` that implements API 4.x. Any wallet that
// injects itself there is listed, the connector shim's entry among them.

import type { InitialAPI } from "@midnightntwrk/dapp-connector-api";

export type WalletEntry = {
  /** The wallet's key in `window.midnight`. */
  readonly key: string;
  readonly name: string;
  /** An image URL; a data URL for wallets that load nothing from their own origin to be listed. */
  readonly icon: string;
  readonly rdns: string;
  readonly apiVersion: string;
  readonly api: InitialAPI;
};

const text = (value: unknown, fallback: string): string => (typeof value === "string" && value !== "" ? value : fallback);

/** The wallets under `midnight` whose `apiVersion` starts with "4." and that can `connect`, in key order. */
export const listWallets = (midnight: unknown): WalletEntry[] => {
  if (typeof midnight !== "object" || midnight === null) return [];
  const wallets: WalletEntry[] = [];
  for (const [key, value] of Object.entries(midnight)) {
    if (typeof value !== "object" || value === null) continue;
    const candidate = value as Partial<Record<keyof InitialAPI, unknown>>;
    if (typeof candidate.apiVersion !== "string" || !candidate.apiVersion.startsWith("4.")) continue;
    if (typeof candidate.connect !== "function") continue;
    wallets.push({
      key,
      name: text(candidate.name, key),
      icon: text(candidate.icon, ""),
      rdns: text(candidate.rdns, ""),
      apiVersion: candidate.apiVersion,
      api: value as InitialAPI,
    });
  }
  return wallets;
};

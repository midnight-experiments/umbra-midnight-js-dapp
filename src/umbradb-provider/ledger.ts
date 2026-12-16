// The ledger copy midnight-js itself loads, so transactions and states the provider reads are objects of the same
// WebAssembly instance as the dApp's.
export {
  addressFromKey,
  ContractDeploy,
  ContractState,
  Transaction,
  ZswapChainState,
} from "@midnight-ntwrk/midnight-js-protocol/v9";
export type { Intent, UnshieldedOffer } from "@midnight-ntwrk/midnight-js-protocol/v9";

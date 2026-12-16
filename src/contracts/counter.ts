// The counter of midnight-js's test kit: ledger `round`, circuits `increment`, `decrement(amount)` and `reset`, each
// also calling the witness `privateIncrement`, which counts the calls in the private state.

import { deployContract, findDeployedContract } from "@midnight-ntwrk/midnight-js-contracts";
import { CompiledContract } from "@midnight-ntwrk/midnight-js-protocol/v9/compact-js";
// The Compact runtime's own `ContractState`: the generated `ledger()` reads states of its WebAssembly instance, not
// the ledger's.
import { ContractState, type WitnessContext } from "@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime";
import type { MidnightProviders, PublicDataProvider } from "@midnight-ntwrk/midnight-js-types";

import { Contract, type Ledger, ledger } from "../../contracts/counter/managed/contract/index.js";

export type CounterPrivateState = { readonly privateCounter: number };

export const COUNTER_PRIVATE_STATE_ID = "counter";
export const INITIAL_PRIVATE_STATE: CounterPrivateState = { privateCounter: 0 };

/** Where the page serves the counter's compiler output (keys, ZKIR, manifest), relative to its origin. */
export const COUNTER_ZK_PATH = "/zk/counter/";

const witnesses = {
  privateIncrement: ({ privateState }: WitnessContext<Ledger, CounterPrivateState>): [CounterPrivateState, []] => [
    { privateCounter: privateState.privateCounter + 1 },
    [],
  ],
};

/**
 * The compiled counter. The asset path is required by the type but not read in a page: midnight-js takes the keys and
 * ZKIR from the zk config provider.
 */
export const compiledCounter = CompiledContract.make<Contract<CounterPrivateState>>("Counter", Contract<CounterPrivateState>).pipe(
  CompiledContract.withWitnesses(witnesses),
  CompiledContract.withCompiledFileAssets(COUNTER_ZK_PATH),
);

type CounterProviders = MidnightProviders<"increment" | "decrement" | "reset", typeof COUNTER_PRIVATE_STATE_ID, CounterPrivateState>;

export const deployCounter = (providers: MidnightProviders) =>
  deployContract(providers as CounterProviders, {
    compiledContract: compiledCounter,
    privateStateId: COUNTER_PRIVATE_STATE_ID,
    initialPrivateState: INITIAL_PRIVATE_STATE,
  });

/**
 * Attaches to a deployed counter. A private state the store already holds for it is kept (midnight-js would overwrite
 * it with an `initialPrivateState`); without one, the counter starts at the initial private state.
 */
export const attachCounter = async (providers: MidnightProviders, contractAddress: string) => {
  const counterProviders = providers as CounterProviders;
  const held = await counterProviders.privateStateProvider.forContract(contractAddress).get(COUNTER_PRIVATE_STATE_ID);
  const base = { compiledContract: compiledCounter, contractAddress, privateStateId: COUNTER_PRIVATE_STATE_ID };
  return held === null
    ? findDeployedContract(counterProviders, { ...base, initialPrivateState: INITIAL_PRIVATE_STATE })
    : findDeployedContract(counterProviders, base);
};

export type CounterHandle = Awaited<ReturnType<typeof deployCounter>> | Awaited<ReturnType<typeof attachCounter>>;

/** `round` as the public data provider reads it now, or `undefined` when it finds no such contract. */
export const readRound = async (publicDataProvider: PublicDataProvider, contractAddress: string): Promise<bigint | undefined> => {
  const read = await publicDataProvider.queryContractState(contractAddress);
  if (read === null) return undefined;
  return ledger(read.contractState.deserialize({ v9: ContractState }).data).round;
};

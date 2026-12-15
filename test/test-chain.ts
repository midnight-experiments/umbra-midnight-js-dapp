// Plays the chain for the stand-in wallet: each submitted transaction is put in a new block of the UmbraDB stand-in,
// with the contract states it leaves. A deploy stores its initial state and deploy row; a call runs its transcripts
// on the contract's current state, as a node would.

import { ContractCall, ContractDeploy, ContractState, CostModel, QueryContext } from "@midnight-ntwrk/midnight-js-protocol/v9";

import type { MockUmbraDB } from "./mock-umbradb.js";
import type { FinalTransaction } from "./stand-in-wallet.js";

const wire = (hex: string): string => `0x${hex}`;

export class TestChain {
  readonly submitted: FinalTransaction[] = [];
  /** Submitted and not in a block yet: with `autoCommit` off, until {@link commit}. */
  readonly pending: FinalTransaction[] = [];
  #waiters: (() => void)[] = [];

  constructor(
    readonly db: MockUmbraDB,
    /** On: each submission is in a block before `submitTransaction` returns. */
    public autoCommit = true,
  ) {}

  /** Resolves at the next submission. */
  nextSubmission(): Promise<void> {
    return new Promise((resolve) => this.#waiters.push(resolve));
  }

  /** Puts every pending transaction in its own new block. */
  commit(): void {
    for (const tx of this.pending.splice(0)) this.#include(tx);
  }

  /** The contract state the stand-in holds for `address` now. */
  stateOf(address: string): ContractState | undefined {
    const rows = this.db.states.get(wire(address));
    const last = rows?.at(-1);
    return last === undefined ? undefined : ContractState.deserialize(Uint8Array.from(Buffer.from(last.bytes.slice(2), "hex")));
  }

  readonly submit = (tx: FinalTransaction): void => {
    this.submitted.push(tx);
    this.pending.push(tx);
    if (this.autoCommit) this.commit();
    for (const wake of this.#waiters.splice(0)) wake();
  };

  #include(tx: FinalTransaction): void {
    const height = this.db.mine();
    const hash = wire(tx.transactionHash());
    this.db.addTransaction({ hash, height, txIndex: 0, outcome: "success", segments: null });
    for (const intent of tx.intents?.values() ?? []) {
      for (const action of intent.actions) {
        if (action instanceof ContractDeploy) {
          this.db.setState(wire(action.address), height, action.initialState.serialize());
          this.db.addDeploy(wire(action.address), { height, txIndex: 0, txHash: hash, outcome: "success" });
        } else if (action instanceof ContractCall) {
          const state = this.stateOf(action.address);
          if (state === undefined) throw new Error(`a call to ${action.address}, which the chain does not hold`);
          let context = new QueryContext(state.data, action.address);
          for (const transcript of [action.guaranteedTranscript, action.fallibleTranscript]) {
            if (transcript !== undefined) context = context.runTranscript(transcript, CostModel.initialCostModel());
          }
          state.data = context.state;
          this.db.setState(wire(action.address), height, state.serialize());
        }
      }
    }
  }
}

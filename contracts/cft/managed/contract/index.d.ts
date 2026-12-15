import type * as __compactRuntime from '@midnight-ntwrk/compact-runtime';

export type CFT_EscrowEntry = { spenderCt: ElGamal_Ciphertext;
                                ownerCt: ElGamal_Ciphertext;
                                ownerMemo: { ephemeralPk: __compactRuntime.JubjubPoint,
                                             ct: bigint
                                           }
                              };

export type ElGamal_Ciphertext = { c1: __compactRuntime.JubjubPoint;
                                   c2: __compactRuntime.JubjubPoint
                                 };

export type Witnesses<PS> = {
  wit_ConfidentialTokenSK(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
  wit_ConfidentialTokenEK(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
  wit_PlaintextBalance(context: __compactRuntime.WitnessContext<Ledger, PS>,
                       ct_0: ElGamal_Ciphertext): [PS, bigint];
  wit_RandomnessSeed(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
  wit_MinterSK(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
}

export type ImpureCircuits<PS> = {
  register(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  mint(context: __compactRuntime.CircuitContext<PS>,
       account_0: Uint8Array,
       value_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
  publishMetadata(context: __compactRuntime.CircuitContext<PS>,
                  payload_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, []>>;
  transfer(context: __compactRuntime.CircuitContext<PS>,
           to_0: Uint8Array,
           value_0: bigint): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  sweep(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  clearMemos(context: __compactRuntime.CircuitContext<PS>,
             expectedEpoch_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
}

export type ProvableCircuits<PS> = {
  register(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  mint(context: __compactRuntime.CircuitContext<PS>,
       account_0: Uint8Array,
       value_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
  publishMetadata(context: __compactRuntime.CircuitContext<PS>,
                  payload_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, []>>;
  transfer(context: __compactRuntime.CircuitContext<PS>,
           to_0: Uint8Array,
           value_0: bigint): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  sweep(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  clearMemos(context: __compactRuntime.CircuitContext<PS>,
             expectedEpoch_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
}

export type PureCircuits = {
}

export type Circuits<PS> = {
  register(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  mint(context: __compactRuntime.CircuitContext<PS>,
       account_0: Uint8Array,
       value_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
  publishMetadata(context: __compactRuntime.CircuitContext<PS>,
                  payload_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, []>>;
  transfer(context: __compactRuntime.CircuitContext<PS>,
           to_0: Uint8Array,
           value_0: bigint): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  sweep(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  clearMemos(context: __compactRuntime.CircuitContext<PS>,
             expectedEpoch_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
}

export type Ledger = {
  CFT__balances: {
    isEmpty(): boolean;
    size(): bigint;
    member(key_0: Uint8Array): boolean;
    lookup(key_0: Uint8Array): ElGamal_Ciphertext;
    [Symbol.iterator](): Iterator<[Uint8Array, ElGamal_Ciphertext]>
  };
  CFT__pending: {
    isEmpty(): boolean;
    size(): bigint;
    member(key_0: Uint8Array): boolean;
    lookup(key_0: Uint8Array): ElGamal_Ciphertext;
    [Symbol.iterator](): Iterator<[Uint8Array, ElGamal_Ciphertext]>
  };
  CFT__encryptionKeys: {
    isEmpty(): boolean;
    size(): bigint;
    member(key_0: Uint8Array): boolean;
    lookup(key_0: Uint8Array): __compactRuntime.JubjubPoint;
    [Symbol.iterator](): Iterator<[Uint8Array, __compactRuntime.JubjubPoint]>
  };
  CFT__memos: {
    isEmpty(): boolean;
    size(): bigint;
    member(key_0: Uint8Array): boolean;
    lookup(key_0: Uint8Array): {
      isEmpty(): boolean;
      length(): bigint;
      head(): { is_some: boolean,
                value: { ephemeralPk: __compactRuntime.JubjubPoint, ct: bigint }
              };
      [Symbol.iterator](): Iterator<{ ephemeralPk: __compactRuntime.JubjubPoint, ct: bigint }>
    }
  };
  CFT__escrow: {
    isEmpty(): boolean;
    size(): bigint;
    member(key_0: Uint8Array): boolean;
    lookup(key_0: Uint8Array): {
      isEmpty(): boolean;
      size(): bigint;
      member(key_1: Uint8Array): boolean;
      lookup(key_1: Uint8Array): CFT_EscrowEntry;
      [Symbol.iterator](): Iterator<[Uint8Array, CFT_EscrowEntry]>
    }
  };
  CFT__creditEpochs: {
    isEmpty(): boolean;
    size(): bigint;
    member(key_0: Uint8Array): boolean;
    lookup(key_0: Uint8Array): { read(): bigint }
  };
  readonly CFT__name: string;
  readonly CFT__symbol: string;
  readonly CFT__decimals: bigint;
  readonly minter: Uint8Array;
}

export declare class Contract<PS = any, W extends Witnesses<PS> = Witnesses<PS>> {
  witnesses: W;
  circuits: Circuits<PS>;
  impureCircuits: ImpureCircuits<PS>;
  provableCircuits: ProvableCircuits<PS>;
  constructor(witnesses: W);
  initialState(context: __compactRuntime.ConstructorContext<PS>,
               name__0: string,
               symbol__0: string,
               decimals__0: bigint,
               minter__0: Uint8Array): Promise<__compactRuntime.ConstructorResult<PS>>;
}

export declare function ledger(state: __compactRuntime.StateValue | __compactRuntime.ChargedState): Ledger;
export declare const pureCircuits: PureCircuits;
export declare const expectedVk: Record<string, string>;
export declare const circuitSignatures: __compactRuntime.CircuitSignatures;
export declare const declaredInterfaces: __compactRuntime.DeclaredInterfaces;

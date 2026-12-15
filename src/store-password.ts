// The private state store's password. The page asks for none.
//
// midnight-js's private state store (level, on IndexedDB) cannot be opened without a password, and refuses one under
// its strength rules (16 characters, three character classes, no 4 identical in a row, no run like 1234). This
// example gives it one fixed password that passes them. It is public, so the store is not protected: anyone with this
// browser profile can read the contracts' private states (the CFT accounts' secrets). A dApp that keeps real secrets
// asks its user for a password, or takes a key from the wallet.

export const STORE_PASSWORD = "Umbra-dApp-example:public-store-key-7";

// Runs the UmbraDB public data provider against a real server, read-only: every request is a GET, and nothing is
// submitted. Prints one JSON report of what each read gave and every request sent; exits non-zero when a read fails
// in a way it should not.
//
//   npm run provider:smoke -- <UmbraDB URL> <contract address>
//
// The contract must have been deployed under ledger 9 (the state route refuses a state recorded under ledger 8), have
// a deploy record, and hold at least six events the server decodes: the script reads two pages of three.

import { ContractState, LedgerParameters } from "@midnight-ntwrk/midnight-js-protocol/v9";

import { UmbraDBProviderError, umbradbPublicDataProvider } from "../src/umbradb-provider/index.js";

const [url, addressArg] = process.argv.slice(2);
if (url === undefined || addressArg === undefined || !/^(0x)?[0-9a-f]{64}$/.test(addressArg)) {
  console.error("usage: npm run provider:smoke -- <UmbraDB URL> <contract address: 64 lowercase hex digits>");
  process.exit(2);
}
const address = addressArg.replace(/^0x/, "");

const requests: string[] = [];
const fetchLogged = async (input: string, init?: RequestInit): Promise<Response> => {
  if ((init?.method ?? "GET") !== "GET") throw new Error(`the smoke check sends GET requests only, not ${init?.method}`);
  const response = await fetch(input, init);
  const target = new URL(input);
  requests.push(`${response.status} ${target.pathname}${target.search.length > 120 ? `${target.search.slice(0, 120)}…` : target.search}`);
  return response;
};

const provider = umbradbPublicDataProvider({ url, fetch: fetchLogged, pageSize: 3 });
const report: { checks: { name: string; pass: boolean; detail?: unknown }[]; requests: string[] } = { checks: [], requests };
const check = async (name: string, run: () => Promise<{ pass: boolean; detail?: unknown }>): Promise<void> => {
  try {
    report.checks.push({ name, ...(await run()) });
  } catch (error) {
    report.checks.push({ name, pass: false, detail: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
  }
};
const json = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

let headHeight = 0;
await check("queryLatestProtocolVersion", async () => {
  const version = await provider.queryLatestProtocolVersion();
  return { pass: Number.isInteger(version), detail: version };
});
await check("queryBlock() (the head)", async () => {
  const head = await provider.queryBlock();
  headHeight = head?.height ?? 0;
  return { pass: head !== null && /^[0-9a-f]{64}$/.test(head.hash), detail: head };
});
await check("queryBlock by height, then by the hash it gave", async () => {
  const byHeight = await provider.queryBlock({ type: "blockHeight", blockHeight: headHeight - 5 });
  const byHash = byHeight === null ? null : await provider.queryBlock({ type: "blockHash", blockHash: byHeight.hash });
  return { pass: byHeight !== null && JSON.stringify(byHeight) === JSON.stringify(byHash), detail: { byHeight, byHash } };
});

const stateDetail = (read: Awaited<ReturnType<typeof provider.queryContractState>>) => {
  if (read === null) return null;
  const state = read.contractState.deserialize({ v9: ContractState });
  const parameters = read.ledgerParameters.deserialize({ v9: LedgerParameters });
  return { protocolVersion: read.protocolVersion, era: read.contractState.era, operations: state.operations().map(String), parametersBytes: parameters.serialize().length };
};
await check("queryContractState (latest), deserialized with the ledger", async () => {
  const detail = stateDetail(await provider.queryContractState(address));
  return { pass: detail !== null && detail.operations.length > 0, detail };
});

let deployHeight = 0;
await check("queryDeployContractState", async () => {
  const read = await provider.queryDeployContractState(address);
  const deployRequest = requests.findLast((r) => r.includes("/contracts/deploy"));
  return { pass: read !== null, detail: { protocolVersion: read?.protocolVersion, era: read?.contractState.era, deployRequest } };
});
await check("watchForDeployTxData (the deploy's record from the deploy and transaction routes)", async () => {
  const record = await provider.watchForDeployTxData(address, { maxWaitMs: 10_000 });
  deployHeight = record.blockHeight;
  return { pass: record.tx === undefined && /^[0-9a-f]{64}$/.test(record.txHash), detail: json({ txHash: record.txHash, blockHeight: record.blockHeight, status: record.status, segmentStatusMap: record.segmentStatusMap }) };
});
await check("queryContractState at the deploy's height", async () => {
  const detail = stateDetail(await provider.queryContractState(address, { type: "blockHeight", blockHeight: deployHeight }));
  return { pass: detail !== null, detail };
});

let firstIds: number[] = [];
await check("queryContractEvents, two pages of 3 walked by the route's cursor", async () => {
  const before = requests.length;
  const first = await provider.queryContractEvents({ contractAddress: address }, { limit: 3, offset: 0 });
  const second = await provider.queryContractEvents({ contractAddress: address }, { limit: 3, offset: 3 });
  firstIds = [...first, ...second].map((e) => e.id);
  const sent = requests.slice(before);
  const ordered = firstIds.every((id, i) => i === 0 || id > (firstIds[i - 1] as number));
  return {
    pass: first.length === 3 && second.length === 3 && sent.length === 2 && sent[1]?.includes("cursor=") === true && ordered,
    detail: { sent, events: [...first, ...second].map((e) => ({ id: e.id, eventType: e.eventType, protocolVersion: e.protocolVersion, payloadVersion: e.payloadVersion })) },
  };
});

await check("queryContractEvents by transactionHash", async () => {
  // The events route names each event's transaction; the provider gives midnight-js's event shape, which has no hash.
  const page = (await (await fetchLogged(`${url.replace(/\/+$/, "")}/contracts/events?address=0x${address}&limit=1`)).json()) as { events: { txHash: string; height: string }[] };
  const txHash = page.events[0]?.txHash.slice(2);
  if (txHash === undefined) return { pass: false, detail: "the contract has no event" };
  const events = await provider.queryContractEvents({ contractAddress: address, transactionHash: txHash });
  return { pass: events.length > 0 && events[0]?.id === firstIds[0], detail: { txHash, ids: events.map((e) => e.id), height: page.events[0]?.height } };
});

await check("refusal: a contract that does not exist", async () => {
  const read = await provider.queryContractState("00".repeat(31) + "01");
  return { pass: read === null, detail: read === null ? "null (contract-not-found)" : "a state" };
});
await check("refusal: a block above the head", async () => {
  const block = await provider.queryBlock({ type: "blockHeight", blockHeight: headHeight + 1_000_000 });
  return { pass: block === null, detail: block === null ? "null (height-ahead)" : block };
});
await check("refusal: an events range whose start is above its end", async () => {
  try {
    await provider.queryContractEvents({ contractAddress: address, fromBlock: 10, toBlock: 9 });
    return { pass: false, detail: "no refusal" };
  } catch (error) {
    return { pass: error instanceof UmbraDBProviderError && /400 empty-range/.test(error.message), detail: (error as Error).message };
  }
});
await check("refusal: a state height above the head, as the route answers it", async () => {
  const response = await fetchLogged(`${url.replace(/\/+$/, "")}/contracts/state?address=0x${address}&height=${headHeight + 1_000_000}`);
  const body = (await response.json()) as { error?: { code?: string; message?: string } };
  return { pass: response.status === 400 && body.error?.code === "height-ahead", detail: { status: response.status, body } };
});

console.log(JSON.stringify(report, null, 2));
const failed = report.checks.filter((c) => !c.pass);
if (failed.length > 0) {
  console.error(`provider:smoke: ${failed.length} of ${report.checks.length} checks failed`);
  process.exit(1);
}
console.error(`provider:smoke: all ${report.checks.length} checks passed`);

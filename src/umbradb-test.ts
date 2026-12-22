// The Settings panel's "Test": whether the UmbraDB URL in the field answers this page, and with the two modules the
// page reads. It asks for the head (mod-chain) and for the events of a contract address no contract has
// (mod-contracts, which answers an empty list; a 200, so the browser's console stays clean). Plain GETs from the page's origin, so a server that is up
// but does not allow this origin (CORS) also shows as not reached: a browser does not tell the two apart.

export type UmbradbTest = {
  readonly reached: boolean;
  /** One line for the page. */
  readonly text: string;
  /** The head's height, when the server answered as UmbraDB with mod-chain. */
  readonly height?: number;
  readonly details: readonly string[];
};

type Fetch = (url: string, init: { signal: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;

const NO_CONTRACT = `0x${"00".repeat(32)}`;
const TIMEOUT_MS = 5000;

const record = (value: unknown): Record<string, unknown> | undefined => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined);
const errorCode = (body: unknown): string | undefined => {
  const code = record(record(body)?.["error"])?.["code"];
  return typeof code === "string" ? code : undefined;
};

const get = async (fetcher: Fetch, url: string): Promise<{ status: number; body: unknown } | { failure: string }> => {
  try {
    const answer = await fetcher(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    return { status: answer.status, body: await answer.json().catch(() => undefined) };
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    return { failure: name === "TimeoutError" || name === "AbortError" ? `no answer in ${TIMEOUT_MS / 1000} s` : "no answer: the server is down, the address is wrong, or it does not allow this page's origin" };
  }
};

export const testUmbradb = async (typedUrl: string, fetcher: Fetch = (url, init) => fetch(url, init), now: () => number = () => performance.now()): Promise<UmbradbTest> => {
  const typed = typedUrl.trim();
  const parsed = URL.canParse(typed) ? new URL(typed) : undefined;
  if (parsed === undefined || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    return { reached: false, text: "Not reached: the UmbraDB URL must be an http or https URL.", details: [] };
  }
  const base = typed.replace(/\/+$/, "");
  const started = now();
  const head = await get(fetcher, `${base}/chain/head`);
  const ms = Math.round(now() - started);
  if ("failure" in head) return { reached: false, text: `Not reached: ${head.failure}.`, details: [`GET ${base}/chain/head`] };
  const body = record(head.body);
  const height = body?.["height"];
  if (head.status !== 200 || typeof height !== "string") {
    const code = errorCode(head.body);
    return {
      reached: false,
      text: `A server answered, but not as UmbraDB with mod-chain: status ${head.status}${code === undefined ? "" : `, ${code}`}.`,
      details: [`GET ${base}/chain/head`],
    };
  }
  const state = await get(fetcher, `${base}/contracts/events?address=${NO_CONTRACT}&limit=1`);
  const contracts = "failure" in state ? false : state.status === 200 && Array.isArray(record(state.body)?.["events"]);
  const at = `block ${Number(height).toLocaleString("en-US")}${typeof body?.["blockTime"] === "string" ? ` of ${body["blockTime"]}` : ""}, protocol ${String(body?.["protocolVersion"])}`;
  if (!contracts) {
    const why = "failure" in state ? state.failure : `status ${state.status}${errorCode(state.body) === undefined ? "" : `, ${errorCode(state.body)}`}`;
    return { reached: false, text: `UmbraDB answered in ${ms} ms (${at}), but mod-contracts did not: ${why}.`, height: Number(height), details: [`GET ${base}/contracts/events`] };
  }
  return { reached: true, text: `Reached in ${ms} ms: ${at}; mod-chain and mod-contracts answer.`, height: Number(height), details: [] };
};

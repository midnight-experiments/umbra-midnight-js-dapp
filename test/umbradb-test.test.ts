import { describe, expect, it } from "vitest";

import { testUmbradb } from "../src/umbradb-test.js";

const answer = (status: number, body: unknown) => ({ status, json: async () => body });
const HEAD = { height: "3851907", hash: "0xb0", blockTime: "2026-12-15T11:20:00Z", protocolVersion: 2001300 };
const NO_EVENTS = { height: "3851907", hash: "0xb0", events: [], nextCursor: null, unresolvedSites: 0 };

describe("testUmbradb", () => {
  it("reports the head and both modules", async () => {
    const asked: string[] = [];
    const result = await testUmbradb("http://127.0.0.1:10620/", async (url) => {
      asked.push(url);
      return url.includes("/mod-chain/") ? answer(200, HEAD) : answer(200, NO_EVENTS);
    });
    expect(result.reached).toBe(true);
    expect(result.text).toContain("block 3,851,907");
    expect(result.text).toContain("protocol 2001300");
    expect(asked).toEqual(["http://127.0.0.1:10620/mod-chain/v1/head", `http://127.0.0.1:10620/mod-contracts/v1/events?address=0x${"00".repeat(32)}&limit=1`]);
  });

  it("says so when nothing answers", async () => {
    const result = await testUmbradb("http://127.0.0.1:1", async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(result.reached).toBe(false);
    expect(result.text).toMatch(/^Not reached: no answer/);
  });

  it("says so when the answer is not UmbraDB's", async () => {
    const result = await testUmbradb("http://example.test", async () => answer(404, undefined));
    expect(result.reached).toBe(false);
    expect(result.text).toContain("not as UmbraDB with mod-chain: status 404");
  });

  it("says so when mod-contracts is missing", async () => {
    const result = await testUmbradb("http://127.0.0.1:10620", async (url) => (url.includes("/mod-chain/") ? answer(200, HEAD) : answer(404, { error: { code: "not-found" } })));
    expect(result.reached).toBe(false);
    expect(result.text).toContain("mod-contracts did not: status 404, not-found");
  });

  it("refuses a text that is no http URL without asking anything", async () => {
    const result = await testUmbradb("ftp://x", async () => {
      throw new Error("asked");
    });
    expect(result.text).toContain("must be an http or https URL");
  });
});

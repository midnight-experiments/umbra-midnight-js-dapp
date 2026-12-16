// An in-process stand-in for an UmbraDB server's chain and contract routes, built from the request and answer
// examples of their specifications. It is a `fetch`: no socket, no network. Every request is recorded.

import type { Fetch } from "../src/umbradb-provider/index.js";

export const V9 = 2_001_100;

export type Outcome = "success" | "partial" | "failure";
export type Segments = { segment: number; success: boolean }[] | null;

type Block = { height: number; hash: string; time: string; protocolVersion: number };
type Tx = { hash: string; height: number; txIndex: number; outcome: Outcome; segments: Segments };
type StateRow = { height: number; bytes: string };
type Deploy = { height: number; txIndex: number; txHash: string; outcome: Outcome };
export type MockEvent = {
  height: number;
  txIndex: number;
  logIndex: number;
  txHash: string;
  eventType: string;
  version?: number;
  fields: Record<string, unknown> | null;
  fieldsError?: string;
  data: string;
};

const hex = (bytes: Uint8Array): string => `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
export const blockHash = (height: number, fork = 0): string => `0x${fork.toString(16).padStart(8, "0")}${"b".repeat(48)}${height.toString(16).padStart(8, "0")}`;
const HASH = /^0x[0-9a-f]{64}$/;

type Cursor = { a: string; t: string[] | null; f: number; to: number; last: [number, number, number]; snap: number };
const encodeCursor = (c: Cursor): string => btoa(JSON.stringify(c)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const decodeCursor = (s: string): Cursor | undefined => {
  try {
    return JSON.parse(atob(s.replace(/-/g, "+").replace(/_/g, "/"))) as Cursor;
  } catch {
    return undefined;
  }
};

export class MockUmbraDB {
  readonly blocks: Block[] = [];
  readonly transactions: Tx[] = [];
  readonly states = new Map<string, StateRow[]>();
  readonly deploys = new Map<string, Deploy>();
  readonly events = new Map<string, MockEvent[]>();
  /** Every request, as `path?query`. */
  readonly requests: string[] = [];
  parameters: string;
  /** Protocol version given to blocks mined from now on. */
  protocolVersion = V9;

  constructor(parameters: Uint8Array, blocks = 1) {
    this.parameters = hex(parameters);
    this.mine(blocks);
  }

  get head(): number {
    return this.blocks.length - 1;
  }

  mine(count = 1): number {
    for (let i = 0; i < count; i += 1) {
      const height = this.blocks.length;
      this.blocks.push({
        height,
        hash: blockHash(height),
        time: new Date(Date.UTC(2026, 11, 14, 0, 0, height * 6)).toISOString(),
        protocolVersion: this.protocolVersion,
      });
    }
    return this.head;
  }

  addTransaction(tx: Tx): void {
    this.transactions.push(tx);
  }

  setState(address: string, height: number, bytes: Uint8Array): void {
    const rows = this.states.get(address) ?? [];
    rows.push({ height, bytes: hex(bytes) });
    rows.sort((x, y) => x.height - y.height);
    this.states.set(address, rows);
  }

  addDeploy(address: string, deploy: Deploy): void {
    this.deploys.set(address, deploy);
  }

  addEvent(address: string, event: MockEvent): void {
    const list = this.events.get(address) ?? [];
    list.push(event);
    list.sort((x, y) => x.height - y.height || x.txIndex - y.txIndex || x.logIndex - y.logIndex);
    this.events.set(address, list);
  }

  requestsTo(path: string): string[] {
    return this.requests.filter((r) => r.startsWith(path));
  }

  readonly fetch: Fetch = async (input) => {
    const url = new URL(input);
    this.requests.push(`${url.pathname}${url.search}`);
    const q = url.searchParams;
    const answer = (status: number, body: unknown): Response =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
    const refuse = (status: number, code: string, message = code): Response => answer(status, { error: { code, message } });
    if (this.blocks.length === 0) return refuse(503, "no-committed-height");
    const head = this.blocks[this.head] as Block;
    const read = { height: String(head.height), hash: head.hash };
    const address = q.get("address");
    if (address !== null && !HASH.test(address)) return refuse(400, "invalid-argument", "address must be 0x and 64 lowercase hex digits");
    const heightParam = (name: string): number | undefined | "bad" => {
      const v = q.get(name);
      if (v === null) return undefined;
      return /^\d+$/.test(v) ? Number(v) : "bad";
    };

    switch (url.pathname) {
      case "/mod-chain/v1/head":
        return answer(200, { ...read, blockTime: head.time, protocolVersion: head.protocolVersion });

      case "/mod-chain/v1/block": {
        const h = heightParam("height");
        const byHash = q.get("hash");
        if ((h === undefined) === (byHash === null) || h === "bad") return refuse(400, "invalid-request");
        if (byHash !== null && !HASH.test(byHash)) return refuse(400, "invalid-request");
        if (h !== undefined && h > head.height) return refuse(400, "height-ahead");
        const block = h !== undefined ? this.blocks[h] : this.blocks.find((b) => b.hash === byHash);
        if (block === undefined) return refuse(404, "no-block");
        return answer(200, {
          ...read,
          block: {
            height: String(block.height),
            hash: block.hash,
            parentHash: blockHash(Math.max(0, block.height - 1)),
            blockTime: block.time,
            protocolVersion: block.protocolVersion,
            transactions: [],
          },
        });
      }

      case "/mod-chain/v1/transaction": {
        const hash = q.get("hash");
        if (hash === null || !HASH.test(hash)) return refuse(400, "invalid-request");
        const rows = this.transactions
          .filter((t) => t.hash === hash && t.height <= head.height)
          .sort((x, y) => x.height - y.height || x.txIndex - y.txIndex)
          .map((t) => {
            const block = this.blocks[t.height] as Block;
            return {
              height: String(t.height),
              txIndex: t.txIndex,
              blockHash: block.hash,
              blockTime: block.time,
              protocolVersion: block.protocolVersion,
              kind: "regular",
              size: 100,
              outcome: t.outcome,
              segments: t.segments,
            };
          });
        return answer(200, { ...read, transactions: rows });
      }

      case "/mod-contracts/v1/state": {
        if (address === null) return refuse(400, "invalid-argument");
        const h = heightParam("height");
        if (h === "bad") return refuse(400, "invalid-argument");
        const asked = h ?? head.height;
        if (asked > head.height) return refuse(400, "height-ahead");
        const row = [...(this.states.get(address) ?? [])].reverse().find((s) => s.height <= asked);
        if (row === undefined) return refuse(404, "contract-not-found", "no block at or below the height touched the contract");
        const block = this.blocks[asked] as Block;
        return answer(200, {
          ...read,
          block: { height: String(asked), hash: block.hash, protocolVersion: block.protocolVersion },
          state: { height: String(row.height), protocolVersion: (this.blocks[row.height] as Block).protocolVersion, bytes: row.bytes },
          parameters: this.parameters,
        });
      }

      case "/mod-contracts/v1/deploy": {
        if (address === null) return refuse(400, "invalid-argument");
        const d = this.deploys.get(address);
        if (d === undefined || d.height > head.height) return refuse(404, "contract-not-found");
        const block = this.blocks[d.height] as Block;
        return answer(200, {
          ...read,
          deploy: { height: String(d.height), blockHash: block.hash, blockTime: block.time, txIndex: d.txIndex, txHash: d.txHash, outcome: d.outcome, segment: 1 },
        });
      }

      case "/mod-contracts/v1/events": {
        if (address === null) return refuse(400, "invalid-argument");
        const limitParam = heightParam("limit");
        if (limitParam === "bad" || (limitParam !== undefined && (limitParam < 1 || limitParam > 1000))) return refuse(400, "invalid-argument");
        const limit = limitParam ?? 100;
        let cursor: Cursor;
        const given = q.get("cursor");
        if (given !== null) {
          if (q.has("types") || q.has("fromHeight") || q.has("toHeight")) return refuse(400, "cursor-mismatch");
          const decoded = decodeCursor(given);
          if (decoded === undefined) return refuse(400, "invalid-argument");
          if (decoded.a !== address) return refuse(400, "cursor-mismatch");
          if (decoded.snap > head.height) return refuse(400, "height-ahead");
          cursor = decoded;
        } else {
          const from = heightParam("fromHeight");
          const to = heightParam("toHeight");
          if (from === "bad" || to === "bad") return refuse(400, "invalid-argument");
          if (to !== undefined && to > head.height) return refuse(400, "height-ahead");
          const types = q.get("types");
          if (types === "") return refuse(400, "invalid-argument");
          cursor = { a: address, t: types === null ? null : types.split(","), f: from ?? 0, to: to ?? head.height, last: [-1, -1, -1], snap: head.height };
          if (cursor.f > cursor.to) return refuse(400, "empty-range");
        }
        const after = (e: MockEvent): boolean => {
          const [h, t, l] = cursor.last;
          return e.height > h || (e.height === h && (e.txIndex > t || (e.txIndex === t && e.logIndex > l)));
        };
        const matching = (this.events.get(address) ?? []).filter(
          (e) => e.height >= cursor.f && e.height <= Math.min(cursor.to, cursor.snap) && after(e) && (cursor.t === null || cursor.t.includes(e.eventType)),
        );
        const page = matching.slice(0, limit);
        const last = page.at(-1);
        const nextCursor = matching.length > limit && last !== undefined ? encodeCursor({ ...cursor, last: [last.height, last.txIndex, last.logIndex] }) : null;
        const events = page.map((e) => {
          const block = this.blocks[e.height] as Block;
          return {
            height: String(e.height),
            txIndex: e.txIndex,
            logIndex: e.logIndex,
            txHash: e.txHash,
            blockHash: block.hash,
            protocolVersion: block.protocolVersion,
            entryPoint: { hex: "0x6d696e74", utf8: "mint" },
            segment: 0,
            version: e.version ?? 1,
            eventType: e.eventType,
            fields: e.fields,
            ...(e.fieldsError === undefined ? {} : { fieldsError: e.fieldsError }),
            data: e.data,
          };
        });
        return answer(200, { ...read, events, nextCursor });
      }

      default:
        return refuse(404, "not-found");
    }
  };
}

import express, { type Express } from "express";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import type { Player } from "../shared/account";
import { initEvents } from "../server/events";
import { initLibrary } from "../server/library";
import { attachLobby } from "../server/lobby";

/** The real lobby in this process on a temp data dir, and clients of it. */
export const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function until<T>(fn: () => T | undefined | Promise<T | undefined>, what: string, ms = 15_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await wait(20); }
  throw new Error(`timed out waiting for ${what}`);
}

/** A session token is the player's name. */
const byName = (session: unknown): Player | null => (typeof session === "string" ? { id: `dev-${session}`, name: session, avatar: null } : null);

export interface TestRelay { port: number; dataDir: string; stop(): Promise<void> }

/** `mount` adds the API routes a test needs beside the relay; `playerOf` is who a session token belongs to. */
export async function startRelay(opts: { mount?: (app: Express, dataDir: string) => void; playerOf?: (session: unknown) => Player | null } = {}): Promise<TestRelay> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-relay-"));
  initEvents(dataDir);
  initLibrary(dataDir);
  const app = express();
  opts.mount?.(app, dataDir);
  const server = http.createServer(app);
  attachLobby(new WebSocketServer({ server, path: "/ws" }), opts.playerOf ?? byName);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  return {
    port: (server.address() as { port: number }).port, dataDir,
    async stop() {
      // the sockets closed last still write their connection events
      await wait(300);
      server.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export class RelayPeer {
  ws!: WebSocket;
  /** Every message not yet taken by `expect`, oldest first. */
  inbox: any[] = [];
  id = 0;
  token = "";
  lastRoom: any = null;
  /** The code its socket closed with. */
  closedWith: number | null = null;

  constructor(readonly port: number, readonly trace: string) { this.connect(); }

  /** A socket of its own, in place of any it had: a reconnect keeps the id and token of the first hello. */
  connect(): void {
    this.inbox = [];
    this.closedWith = null;
    const ws = this.ws = new WebSocket(`ws://127.0.0.1:${this.port}/ws?trace=${this.trace}`);
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      if (m.t === "hello" && !this.id) { this.id = m.id; this.token = m.token; }
      if (m.t === "room") this.lastRoom = m;
      this.inbox.push(m);
    });
    ws.on("close", (code) => { if (this.ws === ws) this.closedWith = code; });
    // a server killed under it: the test sees the close
    ws.on("error", () => {});
  }

  open(): Promise<void> {
    return this.ws.readyState === WebSocket.OPEN ? Promise.resolve() : new Promise((r) => this.ws.once("open", () => r()));
  }

  async ready(): Promise<void> { await this.open(); await this.expect("hello"); }

  closed(): Promise<number> { return new Promise((r) => { if (this.closedWith !== null) r(this.closedWith); else this.ws.once("close", (code) => r(code)); }); }

  send(message: unknown): void { this.ws.send(JSON.stringify(message)); }

  /** Takes the oldest message of type `t` that `pred` accepts, waiting for it. */
  expect(t: string, pred: (m: any) => boolean = () => true): Promise<any> {
    return until(() => { const i = this.inbox.findIndex((m) => m.t === t && pred(m)); return i >= 0 ? this.inbox.splice(i, 1)[0] : undefined; }, `${this.trace}: ${t} message`);
  }
}

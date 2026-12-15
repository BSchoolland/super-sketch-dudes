import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import { initEvents } from "../server/events";
import { attachLobby } from "../server/lobby";
import { initLibrary } from "../server/library";
import { attachAuth, playerFromSession } from "../server/auth";
import { CLOSE_ELSEWHERE } from "../shared/resume";

/** One game per player through the real lobby: a tab that says who it is takes over from the player's other tabs. */
let server: http.Server, base: string, port: number, dataDir: string;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | undefined, what: string, ms = 3000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await wait(20); }
  throw new Error(`timed out waiting for ${what}`);
}
async function sessionOf(name: string): Promise<string> {
  const res = await fetch(`${base}/api/auth/dev`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
  return (await res.json()).session;
}

class Tab {
  ws: WebSocket; inbox: any[] = []; id = 0; closed: number | null = null; open: Promise<void>;
  constructor(trace: string) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?trace=${trace}`);
    this.open = new Promise<void>((r) => this.ws.once("open", () => r()));
    this.ws.on("message", (m) => { const j = JSON.parse(String(m)); if (j.t === "hello") this.id = j.id; this.inbox.push(j); });
    this.ws.on("close", (code) => { this.closed = code; });
  }
  /** What the game sends on the online screen: who it is, then the way in. */
  async quick(session: string): Promise<any> {
    await this.open;
    await this.expect("hello");
    this.send({ t: "name", session });
    this.send({ t: "quick" });
    return this.expect("room", (r) => r.members.some((m: any) => m.id === this.id));
  }
  /** Closes and waits until the relay has filed the leave, so nothing writes after the data dir is gone. */
  async leave(): Promise<void> { this.ws.close(); await until(() => this.closed !== null, "the close"); await wait(50); }
  send(m: unknown): void { this.ws.send(JSON.stringify(m)); }
  expect(t: string, pred: (m: any) => boolean = () => true): Promise<any> {
    return until(() => { const i = this.inbox.findIndex((m) => m.t === t && pred(m)); return i >= 0 ? this.inbox.splice(i, 1)[0] : undefined; }, `${t} message`);
  }
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-one-tab-"));
  initEvents(dataDir);
  initLibrary(dataDir);
  const app = express(), api = express.Router();
  api.use(express.json());
  attachAuth(api, { dataDir, devLogin: true, botKey: null, discord: { api: "http://discord.invalid", clientSecret: null }, crazygames: { jwks: "http://crazygames.invalid", gameId: null } });
  app.use("/api", api);
  server = http.createServer(app);
  attachLobby(new WebSocketServer({ server, path: "/ws" }), playerFromSession);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  port = (server.address() as { port: number }).port;
  base = `http://127.0.0.1:${port}`;
});
afterAll(() => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

describe("one game per player", () => {
  it("a new tab closes the player's old one, which hands its room's host on, so QUICK MATCH never lands them in a room their own old tab hosts", async () => {
    const [fox, tiger] = await Promise.all([sessionOf("Tab Fox"), sessionOf("Tab Tiger")]);
    const first = new Tab("s-ot-first");
    const room = await first.quick(fox);
    expect(room.host).toBe(first.id);

    const other = new Tab("s-ot-other");
    const joined = await other.quick(tiger);
    expect(joined.code).toBe(room.code);

    const second = new Tab("s-ot-second");
    const now = await second.quick(fox);
    await until(() => first.closed, "the first tab's close");
    expect(first.closed).toBe(CLOSE_ELSEWHERE);
    // the other player's room, now theirs to host, with the fox in it once
    expect(now.code).toBe(room.code);
    expect(now.host).toBe(other.id);
    expect(now.members.map((m: any) => m.name).sort()).toEqual(["Tab Fox", "Tab Tiger"]);
    expect(other.closed).toBeNull();
    await Promise.all([other.leave(), second.leave()]);
  });

  it("a tab alone in its room takes the room down with it, and the new tab hosts its own", async () => {
    const fox = await sessionOf("Lone Fox");
    const first = new Tab("s-ot-lone1");
    const room = await first.quick(fox);
    const second = new Tab("s-ot-lone2");
    const now = await second.quick(fox);
    expect(first.closed ?? (await until(() => first.closed, "the first tab's close"))).toBe(CLOSE_ELSEWHERE);
    expect(now.code).not.toBe(room.code);
    expect(now.host).toBe(second.id);
    await second.leave();
  });
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import { attachEvents, initEvents, requestErrors, requestEvents } from "../server/events";
import { filterEvents, readEvents } from "../server/eventlog";
import { attachAuth } from "../server/auth";
import { attachLobby, dropSilentPlayers, INPUT_TIMEOUT_MS, MESSAGE_MAX_BYTES } from "../server/lobby";
import { initLibrary, playCount } from "../server/library";
import { matchTrace, WideEvent } from "../shared/wide";
import { MAX_FRAMES } from "../client/src/net/wire";

/** The wide event store through the real server pieces: client ingest, request events, and the relay's room/match/connection events. */
let server: http.Server, port: number, dataDir: string;
const url = (p: string) => `http://127.0.0.1:${port}/api${p}`;
const events = () => readEvents(dataDir);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | undefined, what: string, ms = 3000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await wait(20); }
  throw new Error(`timed out waiting for ${what}`);
}

function record(id: string, seq: number, business: Record<string, unknown> = {}) {
  let t = 5000;
  const e = new WideEvent(id, "match", "client", "m-TEST-00000001", "s-tester", () => (t += 1));
  e.client = { session: "s-tester", build: "dev", bundle: "", ua: "vitest", w: 1280, h: 720, dpr: 1, player: { id: "dev-ann", name: "Ann" } };
  Object.assign(e.business, business);
  e.seq = seq - 1;
  return e.snapshot();
}
const post = (body: string, type = "text/plain", trace?: string) => fetch(url("/events"), { method: "POST", headers: { "content-type": type, ...(trace ? { "x-trace-id": trace } : {}) }, body });

class Peer {
  ws: WebSocket; inbox: any[] = []; id = 0; token = "";
  constructor(trace: string) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?trace=${trace}`);
    this.ws.on("message", (m) => { const j = JSON.parse(String(m)); if (j.t === "hello") { this.id = j.id; this.token = j.token; } this.inbox.push(j); });
  }
  open(): Promise<void> { return this.ws.readyState === WebSocket.OPEN ? Promise.resolve() : new Promise((r) => this.ws.once("open", () => r())); }
  send(m: unknown): void { this.ws.send(JSON.stringify(m)); }
  expect(t: string, pred: (m: any) => boolean = () => true): Promise<any> {
    return until(() => { const i = this.inbox.findIndex((m) => m.t === t && pred(m)); return i >= 0 ? this.inbox.splice(i, 1)[0] : undefined; }, `${t} message`);
  }
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-events-"));
  initEvents(dataDir);
  initLibrary(dataDir);
  const app = express();
  app.use(express.json({ limit: "256kb" }));
  const api = express.Router();
  app.use("/api", api);
  api.use(requestEvents());
  attachEvents(api);
  attachAuth(api, { dataDir, devLogin: true, botKey: null, discord: { api: "http://discord.invalid", clientSecret: null }, crazygames: { jwks: "http://crazygames.invalid", gameId: null } });
  api.get("/boom", () => { throw new Error("kaboom"); });
  api.use(requestErrors());
  server = http.createServer(app);
  attachLobby(new WebSocketServer({ server, path: "/ws", maxPayload: MESSAGE_MAX_BYTES }), (s) => (typeof s === "string" ? { id: `dev-${s}`, name: s, avatar: null } : null));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  port = (server.address() as { port: number }).port;
});
afterAll(() => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

describe("a socket's bad messages", () => {
  const closed = (p: Peer) => new Promise<void>((r) => p.ws.once("close", () => r()));

  it("closes only the socket that sent a malformed frame or one over the limit", async () => {
    const good = new Peer("s-bad-good-0001"), broken = new Peer("s-bad-broken-01"), big = new Peer("s-bad-big-00001");
    await Promise.all([good, broken, big].map((p) => p.open()));
    const gone = Promise.all([closed(broken), closed(big)]);
    // reserved bits set
    (broken.ws as unknown as { _socket: { write(b: Buffer): void } })._socket.write(Buffer.from([0xf1, 0x80, 0, 0, 0, 0]));
    big.ws.send("x".repeat(MESSAGE_MAX_BYTES + 1));
    await gone;
    good.send({ t: "ping", at: 7 });
    expect((await good.expect("pong")).at).toBe(7);
    good.ws.close();
  });

  it("takes the longest run of inputs a client sends", async () => {
    const p = new Peer("s-bad-long-0001");
    await p.open();
    const v = -0.12345678901234567;
    p.send({ t: "inputs", frame: 1e6, inputs: Array(MAX_FRAMES).fill({ x: v, y: v, cx: v, cy: v, b: 511 }), ahead: Array(8).fill(v), acks: Array(8).fill(1e6) });
    p.send({ t: "ping", at: 8 });
    expect((await p.expect("pong")).at).toBe(8);
    p.ws.close();
  });
});

describe("client event ingest", () => {
  it("stores a batch sent as text/plain (sendBeacon's type) and keeps only the newest snapshot of each event", async () => {
    const res = await post(JSON.stringify({ events: [record("ingest1", 1, { net: { frames: 10 } }), record("ingest2", 1)] }));
    expect(res.status).toBe(204);
    expect((await post(JSON.stringify({ events: [record("ingest1", 2, { net: { frames: 600 } })] }), "application/json")).status).toBe(204);
    const mine = events().filter((e) => e.id.startsWith("ingest"));
    expect(mine.map((e) => e.id).sort()).toEqual(["ingest1", "ingest2"]);
    const one = mine.find((e) => e.id === "ingest1")!;
    expect(one.seq).toBe(2);
    expect(one.business).toEqual({ net: { frames: 600 } });
    expect(Date.parse(one.at)).toBeGreaterThan(0);
    expect(fs.readFileSync(path.join(dataDir, "events.jsonl"), "utf8").split("\n").filter((l) => l.includes("ingest1"))).toHaveLength(2);
  });

  it("rejects what isn't a client wide event, keeps the good ones, and records the rejection loudly", async () => {
    const bad = { ...record("rejected1", 1), source: "server" };
    const res = await post(JSON.stringify({ events: [record("accepted1", 1), bad] }), "text/plain", "s-sender");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "1 of 2 rejected: source must be client", accepted: 1 });
    const all = events();
    expect(all.some((e) => e.id === "accepted1")).toBe(true);
    expect(all.some((e) => e.id === "rejected1")).toBe(false);
    const req = all.find((e) => e.kind === "request" && e.trace === "s-sender")!;
    expect(req.level).toBe("warn");
    expect(req.request).toMatchObject({ method: "POST", path: "/api/events", status: 400 });
    expect(req.headline).toBe("ingest: 1 of 2 rejected: source must be client");
    expect((await post("not json")).status).toBe(400);
    expect((await post(JSON.stringify({ events: [] }))).status).toBe(400);
  });
});

describe("request events", () => {
  it("files a write under the caller's trace and echoes it; successful reads stay quiet; failures don't", async () => {
    const res = await fetch(url("/auth/dev"), { method: "POST", headers: { "content-type": "application/json", "x-trace-id": "s-writer" }, body: JSON.stringify({ name: "Ann" }) });
    expect(res.headers.get("x-trace-id")).toBe("s-writer");
    const { session } = await res.json();
    expect((await fetch(url("/me"), { headers: { "x-session": session, "x-trace-id": "s-reader" } })).status).toBe(200);
    expect((await fetch(url("/me"), { headers: { "x-trace-id": "s-stranger" } })).status).toBe(401);
    expect((await fetch(url("/boom"), { headers: { "x-trace-id": "s-boom" } })).status).toBe(500);
    await wait(50);
    const all = events();
    expect(all.find((e) => e.trace === "s-writer")).toMatchObject({ kind: "request", level: "info", final: true, request: { method: "POST", path: "/api/auth/dev", status: 200 } });
    expect(all.some((e) => e.trace === "s-reader")).toBe(false);
    expect(all.find((e) => e.trace === "s-stranger")?.level).toBe("warn");
    const boom = all.find((e) => e.trace === "s-boom")!;
    expect(boom.level).toBe("error");
    expect(boom.issues[0]).toMatchObject({ code: "Error", message: "kaboom" });
  });
});

describe("relay link resume", () => {
  async function started() {
    const a = new Peer("s-resume-host"), b = new Peer("s-resume-guest");
    await a.open(); await b.open();
    await a.expect("hello"); await b.expect("hello");
    a.send({ t: "create" });
    const room = await a.expect("room");
    b.send({ t: "join", code: room.code });
    await a.expect("room", (m) => m.members.length === 2);
    a.send({ t: "pick", fighter: "slugbert", bundleUrl: "/house/slugbert/bundle.json", ready: true });
    b.send({ t: "pick", fighter: "woodstove", bundleUrl: "/house/woodstove/bundle.json", ready: true });
    await a.expect("room", (m) => m.members.every((x: any) => x.ready));
    a.send({ t: "start", config: { stage: "proving", rules: { stocks: 3, time: 0 } } });
    await b.expect("start");
    a.send({ t: "loaded", fills: true }); b.send({ t: "loaded", fills: true });
    await a.expect("go"); await b.expect("go");
    return { a, b };
  }
  const run = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => [from + i, 0, 0, 0]);

  it("a fresh socket takes over a broken one mid-match, gets what it missed in order, and the others never see a leave", async () => {
    const { a, b } = await started();
    a.send({ t: "inputs", frame: 12, inputs: run(3, 12) });
    await b.expect("inputs", (m) => m.slot === 0 && m.frame === 12);
    b.send({ t: "inputs", frame: 6, inputs: run(3, 6) });
    await a.expect("inputs", (m) => m.slot === 1 && m.frame === 6);
    b.ws.terminate();
    await wait(50);
    a.send({ t: "inputs", frame: 20, inputs: run(13, 20) });
    const b2 = new Peer("s-resume-guest");
    await b2.open();
    await b2.expect("hello");
    b2.send({ t: "resume", id: b.id, token: b.token, final: [12, 6] });
    // the client drops anything on a fresh socket before "resumed": it has to come first
    await until(() => b2.inbox.some((m) => m.t === "inputs") || undefined, "the catch-up");
    expect(b2.inbox.filter((m) => m.t !== "hello").map((m) => m.t)[0]).toBe("resumed");
    expect((await b2.expect("resumed")).ack).toBe(6);
    const caught = await b2.expect("inputs", (m) => m.slot === 0);
    expect([caught.frame, caught.inputs.length, caught.inputs[0][0]]).toEqual([20, 8, 13]);
    // b2 is the guest now: its inputs reach the host, the host's reach it
    b2.send({ t: "inputs", frame: 9, inputs: run(7, 9) });
    expect((await a.expect("inputs", (m) => m.slot === 1)).frame).toBe(9);
    a.send({ t: "inputs", frame: 21, inputs: run(21, 21) });
    expect((await b2.expect("inputs", (m) => m.slot === 0)).frame).toBe(21);
    await wait(50);
    expect(a.inbox.some((m) => m.t === "left")).toBe(false);
    a.ws.close(1000); b2.ws.close(1000);
  });

  it("refuses a resume with the wrong token", async () => {
    const { a, b } = await started();
    b.ws.terminate();
    const b2 = new Peer("s-resume-thief");
    await b2.open();
    await b2.expect("hello");
    b2.send({ t: "resume", id: b.id, token: "nope", final: [0, 0] });
    const code = await new Promise<number>((r) => b2.ws.once("close", (c) => r(c)));
    expect(code).toBe(4003);
    a.ws.close(1000);
  });
});

describe("relay events", () => {
  it("drops a mid-match player the relay hasn't heard inputs from for INPUT_TIMEOUT_MS", async () => {
    const a = new Peer("s-quiet-host"), b = new Peer("s-quiet-guest");
    await a.open(); await b.open();
    await a.expect("hello"); await b.expect("hello");
    a.send({ t: "create" });
    const room = await a.expect("room");
    b.send({ t: "join", code: room.code });
    await a.expect("room", (m) => m.members.length === 2);
    a.send({ t: "pick", fighter: "rocket", bundleUrl: "/house/rocket/bundle.json", ready: true });
    b.send({ t: "pick", fighter: "wizard", bundleUrl: "/house/wizard/bundle.json", ready: true });
    await a.expect("room", (m) => m.members.every((x: any) => x.ready));
    a.send({ t: "start", config: { stage: "proving", rules: { stocks: 3, time: 0 } } });
    const start = await b.expect("start");
    expect([playCount("rocket"), playCount("wizard")]).toEqual([1, 1]);
    expect(JSON.parse(fs.readFileSync(path.join(dataDir, "plays.json"), "utf8"))).toMatchObject({ rocket: 1, wizard: 1 });
    await wait(500);
    a.send({ t: "inputs", frame: 3, inputs: [] });
    await b.expect("inputs");
    const now = Date.now();
    dropSilentPlayers(now + INPUT_TIMEOUT_MS - 1000);
    await wait(50);
    expect(b.ws.readyState).toBe(WebSocket.OPEN);
    // b has been silent since the start, half a second longer than a: b goes, a stays
    dropSilentPlayers(now + INPUT_TIMEOUT_MS - 200);
    await a.expect("left", (m) => m.duringMatch === true);
    await until(() => b.ws.readyState === WebSocket.CLOSED ? true : undefined, "guest socket closed");
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
    a.send({ t: "end" });
    await a.expect("room", (m) => !m.started);
    const match = await until(() => events().find((e) => e.kind === "match" && e.source === "server" && e.trace === matchTrace(room.code, start.seed) && e.final), "the relay's match event");
    expect(match.issues.map((i) => i.code)).toEqual(expect.arrayContaining(["timeout", "left"]));
    a.ws.close();
  });

  it("records the room, each connection under its page session, and the match on the trace the clients use", async () => {
    const a = new Peer("s-host"), b = new Peer("s-guest");
    await a.open(); await b.open();
    await a.expect("hello"); await b.expect("hello");
    a.send({ t: "name", session: "Ann" }); b.send({ t: "name", session: "Bob" });
    a.send({ t: "create" });
    const room = await a.expect("room");
    expect(room.trace).toMatch(new RegExp(`^r-${room.code}-`));
    b.send({ t: "join", code: room.code });
    await a.expect("room", (m) => m.members.length === 2);
    a.send({ t: "pick", fighter: "rocket", bundleUrl: "/house/rocket/bundle.json", ready: true });
    b.send({ t: "pick", fighter: "wizard", bundleUrl: "/house/wizard/bundle.json", ready: true });
    await a.expect("room", (m) => m.members.every((x: any) => x.ready));
    a.send({ t: "start", config: { stage: "proving", rules: { stocks: 3, time: 0 } } });
    const start = await b.expect("start");
    for (let f = 1; f <= 5; f++) { a.send({ t: "inputs", frame: f, inputs: [], ahead: [0, 2.5] }); b.send({ t: "inputs", frame: f, inputs: [] }); }
    // the sender's frame lead rides along for time sync; a client that doesn't send one relays none
    expect(await b.expect("inputs")).toMatchObject({ slot: 0, frame: 1, ahead: [0, 2.5] });
    expect("ahead" in (await a.expect("inputs"))).toBe(false);
    a.send({ t: "hash", frame: 30, hash: 111 }); b.send({ t: "hash", frame: 30, hash: 222 });
    await b.expect("hash");
    a.send({ t: "end" });
    await b.expect("room", (m) => !m.started);
    b.ws.close();
    await until(() => events().find((e) => e.kind === "connection" && e.trace === "s-guest" && e.final), "guest connection event");
    a.ws.close();
    await until(() => events().find((e) => e.kind === "room" && e.final && (e.business.room as { code: string }).code === room.code), "room event");

    const trace = matchTrace(room.code, start.seed);
    const [match] = filterEvents(events(), { trace, kind: "match" });
    expect(match).toMatchObject({ source: "server", parent: room.trace, level: "error", final: true });
    expect(match.business.exit).toBe("host ended");
    expect((match.business.members as { session: string }[]).map((m) => m.session)).toEqual(["s-host", "s-guest"]);
    expect((match.business.relay as { inputs: number; newest: number; hashes: number }[]).map((s) => [s.inputs, s.newest, s.hashes])).toEqual([[5, 5, 1], [5, 5, 1]]);
    expect(match.headline).toBe("desync: frame 30: slot 0 hashed 111, slot 1 hashed 222");

    const roomEvent = events().find((e) => e.trace === room.trace && e.kind === "room")!;
    expect(roomEvent.parent).toBe("s-host");
    expect(roomEvent.business.matches).toEqual([trace]);
    expect(roomEvent.business.exit).toBe("empty");
    const guest = events().find((e) => e.kind === "connection" && e.trace === "s-guest")!;
    expect(guest.business).toMatchObject({ name: "Bob", rooms: [room.code], msgs: { join: 1, pick: 1, inputs: 5, hash: 1 } });
    // a session trace finds its connection and the room it made
    expect(filterEvents(events(), { trace: "s-host" }).map((e) => e.kind).sort()).toEqual(["connection", "room"]);
  });
});

describe("rooms with bots", () => {
  const bot = (fighter: string, level = 3) => ({ fighter, bundleUrl: `/house/${fighter}/bundle.json`, level });

  it("a host alone with a bot plays it locally: the room is busy until their end, and nobody can join meanwhile", async () => {
    const a = new Peer("s-bots-local"), b = new Peer("s-bots-late");
    await a.open(); await b.open();
    await a.expect("hello"); await b.expect("hello");
    a.send({ t: "create", public: false });
    const room = await a.expect("room");
    a.send({ t: "bots", bots: [bot("woodstove")] });
    await a.expect("room", (m) => m.bots?.length === 1);
    a.send({ t: "pick", fighter: "slugbert", bundleUrl: "/house/slugbert/bundle.json", ready: true });
    await a.expect("room", (m) => m.members[0].ready);
    // the relay won't start a match with one person in it; that's the local path
    a.send({ t: "start", config: { stage: "proving", rules: { stocks: 3, time: 0 } } });
    a.send({ t: "local" });
    await a.expect("room", (m) => m.started);
    expect(a.inbox.some((m) => m.t === "start")).toBe(false);
    b.send({ t: "join", code: room.code });
    expect((await b.expect("error")).error).toBe("match in progress");
    a.send({ t: "end" });
    await a.expect("room", (m) => !m.started);
    b.send({ t: "join", code: room.code });
    await b.expect("room", (m) => m.members.length === 2);
    a.ws.close(); b.ws.close();
  });

  it("a person joining a full room takes the last bot's place, and an online start carries the bots as CPU players after the people", async () => {
    const a = new Peer("s-bots-host"), b = new Peer("s-bots-guest");
    await a.open(); await b.open();
    await a.expect("hello"); await b.expect("hello");
    a.send({ t: "create", public: false });
    const room = await a.expect("room");
    a.send({ t: "bots", bots: [bot("woodstove"), bot("rocket", 5), bot("wizard", 1), bot("slugbert", 2), bot("rocket", 4)] });
    await a.expect("room", (m) => m.bots?.length === 5);
    b.send({ t: "join", code: room.code });
    const joined = await a.expect("room", (m) => m.members.length === 2);
    expect(joined.bots.map((x: any) => x.fighter)).toEqual(["woodstove", "rocket", "wizard", "slugbert"]);
    a.send({ t: "pick", fighter: "slugbert", bundleUrl: "/house/slugbert/bundle.json", ready: true });
    b.send({ t: "pick", fighter: "slugbert", bundleUrl: "/house/slugbert/bundle.json", ready: true });
    await a.expect("room", (m) => m.members.every((x: any) => x.ready));
    a.send({ t: "start", config: { stage: "proving", rules: { stocks: 3, time: 0 } } });
    const start = await b.expect("start");
    expect(start.config.players.map((p: any) => [p.fighter, p.cpu ?? 0])).toEqual([["slugbert", 0], ["slugbert", 0], ["woodstove", 3], ["rocket", 5], ["wizard", 1], ["slugbert", 2]]);
    a.ws.close(); b.ws.close();
  });

  it("refuses a bot list too long for the room, or with a bad fighter or level", async () => {
    const a = new Peer("s-bots-check");
    await a.open(); await a.expect("hello");
    a.send({ t: "create", public: false });
    await a.expect("room");
    a.send({ t: "bots", bots: [bot("woodstove"), bot("rocket"), bot("wizard"), bot("slugbert"), bot("rocket"), bot("wizard")] });
    expect((await a.expect("error")).error).toBe("too many bots for the room");
    a.send({ t: "bots", bots: [{ fighter: "woodstove", bundleUrl: "/evil.json", level: 3 }] });
    expect((await a.expect("error")).error).toBe("unknown bot fighter");
    a.send({ t: "bots", bots: [bot("woodstove", 9)] });
    expect((await a.expect("error")).error).toBe("bad bot level");
    a.ws.close();
  });

  it("takes a friend on the host's computer (level 0 with a device) but won't start them online; rooms hold six", async () => {
    const a = new Peer("s-bots-friend"), b = new Peer("s-bots-friend-guest");
    await a.open(); await b.open();
    await a.expect("hello"); await b.expect("hello");
    a.send({ t: "create", public: false });
    const room = await a.expect("room");
    a.send({ t: "bots", bots: [{ ...bot("woodstove"), level: 0 }] });
    expect((await a.expect("error")).error).toBe("bad device for a friend");
    a.send({ t: "bots", bots: [{ ...bot("woodstove"), level: 0, device: "kb2" }, bot("rocket"), bot("wizard"), bot("slugbert"), bot("woodstove")] });
    const full = await a.expect("room", (m) => m.bots?.length === 5);
    expect(full.bots[0]).toMatchObject({ level: 0, device: "kb2" });
    b.send({ t: "join", code: room.code });
    await a.expect("room", (m) => m.members.length === 2 && m.bots.length === 4);
    a.send({ t: "pick", fighter: "slugbert", bundleUrl: "/house/slugbert/bundle.json", ready: true });
    b.send({ t: "pick", fighter: "slugbert", bundleUrl: "/house/slugbert/bundle.json", ready: true });
    await a.expect("room", (m) => m.members.every((x: any) => x.ready));
    a.send({ t: "start", config: { stage: "proving", rules: { stocks: 3, time: 0 } } });
    expect((await a.expect("error")).error).toBe("friends on the host's computer can only play local games");
    a.send({ t: "bots", bots: [bot("rocket"), bot("wizard"), bot("slugbert"), bot("woodstove")] });
    await a.expect("room", (m) => m.bots.length === 4 && m.bots.every((x: any) => x.level > 0));
    a.send({ t: "start", config: { stage: "proving", rules: { stocks: 3, time: 0 } } });
    const start = await b.expect("start");
    expect(start.config.players).toHaveLength(6);
    a.ws.close(); b.ws.close();
  });
});

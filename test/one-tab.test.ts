import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RelayPeer, startRelay, until, wait, type TestRelay } from "./relay-peer";
import express from "express";
import { attachAuth, playerFromSession } from "../server/auth";
import { CLOSE_ELSEWHERE } from "../shared/resume";

/** One game per player through the real lobby: a tab that says who it is takes over from the player's other tabs. */
let relay: TestRelay;
async function sessionOf(name: string): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${relay.port}/api/auth/dev`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
  return (await res.json()).session;
}

class Tab extends RelayPeer {
  constructor(trace: string) { super(relay.port, trace); }
  /** What the game sends on the online screen: who it is, then the way in. */
  async quick(session: string): Promise<any> {
    await this.ready();
    this.send({ t: "name", session });
    this.send({ t: "quick" });
    return this.expect("room", (r) => r.members.some((m: any) => m.id === this.id));
  }
  /** Closes and waits until the relay has filed the leave, so nothing writes after the data dir is gone. */
  async leave(): Promise<void> { this.ws.close(); await until(() => this.closedWith !== null, "the close"); await wait(50); }
}

beforeAll(async () => {
  relay = await startRelay({
    mount: (app, dataDir) => {
      const api = express.Router();
      api.use(express.json());
      attachAuth(api, { dataDir, devLogin: true, botKey: null, discord: { api: "http://discord.invalid", clientSecret: null }, crazygames: { jwks: "http://crazygames.invalid", gameId: null } });
      app.use("/api", api);
    },
    playerOf: playerFromSession,
  });
});
afterAll(() => relay.stop());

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
    await until(() => first.closedWith, "the first tab's close");
    expect(first.closedWith).toBe(CLOSE_ELSEWHERE);
    // the other player's room, now theirs to host, with the fox in it once
    expect(now.code).toBe(room.code);
    expect(now.host).toBe(other.id);
    expect(now.members.map((m: any) => m.name).sort()).toEqual(["Tab Fox", "Tab Tiger"]);
    expect(other.closedWith).toBeNull();
    await Promise.all([other.leave(), second.leave()]);
  });

  it("a tab alone in its room takes the room down with it, and the new tab hosts its own", async () => {
    const fox = await sessionOf("Lone Fox");
    const first = new Tab("s-ot-lone1");
    const room = await first.quick(fox);
    const second = new Tab("s-ot-lone2");
    const now = await second.quick(fox);
    expect(first.closedWith ?? (await until(() => first.closedWith, "the first tab's close"))).toBe(CLOSE_ELSEWHERE);
    expect(now.code).not.toBe(room.code);
    expect(now.host).toBe(second.id);
    await second.leave();
  });
});

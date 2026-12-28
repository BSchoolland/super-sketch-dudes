import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import http from "node:http";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { attachAuth } from "../server/auth";
import { attachCharacterJobs } from "../server/character-jobs";
import { attachCharacters } from "../server/characters";
import { initLibrary } from "../server/library";
import { initEvents } from "../server/events";
import { AgentLimit, agentLimit } from "../generator/limit";
import { ClaimPause, endUnmade, LIMIT_BACKOFF_MS } from "../generator/claim-pause";

const TOKEN = "t0k";
const MIN = 60_000, H = 60 * MIN;
// 9:30pm Chicago on Dec 10
const NOW = Date.parse("2026-12-11T03:30:00Z");
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
let server: http.Server, port: number, dataDir: string;

const api = (p: string, init?: RequestInit & { as?: string }) => fetch(`http://127.0.0.1:${port}/api${p}`, {
  ...init,
  headers: { "x-generator-token": TOKEN, "content-type": "application/json", ...(init?.as ? { "x-session": init.as } : {}) },
});
const signIn = async (name: string): Promise<string> => (await (await api("/auth/dev", { method: "POST", body: JSON.stringify({ name }) })).json()).session;
const claim = async (): Promise<{ id: string; fighterId: string; attempts: number } | null> => {
  const res = await api("/worker/jobs/next");
  return res.status === 204 ? null : res.json();
};
/** The worker's io, pointed at the test server. */
const posted: string[] = [];
const io = {
  post: async (p: string, body: unknown) => { posted.push(p); return api(`/worker${p}`, { method: "POST", body: JSON.stringify(body) }); },
  log: () => {},
};

describe("the agent's usage limit, as the CLI words it", () => {
  it("is recognised, with the next reset in the zone it names", () => {
    expect(agentLimit("You've hit your 5-hour limit · resets 3:20am (America/Chicago)", NOW)?.until).toBe(Date.parse("2026-12-11T09:20:00Z"));
    // 1pm has already gone by today in Chicago at 9:30pm: the next one is tomorrow's
    expect(agentLimit("noise\nYou've hit your weekly limit · resets 1pm (America/Chicago)", NOW)?.until).toBe(Date.parse("2026-12-11T19:00:00Z"));
    expect(agentLimit("You've hit your weekly limit · resets Dec 14, 1pm (America/Chicago)", NOW)?.until).toBe(Date.parse("2026-12-14T19:00:00Z"));
    expect(agentLimit("You've hit your weekly limit", NOW)).toMatchObject({ until: null });
    expect(agentLimit("You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at Dec 26th, 2026 12:09 AM.", NOW)?.until).toBe(new Date(2026, 11, 26, 0, 9).getTime());
    expect(agentLimit("You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at 2:04 PM.", NOW)?.until).toBeGreaterThan(NOW);
    expect(agentLimit("API Error: 429 The usage limit has been reached", NOW)).toMatchObject({ until: null });
    expect(agentLimit("the agent fell over", NOW)).toBeNull();
  });

  it("is what runAgent rejects with when the agent exits on it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-limit-"));
    const bin = path.join(dir, "claude");
    fs.writeFileSync(bin, `#!/bin/sh\ncat > /dev/null\necho "You've hit your 5-hour limit · resets 3:20am (America/Chicago)" >&2\nexit 1\n`, { mode: 0o755 });
    process.env.GENERATOR_CLAUDE_BIN = bin;
    vi.resetModules();
    const { runAgent } = await import("../generator/agent");
    const io = { progress: async () => {}, log: () => {} };
    await expect(runAgent(dir, "go", dir, io, () => false, { timeoutMs: MIN, stages: [], stageOf: () => null, model: "claude-opus-5-5" })).rejects.toBeInstanceOf((await import("../generator/limit")).AgentLimit);
    delete process.env.GENERATOR_CLAUDE_BIN;
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("a character job whose agent hit its limit", () => {
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-unavailable-"));
    const app = express();
    app.use(express.json({ limit: "12mb" }));
    const router = express.Router();
    app.use("/api", router);
    initLibrary(dataDir);
    initEvents(dataDir);
    attachAuth(router, { dataDir, devLogin: true, botKey: null, discord: { api: "http://discord.invalid", clientSecret: null }, crazygames: { jwks: "http://crazygames.invalid", gameId: null } });
    attachCharacterJobs(router, { token: TOKEN, dataDir, genBase: "/gen", alert: null });
    attachCharacters(router, TOKEN);
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => { vi.useRealTimers(); server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  it("goes back in line, isn't failed, keeps the player's retry, and stops claims until the reset", async () => {
    const ann = await signIn("Ann");
    const c = (await (await api("/characters", { method: "POST", as: ann, body: JSON.stringify({ png }) })).json()).character;
    const job = (await claim())!;
    const pause = new ClaimPause();
    const reset = NOW + 3 * H;
    const started = await endUnmade(io, job, new AgentLimit("You've hit your 5-hour limit", reset), pause, 6);

    expect(started).toEqual({ until: reset });
    expect(posted).toEqual([`/jobs/${job.id}/release`]);
    expect(pause.open(reset)).toBe(false);
    expect(pause.open(reset + MIN)).toBe(true);
    // another job hitting the same limit doesn't start another pause
    expect(pause.hold(reset, NOW)).toBe(false);

    expect((await (await api(`/characters/${c.id}`, { as: ann })).json()).character).toMatchObject({ status: "queued", error: null });
    const standing = (await (await api("/library", { as: ann })).json()).standing;
    expect(standing.resting).toEqual({ kind: "unavailable", until: reset });
    expect(standing.left).toBe(2);
    // the server holds the line too, till the worker's own pause is over
    expect(await claim()).toBeNull();

    vi.setSystemTime(reset + MIN);
    const again = (await claim())!;
    expect(again).toMatchObject({ id: job.id, attempts: 1 });
    // it failing for real now still leaves the player's free retry
    expect((await api(`/worker/jobs/${again.id}/fail`, { method: "POST", body: JSON.stringify({ error: "the agent fell over" }) })).status).toBe(204);
    expect((await (await api(`/characters/${c.id}`, { as: ann })).json()).character).toMatchObject({ status: "failed", retryable: true });
    expect((await (await api("/library", { as: ann })).json()).standing.resting).toBeNull();
  });

  it("backs off for a while when the limit doesn't say when it resets, and fails anything else", async () => {
    const pause = new ClaimPause();
    const t = Date.now();
    await endUnmade({ post: async () => new Response(null, { status: 204 }), log: () => {} }, { id: "x", fighterId: "gen-x" }, new AgentLimit("You've hit your weekly limit", null), pause, 6, t);
    expect(pause.until).toBe(t + LIMIT_BACKOFF_MS);

    const sent: string[] = [];
    const quiet = new ClaimPause();
    await endUnmade({ post: async (p) => { sent.push(p); return new Response(null, { status: 204 }); }, log: () => {} }, { id: "y", fighterId: "gen-y" }, new Error("boom"), quiet, 6, t);
    expect(sent).toEqual(["/jobs/y/fail"]);
    expect(quiet.open(t)).toBe(true);
  });

  it("hands a map back the same way, on the map jobs' route, holding the character loop's claims too", async () => {
    const sent: { p: string; body: unknown }[] = [];
    const io = { post: async (p: string, body: unknown) => { sent.push({ p, body }); return new Response(null, { status: 204 }); }, log: () => {} };
    const shared = new ClaimPause(), t = Date.now();
    await endUnmade(io, { id: "m", fighterId: "fmap-m" }, new AgentLimit("You've hit your weekly limit", t + 3_600_000), shared, 600, t, "map-jobs");
    expect(sent[0]).toMatchObject({ p: "/map-jobs/m/release", body: { until: t + 3_600_000 } });
    expect(shared.open(t + 60_000)).toBe(false);
    await endUnmade(io, { id: "n", fighterId: "fmap-n" }, new Error("stage.js threw"), shared, 600, t, "map-jobs");
    expect(sent[1].p).toBe("/map-jobs/n/fail");
  });
});

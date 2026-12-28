import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import http from "node:http";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { attachAuth } from "../server/auth";
import { attachCharacterJobs } from "../server/character-jobs";
import { attachPolish, BACKFILL_GAP_MS, reclaimStale } from "../server/polish";
import { attachCharacters } from "../server/characters";
import { initLibrary } from "../server/library";
import { initEvents } from "../server/events";
import { SPRITE_CELLS } from "../shared/gen/sprite";
import { STUDY_VERSION } from "../shared/cpu-study";
import { POLISH_JOB_MINUTES } from "../shared/config";

const TOKEN = "t0k";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
// an MPEG audio frame header, as far as the server looks
const MP3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(400)]).toString("base64");
const source = fs.readFileSync(new URL("../generator/exemplar/sword-guy.fighter.js", import.meta.url), "utf8");
const anchor = /\n(\s*)getupAttack: mv\(/;
const withTaunt = (src: string, taunt: string) => src.replace(anchor, (m, ind) => `\n${ind}${taunt},${m}`);
const taunted = withTaunt(source, 'taunt: { id: "taunt", total: 90, hitboxes: [], poses: [key(0, rest), key(45, { sy: 1.2 }), key(90, rest)], cell: "taunt" }');
const made = { name: "SWORD GUY", tagline: "a sword", description: "a guy with a sword", source, cpu: { version: STUDY_VERSION, base: {}, forms: {} },
  sprite: { px: 512, feetPx: 448, heightPx: 300, anims: {} }, cells: Object.fromEntries(SPRITE_CELLS.map((c) => [c, PNG])), sheet: PNG };
const polished = (src = taunted) => ({ source: src, cells: { taunt: PNG }, sounds: { fsmash: { file: MP3, on: "hit", gain: 1 }, taunt: { file: MP3, on: "start", gain: 1.2 }, ko: { file: MP3, on: "start", gain: 1 } }, report: { ok: true } });

let server: http.Server, port: number, dataDir: string;
const api = (p: string, init?: RequestInit & { as?: string }) => fetch(`http://127.0.0.1:${port}/api${p}`, {
  ...init,
  headers: { "x-generator-token": TOKEN, "content-type": "application/json", ...(init?.as ? { "x-session": init.as } : {}) },
});
const post = (p: string, body: unknown) => api(p, { method: "POST", body: JSON.stringify(body) });
const signIn = async (name: string): Promise<string> => (await (await post("/auth/dev", { name })).json()).session;
const next = async (p: string) => { const r = await api(p); return r.status === 204 ? null : r.json(); };
const entry = async (as: string, id: string) => (await (await api(`/characters/${id}`, { as })).json()).character;

/** A drawing sent and made: the character, ready, with its second pass queued. */
async function makeOne(as: string): Promise<string> {
  const c = (await (await api("/characters", { method: "POST", as, body: JSON.stringify({ png: `data:image/png;base64,${PNG}` }) })).json()).character;
  for (;;) {
    const job = await next("/worker/jobs/next");
    if (!job) break;
    expect((await post(`/worker/jobs/${job.id}/complete`, made)).status).toBe(204);
  }
  return c.id;
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-polish-"));
  const app = express();
  app.use(express.json({ limit: "12mb" }));
  const router = express.Router();
  app.use("/api", router);
  initLibrary(dataDir);
  initEvents(dataDir);
  attachAuth(router, { dataDir, devLogin: true, botKey: null, discord: { api: "http://discord.invalid", clientSecret: null }, crazygames: { jwks: "http://crazygames.invalid", gameId: null } });
  attachCharacterJobs(router, { token: TOKEN, dataDir, genBase: "/gen", alert: null });
  attachPolish(router, { token: TOKEN, dataDir, genBase: "/gen" });
  attachCharacters(router, TOKEN, dataDir);
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  port = (server.address() as { port: number }).port;
});
afterAll(() => { vi.useRealTimers(); server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

describe("the generator's second pass", () => {
  it("is queued when a character is made, plays nothing until claimed, and lands as a new version with the taunt and sounds", async () => {
    const ann = await signIn("Ann");
    const id = await makeOne(ann);
    const before = await entry(ann, id);
    expect(before).toMatchObject({ status: "ready", polishing: true });

    const job = await next("/worker/polish/next");
    expect(job).toMatchObject({ fighterId: id, bundleUrl: before.bundleUrl, attempts: 1, name: "SWORD GUY" });
    expect(job.firstPassJobId).toMatch(/^[0-9a-f]{12}$/);
    expect((await post(`/worker/polish/${job.id}/progress`, { stage: "finding sounds" })).status).toBe(204);
    expect((await post(`/worker/polish/${job.id}/complete`, polished())).status).toBe(204);

    const after = await entry(ann, id);
    expect(after.polishing).toBeUndefined();
    expect(after.bundleUrl).not.toBe(before.bundleUrl);
    const dir = path.join(dataDir, "gen", id, path.basename(path.dirname(after.bundleUrl)));
    const bundle = JSON.parse(fs.readFileSync(path.join(dir, "bundle.json"), "utf8"));
    const ver = path.basename(dir);
    expect(bundle.sprite.cells.taunt).toBe(`/gen/${id}/${ver}/taunt.png`);
    expect(bundle.sounds).toEqual({
      fsmash: { url: `/gen/${id}/${ver}/sfx/fsmash.mp3`, on: "hit", gain: 1 },
      taunt: { url: `/gen/${id}/${ver}/sfx/taunt.mp3`, on: "start", gain: 1.2 },
      ko: { url: `/gen/${id}/${ver}/sfx/ko.mp3`, on: "start", gain: 1 },
    });
    expect(bundle.cpu).toEqual(made.cpu);
    for (const f of ["idle.png", "taunt.png", "sheet.png", "sfx/fsmash.mp3", "sfx/ko.mp3"]) expect(fs.existsSync(path.join(dir, f))).toBe(true);
    expect(after.sheetUrl).toBe(`/gen/${id}/${ver}/sheet.png`);
    // the version it started from is still there: gen files are immutable
    expect(fs.existsSync(path.join(dataDir, "gen", id, path.basename(path.dirname(before.bundleUrl)), "bundle.json"))).toBe(true);
    expect(await next("/worker/polish/next")).toBeNull();
  });

  it("refuses a pass that changes how the fighter plays, and the character stays as it was", async () => {
    const bo = await signIn("Bo");
    const id = await makeOne(bo);
    const was = await entry(bo, id);
    const job = await next("/worker/polish/next");
    const res = await post(`/worker/polish/${job.id}/complete`, polished(taunted.replace("weight: 92", "weight: 93")));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/changed how it plays: stats changed/);
    expect(await entry(bo, id)).toEqual({ ...was, polishing: undefined });
    // a taunt that hits someone is no taunt
    const sneaky = await signIn("Sneaky");
    const sid = await makeOne(sneaky);
    const j2 = await next("/worker/polish/next");
    const hits = withTaunt(source, 'taunt: mv("taunt", 60, [cap([5, 9], 10, -30, 100, -20, 18, 7, 45, 40, 60)], [key(0, rest)], { cell: "taunt" })');
    const r2 = await post(`/worker/polish/${j2.id}/complete`, polished(hits));
    expect((await r2.json()).error).toMatch(/taunt has hitboxes/);
    expect((await entry(sneaky, sid)).polishing).toBeUndefined();
  });

  it("fails loudly when the character changed or went while it ran, rather than overwrite it", async () => {
    const cy = await signIn("Cy");
    const id = await makeOne(cy);
    const job = await next("/worker/polish/next");
    expect((await post(`/characters/${id}/cpu`, { cpu: { ...made.cpu, base: { revised: 1 } } })).status).toBe(200);
    const revised = await entry(cy, id);
    const res = await post(`/worker/polish/${job.id}/complete`, polished());
    expect((await res.json()).error).toMatch(/changed while its second pass ran/);
    expect(await entry(cy, id)).toEqual({ ...revised, polishing: undefined });

    const di = await signIn("Di");
    const gone = await makeOne(di);
    const j2 = await next("/worker/polish/next");
    expect((await api(`/library/${gone}`, { method: "DELETE", as: di })).status).toBe(204);
    expect((await (await post(`/worker/polish/${j2.id}/complete`, polished())).json()).error).toMatch(/deleted/);
  });

  it("waits while a character is in line, and while the generator's agent is out of usage", async () => {
    const ed = await signIn("Ed");
    const id = await makeOne(ed);
    await api("/characters", { method: "POST", as: ed, body: JSON.stringify({ png: `data:image/png;base64,${PNG}` }) });
    expect(await next("/worker/polish/next")).toBeNull();
    const firstPass = await next("/worker/jobs/next");
    const j = await next("/worker/polish/next");
    expect(j).toMatchObject({ fighterId: id });
    expect((await post(`/worker/jobs/${firstPass.id}/fail`, { error: "x" })).status).toBe(204);

    const retryAt = Date.now() + 300;
    expect((await post(`/worker/polish/${j.id}/release`, { until: retryAt, retryAt })).status).toBe(204);
    expect(await entry(ed, id)).toMatchObject({ polishing: true });
    expect(await next("/worker/polish/next")).toBeNull();
    await new Promise((r) => setTimeout(r, 400));
    // its attempt undone
    const again = await next("/worker/polish/next");
    expect(again).toMatchObject({ fighterId: id, attempts: 1 });
    expect((await post(`/worker/polish/${again.id}/fail`, { error: "the agent fell over" })).status).toBe(204);
    expect((await entry(ed, id)).polishing).toBeUndefined();
  });

  it("takes a claim never finished back once, then gives up", async () => {
    const gu = await signIn("Gu");
    const id = await makeOne(gu);
    const late = () => Date.now() + (POLISH_JOB_MINUTES + 3) * 60_000;
    expect(await next("/worker/polish/next")).toMatchObject({ fighterId: id, attempts: 1 });
    reclaimStale(late());
    expect(await entry(gu, id)).toMatchObject({ polishing: true });
    expect(await next("/worker/polish/next")).toMatchObject({ fighterId: id, attempts: 2 });
    reclaimStale(late());
    expect((await entry(gu, id)).polishing).toBeUndefined();
    expect(await next("/worker/polish/next")).toBeNull();
  });

  it("can be queued for a character that already exists, once, with the generator token", async () => {
    const id = (await (await post("/characters/import", { ...made, owner: "dev-ha", id: "gen-ha-old" })).json()).character.id;
    expect((await post("/worker/polish/queue", { fighterId: id })).status).toBe(200);
    expect((await post("/worker/polish/queue", { fighterId: id })).status).toBe(409);
    const job = await next("/worker/polish/next");
    expect(job).toMatchObject({ fighterId: id, firstPassJobId: null, hint: null });
    expect((await post(`/worker/polish/${job.id}/complete`, polished())).status).toBe(204);
    expect((await (await post("/worker/polish/queue", { fighterId: id })).json()).error).toMatch(/already has its sounds/);
    expect((await post("/worker/polish/queue", { fighterId: id, again: true })).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${port}/api/worker/polish/queue`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fighterId: id }) })).status).toBe(401);
  });

  it("is queued by ADD SOUNDS on the owner's own character from before it, ahead of backfills", async () => {
    const owner = await signIn("Hb"), other = await signIn("Hc");
    const id = (await (await post("/characters/import", { ...made, owner: "dev-hb", id: "gen-hb-old" })).json()).character.id;
    const backfill = (await (await post("/characters/import", { ...made, owner: "dev-hc", id: "gen-hc-old" })).json()).character.id;
    expect((await post("/worker/polish/queue", { fighterId: backfill })).status).toBe(200);
    const ask = (as: string) => api(`/characters/${id}/sounds`, { method: "POST", as });
    expect((await ask(other)).status).toBe(404);
    expect((await ask(owner)).status).toBe(200);
    expect(await entry(owner, id)).toMatchObject({ polishing: true });
    expect((await ask(owner)).status).toBe(409);
    const job = await next("/worker/polish/next");
    expect(job).toMatchObject({ fighterId: id });
    expect((await post(`/worker/polish/${job.id}/complete`, polished())).status).toBe(204);
    expect((await (await ask(owner)).json()).error).toMatch(/already has its sounds/);
    // the backfills waiting from before it, this one's among them, one a gap; a player's own ask doesn't wait for the gap
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const fail = async (jobId: string) => expect((await post(`/worker/polish/${jobId}/fail`, { error: "test" })).status).toBe(204);
      const rest: string[] = [];
      for (now += BACKFILL_GAP_MS; ; now += BACKFILL_GAP_MS) {
        const j = await next("/worker/polish/next");
        if (!j) break;
        rest.push(j.fighterId);
        await fail(j.id);
      }
      expect(rest).toContain(backfill);

      for (const f of rest.slice(0, 2)) expect((await post("/worker/polish/queue", { fighterId: f, again: true })).status).toBe(200);
      const first = await next("/worker/polish/next");
      expect(first).toMatchObject({ fighterId: rest[0] });
      now += BACKFILL_GAP_MS - 1;
      expect(await next("/worker/polish/next")).toBeNull();
      const asked = (await (await post("/characters/import", { ...made, owner: "dev-hb", id: "gen-hb-old2" })).json()).character.id;
      expect((await api(`/characters/${asked}/sounds`, { method: "POST", as: owner })).status).toBe(200);
      const theirs = await next("/worker/polish/next");
      expect(theirs).toMatchObject({ fighterId: asked });
      now += 1;
      const second = await next("/worker/polish/next");
      expect(second).toMatchObject({ fighterId: rest[1] });
      for (const j of [first, theirs, second]) await fail(j.id);
    } finally { clock.mockRestore(); }
  });

  it("is queued by ADD SOUNDS again when the pass failed on a character whose first pass drew a taunt", async () => {
    const owner = await signIn("Hf");
    const id = (await (await post("/characters/import", { ...made, source: taunted, cells: { ...made.cells, taunt: PNG }, owner: "dev-hf", id: "gen-hf-taunt" })).json()).character.id;
    const ask = () => api(`/characters/${id}/sounds`, { method: "POST", as: owner });
    expect((await post("/worker/polish/queue", { fighterId: id })).status).toBe(200);
    const later = Date.now() + 60 * 60_000; // past the gap after the backfills above
    const clock = vi.spyOn(Date, "now").mockImplementation(() => later);
    const failed = await next("/worker/polish/next").finally(() => clock.mockRestore());
    expect(failed).toMatchObject({ fighterId: id });
    expect((await post(`/worker/polish/${failed.id}/fail`, { error: "the agent fell over" })).status).toBe(204);
    expect((await ask()).status).toBe(200);
    const job = await next("/worker/polish/next");
    expect(job).toMatchObject({ fighterId: id });
    expect((await post(`/worker/polish/${job.id}/complete`, polished())).status).toBe(204);
    expect((await (await ask()).json()).error).toMatch(/already has its sounds/);
  });

  it("is queued by ADD SOUNDS on a character the player saved", async () => {
    const saver = await signIn("Hd");
    await signIn("He");
    const id = (await (await post("/characters/import", { ...made, owner: "dev-he", id: "gen-he-old" })).json()).character.id;
    const ask = () => api(`/characters/${id}/sounds`, { method: "POST", as: saver });
    expect((await ask()).status).toBe(404);
    expect((await api(`/library/saved/${id}`, { method: "POST", as: saver })).status).toBe(200);
    expect((await ask()).status).toBe(200);
    const job = await next("/worker/polish/next");
    expect(job).toMatchObject({ fighterId: id });
    expect((await post(`/worker/polish/${job.id}/fail`, { error: "test" })).status).toBe(204);
  });
});

describe("whether a second pass can resume the character's first-pass session", () => {
  it("only when this machine still has the session, run in the same folder", async () => {
    const { resumable, sessionFile } = await import("../generator/polish");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "sb-resume-"));
    process.env.CLAUDE_CONFIG_DIR = path.join(root, "claude");
    const runs = path.join(root, "runs"), wt = (id: string) => path.join(root, "generator-worktrees", id);
    try {
      expect(resumable(null, runs, wt)).toEqual({ why: expect.stringMatching(/no first-pass job/) });
      expect(resumable("abc", runs, wt)).toEqual({ why: expect.stringMatching(/no run folder/) });
      fs.mkdirSync(path.join(runs, "abc"), { recursive: true });
      fs.writeFileSync(path.join(runs, "abc", "report.json"), JSON.stringify({ sessionId: "s-1" }));
      expect(resumable("abc", runs, wt)).toEqual({ why: expect.stringMatching(/session s-1 is gone/) });
      const file = sessionFile(wt("abc"), "s-1");
      expect(path.basename(path.dirname(file))).toBe(wt("abc").replace(/[^a-zA-Z0-9]/g, "-"));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `{"type":"x"}\n{"type":"user","cwd":"/elsewhere"}\n`);
      expect(resumable("abc", runs, wt)).toEqual({ why: expect.stringMatching(/ran in \/elsewhere/) });
      fs.writeFileSync(file, `{"type":"x"}\n{"type":"user","cwd":${JSON.stringify(wt("abc"))}}\n`);
      expect(resumable("abc", runs, wt)).toEqual({ sessionId: "s-1", cwd: wt("abc") });
    } finally {
      delete process.env.CLAUDE_CONFIG_DIR;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

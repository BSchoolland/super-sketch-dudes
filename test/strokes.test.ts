import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { attachAuth } from "../server/auth";
import { attachCharacterJobs, forgetGenerated } from "../server/character-jobs";
import { attachCharacters } from "../server/characters";
import { initLibrary } from "../server/library";
import { initEvents } from "../server/events";
import { storeStrokes, strokesFileOf } from "../server/strokes";
import { parseStrokes, strokesOf, STROKES_MAX_POINTS, STROKES_VERSION, type Strokes, type StrokesMark } from "../shared/strokes";

const TOKEN = "t0k";
const PAD = 768;
let server: http.Server, port: number, dataDir: string, strokesDir: string;
const png1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const api = (p: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}/api${p}`, { ...init, headers: { "x-generator-token": TOKEN, "content-type": "application/json", ...(init?.headers ?? {}) } });
const devSession = async (name: string) => (await (await api("/auth/dev", { method: "POST", body: JSON.stringify({ name }) })).json()) as { session: string; player: { id: string } };
const create = async (session: string, strokes: unknown) => api("/characters", { method: "POST", headers: { "x-session": session }, body: JSON.stringify({ png: `data:image/png;base64,${png1x1}`, strokes }) });
const readStored = (id: string) => JSON.parse(zlib.gunzipSync(fs.readFileSync(strokesFileOf(strokesDir, id))).toString("utf8")) as Strokes;

/** A plausible character: a few dozen hand-drawn strokes of ~80 points each, a couple of fills, an eraser pass. */
function typicalDrawing(): Strokes {
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const marks: (StrokesMark | "clear")[] = [];
  for (let s = 0; s < 40; s++) {
    let x = 200 + rand() * 368, y = 150 + rand() * 468;
    const points: number[] = [];
    for (let i = 0; i < 80; i++) { x += (rand() - 0.5) * 9; y += (rand() - 0.5) * 9; points.push(x, y); }
    marks.push({ kind: s % 13 === 12 ? "eraser" : "pen", color: "#292722", width: 18 * 1.5, points });
  }
  marks.push({ kind: "fill", x: 384, y: 300, color: "#e4483f" }, { kind: "fill", x: 390, y: 500, color: "#287ad4" });
  return strokesOf(marks, PAD);
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-strokes-"));
  strokesDir = path.join(dataDir, "strokes");
  const app = express();
  app.use(express.json({ limit: "4mb" }));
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
afterAll(() => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

describe("the pad's strokes record", () => {
  it("keeps strokes, clears, fill seeds and picture sources, never pixels, with points to a tenth", () => {
    const pixels = { w: 1, h: 1, data: new Uint8ClampedArray(4) };
    const marks = [
      { kind: "picture" as const, source: "gen-abc-123456", pixels },
      { kind: "pen" as const, color: "#292722", width: 27.000001, points: [10.04, 20.06, 11.55, -3.21] },
      "clear" as const,
      { kind: "fill" as const, x: 5, y: 6, color: "#e4483f", px: { x: 0, y: 0, w: 1, h: 1, data: new Uint8ClampedArray(4) } },
      { kind: "eraser" as const, color: "#292722", width: 40, points: [1, 2] },
      { kind: "picture" as const, source: null, pixels },
    ];
    const s = strokesOf(marks, PAD);
    expect(s).toEqual({
      version: STROKES_VERSION, size: PAD,
      marks: [
        { kind: "picture", source: "gen-abc-123456" },
        { kind: "pen", color: "#292722", width: 27, points: [10, 20.1, 11.6, -3.2] },
        { kind: "clear" },
        { kind: "fill", x: 5, y: 6, color: "#e4483f" },
        { kind: "eraser", color: "#292722", width: 40, points: [1, 2] },
        { kind: "picture", source: null },
      ],
    });
    expect(parseStrokes(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });

  it("a typical drawing's file is small", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-strokes-size-"));
    const r = storeStrokes(dir, "gen-size-1", typicalDrawing());
    expect(r.stored).toBeLessThan(r.bytes / 2);
    expect(r.stored).toBeLessThan(40_000);
    fs.rmSync(dir, { recursive: true });
  });
});

describe("strokes validation", () => {
  const ok = (marks: unknown[]) => ({ version: STROKES_VERSION, size: PAD, marks });
  it.each([
    ["not an object", 5, /not an object/],
    ["a wrong version", { version: 99, size: PAD, marks: [] }, /version/],
    ["no marks", { version: STROKES_VERSION, size: PAD }, /marks/],
    ["an unknown kind", ok([{ kind: "spray" }]), /unknown kind/],
    ["odd points", ok([{ kind: "pen", color: "#000000", width: 4, points: [1, 2, 3] }]), /pairs/],
    ["a NaN point", ok([{ kind: "pen", color: "#000000", width: 4, points: [1, null] }]), /numbers near the pad/],
    ["a point far off the pad", ok([{ kind: "pen", color: "#000000", width: 4, points: [1, 1e9] }]), /numbers near the pad/],
    ["a bad colour", ok([{ kind: "pen", color: "red", width: 4, points: [1, 2] }]), /#rrggbb/],
    ["a zero width", ok([{ kind: "pen", color: "#000000", width: 0, points: [1, 2] }]), /width/],
    ["a fill off the pad", ok([{ kind: "fill", x: 768, y: 0, color: "#000000" }]), /seed/],
    ["a picture with a path for a source", ok([{ kind: "picture", source: "../../etc/passwd" }]), /source/],
    ["too many points", ok([{ kind: "pen", color: "#000000", width: 4, points: new Array((STROKES_MAX_POINTS + 1) * 2).fill(1) }]), /more than/],
  ])("refuses %s", (_, raw, why) => {
    const r = parseStrokes(raw);
    expect(typeof r).toBe("string");
    expect(r).toMatch(why);
  });

  it("drops fields it doesn't know", () => {
    expect(parseStrokes({ ...ok([{ kind: "clear", pixels: [1, 2, 3] }]), extra: "x" })).toEqual(ok([{ kind: "clear" }]));
  });

  it("refuses more than 2 MB before reading the marks", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-strokes-cap-"));
    const huge = ok([{ kind: "picture", source: null, junk: "x".repeat(2_000_001) }]);
    expect(() => storeStrokes(dir, "gen-cap-1", huge)).toThrow(/at most 2000000/);
    expect(fs.existsSync(strokesFileOf(dir, "gen-cap-1"))).toBe(false);
    fs.rmSync(dir, { recursive: true });
  });
});

describe("strokes sent with a drawing", () => {
  it("are kept gzipped outside the public /gen, beside nothing the moderators read", async () => {
    const dev = await devSession("Stroker");
    const sent = typicalDrawing();
    const r = await create(dev.session, sent);
    expect(r.status).toBe(200);
    const { character } = await r.json();
    expect(readStored(character.id)).toEqual(sent);
    expect(fs.existsSync(path.join(dataDir, "gen", "drawings", `${character.id}.png`))).toBe(true);
    expect(fs.readdirSync(path.join(dataDir, "gen", "drawings")).filter((f) => f.startsWith(character.id))).toEqual([`${character.id}.png`]);
  });

  it("bad or missing ones don't stop the character, and nothing is written for them", async () => {
    const dev = await devSession("Scribbler");
    for (const strokes of [{ version: 1, size: PAD, marks: [{ kind: "spray" }] }, undefined]) {
      const r = await create(dev.session, strokes);
      expect(r.status).toBe(200);
      const { character } = await r.json();
      expect(character.status).toBe("queued");
      expect(fs.existsSync(strokesFileOf(strokesDir, character.id))).toBe(false);
    }
  });

  it("are deleted with the drawing", async () => {
    const dev = await devSession("Leaver");
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) ids.push((await (await create(dev.session, typicalDrawing())).json()).character.id);
    for (const id of ids) expect(fs.existsSync(strokesFileOf(strokesDir, id))).toBe(true);
    // the character generator has to let go of them first
    for (;;) {
      const next = await api("/worker/jobs/next");
      if (next.status === 204) break;
      await api(`/worker/jobs/${(await next.json()).id}/fail`, { method: "POST", body: JSON.stringify({ error: "test" }) });
    }
    forgetGenerated(dev.player.id, ids);
    for (const id of ids) {
      expect(fs.existsSync(strokesFileOf(strokesDir, id))).toBe(false);
      expect(fs.existsSync(path.join(dataDir, "gen", "drawings", `${id}.png`))).toBe(false);
    }
  });
});

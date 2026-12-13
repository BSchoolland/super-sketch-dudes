import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { migrateDataNames } from "../server/data-names";
import { FactStore } from "../server/facts";
import { parseRecord } from "../shared/wide";
import { legacyWorkerRoutes, requireToken } from "../server/worker-auth";
import { legacyPageCalls } from "../server/legacy-pages";

/** What keeps a site, its worker and open pages from before forge became generator working across that deploy. */
const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
const dirs: string[] = [];
const tmp = (): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "sb-rename-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe("the data files' old names", () => {
  it("move to the new ones, each leaving a symlink that reads the same file, once", () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "forge-jobs.json"), '[{"id":"a"}]');
    fs.writeFileSync(path.join(dir, "forge-budget.json"), '{"weekly":350}');
    fs.mkdirSync(path.join(dir, "map-forge"));
    fs.writeFileSync(path.join(dir, "map-forge", "m1.png"), "png");
    const lines: string[] = [];
    migrateDataNames(dir, (l) => lines.push(l));
    expect(lines).toHaveLength(3);
    expect(fs.readFileSync(path.join(dir, "character-jobs.json"), "utf8")).toBe('[{"id":"a"}]');
    expect(fs.readlinkSync(path.join(dir, "forge-jobs.json"))).toBe("character-jobs.json");
    expect(fs.readFileSync(path.join(dir, "forge-budget.json"), "utf8")).toBe('{"weekly":350}');
    expect(fs.readFileSync(path.join(dir, "map-forge", "m1.png"), "utf8")).toBe("png");
    expect(fs.lstatSync(path.join(dir, "map-drawings")).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(dir, "forge-outage.json"))).toBe(false);

    migrateDataNames(dir, (l) => lines.push(l));
    expect(lines).toHaveLength(3);
  });

  it("refuse to start when an old and a new one are both real files, or an old symlink points elsewhere", () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "forge-jobs.json"), "[]");
    fs.writeFileSync(path.join(dir, "character-jobs.json"), "[]");
    expect(() => migrateDataNames(dir, () => {})).toThrow(/both exist/);

    const other = tmp();
    fs.writeFileSync(path.join(other, "elsewhere.json"), "{}");
    fs.symlinkSync("elsewhere.json", path.join(other, "forge-budget.json"));
    expect(() => migrateDataNames(other, () => {})).toThrow(/not to generator-budget\.json/);
  });
});

describe("the facts' forges table", () => {
  const OLD = "CREATE TABLE forges (id TEXT PRIMARY KEY, t0 INTEGER NOT NULL, t1 INTEGER NOT NULL, owner TEXT NOT NULL, fighter TEXT, origin TEXT, done INTEGER NOT NULL); CREATE INDEX forges_t0 ON forges(t0);";
  const tables = (s: FactStore) => (s.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'forges%' OR name LIKE 'generations%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);

  it("is renamed generations, rows and all", () => {
    const file = path.join(tmp(), "facts.db");
    const old = new DatabaseSync(file);
    old.exec(OLD);
    old.exec("INSERT INTO forges VALUES ('f1', 1, 2, 'guest-a', 'gen-x', 'drawn', 1)");
    old.close();
    const store = new FactStore(file);
    expect(tables(store)).toEqual(["generations", "generations_t0"]);
    expect(store.db.prepare("SELECT id, done FROM generations").all()).toEqual([{ id: "f1", done: 1 }]);
    store.db.close();
    expect(tables(new FactStore(file))).toEqual(["generations", "generations_t0"]);
  });

  it("is merged into generations when a rolled-back build left both", () => {
    const file = path.join(tmp(), "facts.db");
    new FactStore(file).db.close();
    const db = new DatabaseSync(file);
    db.exec(OLD);
    db.exec("INSERT INTO generations VALUES ('f1', 1, 2, 'guest-a', NULL, 'drawn', 0)");
    db.exec("INSERT INTO forges VALUES ('f1', 1, 5, 'guest-a', 'gen-x', 'drawn', 1), ('f2', 3, 4, 'guest-b', NULL, 'drawn', 0)");
    db.close();
    const store = new FactStore(file);
    expect(tables(store)).toEqual(["generations", "generations_t0"]);
    expect(store.db.prepare("SELECT id, t1, fighter, done FROM generations ORDER BY id").all()).toEqual([
      { id: "f1", t1: 5, fighter: "gen-x", done: 1 },
      { id: "f2", t1: 4, fighter: null, done: 0 },
    ]);
  });
});

describe("events written before the rename", () => {
  it("read as generation events, and the screen that watched one as GeneratingScreen", () => {
    expect(parseRecord(JSON.stringify({ kind: "forge", business: {} })).kind).toBe("generation");
    const s = parseRecord(JSON.stringify({ kind: "session", business: { screens: [["TitleScreen", 0], ["ForgeScreen", 30]] } }));
    expect(s.business.screens).toEqual([["TitleScreen", 0], ["GeneratingScreen", 30]]);
  });
});

describe("callers from before the rename", () => {
  async function site() {
    const app = express();
    const api = express.Router();
    api.get("/worker/jobs/next", (req, res) => { if (requireToken(req, res, "tok")) res.json({ id: "j1" }); });
    api.get("/library", (_req, res) => res.json({ characters: [], standing: { wall: null } }));
    api.get("/maps", (_req, res) => res.json({ maps: [{ id: "m1", status: "making" }, { id: "m2", status: "ready" }] }));
    api.post("/maps/:id/retry", (req, res) => res.json({ id: req.params.id, status: "making" }));
    app.use(legacyWorkerRoutes, legacyPageCalls);
    app.use(["/api", "/play/api"], api);
    const server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    return { server, get: (p: string, headers: Record<string, string> = {}) => fetch(`${base}${p}`, { headers }), post: (p: string) => fetch(`${base}${p}`, { method: "POST" }) };
  }

  it("the old worker: /api/forge/ routes and the x-forge-token header", async () => {
    const s = await site();
    try {
      expect(await (await s.get("/api/forge/jobs/next", { "x-forge-token": "tok" })).json()).toEqual({ id: "j1" });
      expect(await (await s.get("/play/api/forge/jobs/next", { "x-forge-token": "tok" })).json()).toEqual({ id: "j1" });
      expect((await s.get("/api/forge/jobs/next", { "x-forge-token": "nope" })).status).toBe(401);
      expect((await s.get("/api/worker/jobs/next", { "x-generator-token": "tok" })).status).toBe(200);
    } finally { s.server.close(); }
  });

  it("an open page: /api/map-forge with maps being made as forging, and the standing as forge too", async () => {
    const s = await site();
    try {
      expect(await (await s.get("/api/map-forge")).json()).toEqual({ maps: [{ id: "m1", status: "forging" }, { id: "m2", status: "ready" }] });
      expect(await (await s.post("/api/map-forge/m1/retry")).json()).toEqual({ id: "m1", status: "forging" });
      expect(await (await s.get("/api/maps")).json()).toEqual({ maps: [{ id: "m1", status: "making" }, { id: "m2", status: "ready" }] });
      expect(await (await s.get("/api/library")).json()).toEqual({ characters: [], standing: { wall: null }, forge: { wall: null } });
    } finally { s.server.close(); }
  });
});

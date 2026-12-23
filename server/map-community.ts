import fs from "node:fs";
import path from "node:path";
import type express from "express";
import type { RoomMap } from "../shared/lobby";
import { MAP_SORTS, type CommunityMap, type MapSort } from "../shared/map-community";
import { playerOf } from "./auth";
import { staffIds } from "./budget";
import { made, mapJob, mapJobsOf, mapsChanged, offerable, offerableMaps, roomMapOf, type MapJob } from "./map-jobs";

/**
 * MAPS' COMMUNITY: everyone's offerable maps under BEST (Ben's picks, then the most saved), MOST SAVED and NEWEST, and
 * SAVE, which puts someone else's map in the player's MINE and offers it in the rooms they're in like their own.
 */
const COMMUNITY_MAPS = 200;

/** player id → map id → when they saved it */
const saves = new Map<string, Map<string, number>>();
let best: string[] = [];
/** player id → map id → when they starred it: their own made maps and the ones they saved */
const favorites = new Map<string, Map<string, number>>();
let savesFile = "", bestFile = "", favoritesFile = "";

const persistSaves = (): void => {
  if (savesFile) fs.writeFileSync(savesFile, JSON.stringify(Object.fromEntries([...saves].map(([p, m]) => [p, Object.fromEntries(m)]))));
};
const persistBest = (): void => { if (bestFile) fs.writeFileSync(bestFile, JSON.stringify(best)); };
const persistFavorites = (): void => {
  if (favoritesFile) fs.writeFileSync(favoritesFile, JSON.stringify(Object.fromEntries([...favorites].map(([p, m]) => [p, Object.fromEntries(m)]))));
};
const starredFirst = (player: string) => (a: MapJob, b: MapJob): number =>
  (favorites.get(player)?.get(b.id) ?? 0) - (favorites.get(player)?.get(a.id) ?? 0);

const saveCount = (): Map<string, number> => {
  const n = new Map<string, number>();
  for (const m of saves.values()) for (const id of m.keys()) n.set(id, (n.get(id) ?? 0) + 1);
  return n;
};

/** The offerable maps a player saved, newest save first. */
export function savedMapsOf(player: string): MapJob[] {
  const mine = saves.get(player);
  if (!mine) return [];
  return [...mine].sort((a, b) => b[1] - a[1]).flatMap(([id]) => { const job = mapJob(id); return job && offerable(job) ? [job] : []; });
}

/**
 * The maps a room offers: each member's made maps, newest first, then the ones they saved, their favorites ahead of
 * both, member by member (a player in the room twice counts once, a map twice is offered once). A held map is its maker's alone, so it's on offer only while
 * they're the room's one member.
 */
export function roomMaps(members: readonly string[]): RoomMap[] {
  const players = [...new Set(members)];
  const offered = members.length === 1 ? made : offerable;
  const out: RoomMap[] = [], seen = new Set<string>();
  for (const owner of players) {
    for (const job of [...mapJobsOf(owner).filter(offered), ...savedMapsOf(owner)].sort(starredFirst(owner))) {
      if (seen.has(job.id)) continue;
      seen.add(job.id);
      out.push(roomMapOf(job));
    }
  }
  return out;
}

function ranked(sort: MapSort): MapJob[] {
  const count = saveCount(), newest = (a: MapJob, b: MapJob) => b.createdAt - a.createdAt;
  const maps = offerableMaps();
  if (sort === "newest") return maps.sort(newest);
  const bySaves = maps.sort((a, b) => (count.get(b.id) ?? 0) - (count.get(a.id) ?? 0) || newest(a, b));
  if (sort === "saved") return bySaves;
  const picked = best.flatMap((id) => bySaves.filter((j) => j.id === id));
  return [...picked, ...bySaves.filter((j) => !best.includes(j.id))];
}

function asCommunity(job: MapJob, caller: string, count: Map<string, number>): CommunityMap {
  const room = roomMapOf(job);
  return {
    ...room, description: job.description ?? "", createdAt: job.createdAt,
    saves: count.get(job.id) ?? 0, saved: !!saves.get(caller)?.has(job.id), best: best.includes(job.id),
  };
}

/** The maps a player offers everyone, newest first, as `caller` sees them. */
export function listedMapsOf(owner: string, caller: string): CommunityMap[] {
  const count = saveCount();
  return mapJobsOf(owner).filter(offerable).map((j) => asCommunity(j, caller, count));
}

export function attachMapCommunity(api: express.Router, opts: { dataDir: string }): void {
  savesFile = path.join(opts.dataDir, "map-saves.json");
  bestFile = path.join(opts.dataDir, "map-best.json");
  favoritesFile = path.join(opts.dataDir, "map-favorites.json");
  saves.clear(); best = []; favorites.clear();
  if (fs.existsSync(savesFile)) {
    for (const [p, m] of Object.entries(JSON.parse(fs.readFileSync(savesFile, "utf8")) as Record<string, Record<string, number>>)) saves.set(p, new Map(Object.entries(m)));
  }
  if (fs.existsSync(bestFile)) best = JSON.parse(fs.readFileSync(bestFile, "utf8")) as string[];
  if (fs.existsSync(favoritesFile)) {
    for (const [p, m] of Object.entries(JSON.parse(fs.readFileSync(favoritesFile, "utf8")) as Record<string, Record<string, number>>)) favorites.set(p, new Map(Object.entries(m)));
  }

  const listed = (req: express.Request, res: express.Response): MapJob | null => {
    const job = mapJob(req.params.id);
    if (!job || !offerable(job)) { res.status(404).json({ error: "no such map" }); return null; }
    return job;
  };

  api.get("/maps/community", (req, res) => {
    const sort = req.query.sort === undefined ? "best" : MAP_SORTS.find((s) => s === req.query.sort);
    if (!sort) return res.status(400).json({ error: `sort is ${MAP_SORTS.join(", ")}` });
    const caller = playerOf(req)?.id ?? "", count = saveCount();
    res.json({ maps: ranked(sort).slice(0, COMMUNITY_MAPS).map((j) => asCommunity(j, caller, count)), picker: staffIds().has(caller) });
  });

  // one map, for a share link
  api.get("/maps/community/:id", (req, res) => {
    const job = listed(req, res);
    if (job) res.json({ map: asCommunity(job, playerOf(req)?.id ?? "", saveCount()) });
  });

  // the maps the caller saved, for their MINE
  api.get("/maps/saved", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    const count = saveCount();
    res.json({ maps: savedMapsOf(player.id).map((j) => asCommunity(j, player.id, count)) });
  });

  for (const [method, on] of [["post", true], ["delete", false]] as const) {
    api[method]("/maps/saved/:id", (req, res) => {
      const player = playerOf(req);
      if (!player) return res.status(401).json({ error: "not signed in" });
      const job = on ? listed(req, res) : mapJob(req.params.id);
      if (on && !job) return;
      if (on && job!.owner === player.id) return res.status(409).json({ error: "it's your own map" });
      const mine = saves.get(player.id) ?? new Map<string, number>();
      if (on) mine.set(req.params.id, Date.now());
      else mine.delete(req.params.id);
      saves.set(player.id, mine);
      persistSaves();
      mapsChanged(player.id);
      res.json({ saved: on });
    });
  }

  // FAVORITE: the caller's starred maps, by id, with when
  api.get("/maps/favorites", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    res.json({ favorites: Object.fromEntries(favorites.get(player.id) ?? []) });
  });

  // { favorite: true } stars one of the caller's own made maps or one they saved; false unstars it
  api.post("/maps/:id/favorite", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    if (typeof req.body?.favorite !== "boolean") return res.status(400).json({ error: "favorite: true or false" });
    const job = mapJob(req.params.id);
    const theirs = !!job && made(job) && (job.owner === player.id || !!saves.get(player.id)?.has(job.id));
    if (!theirs) return res.status(404).json({ error: "not one of your maps or one you saved" });
    const mine = favorites.get(player.id) ?? new Map<string, number>();
    if (req.body.favorite) mine.set(job!.id, Date.now());
    else mine.delete(job!.id);
    favorites.set(player.id, mine);
    persistFavorites();
    mapsChanged(player.id);
    res.json({ favorite: req.body.favorite });
  });

  // staff pick what leads BEST: { best: true } puts it first, false drops it
  api.post("/maps/community/:id/best", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    if (!staffIds().has(player.id)) return res.status(403).json({ error: "only admins pick BEST" });
    if (typeof req.body?.best !== "boolean") return res.status(400).json({ error: "best: true or false" });
    if (!listed(req, res)) return;
    best = best.filter((id) => id !== req.params.id);
    if (req.body.best) best.unshift(req.params.id);
    persistBest();
    res.json({ best: req.body.best });
  });
}

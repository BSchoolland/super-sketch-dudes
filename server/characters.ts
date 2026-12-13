import fs from "node:fs";
import path from "node:path";
import type express from "express";
import { COMMUNITY_PAGE, COMMUNITY_SORTS, DRAW_PNG_MAX_BYTES, isGuest, HINT_DESCRIPTION_MAX, HINT_NAME_MAX, FEATURED, FEATURED_PER_CREATOR, brawlWeight, type CommunityCharacter, type FeaturedCharacter } from "../shared/account";
import { playerOf } from "./auth";
import type { WideEvent } from "../shared/wide";
import type { LibraryEntry } from "../shared/account";
import { drawingUrlOf, enqueueJob, entryOf, jobOf, newFighterId, retryJob, reviseCharacter, standingOf, storeCharacter } from "./forge";
import { admit, staffIds } from "./budget";
import { closeGift, giftOf } from "./bonus";
import { countSave, refillDrawings, spendDrawing } from "./bounties";
import { clientIp } from "./school";
import { favoritesOf, setFavorite, isListed, communityCharacters, rankedCommunity, bestIds, lookOf, saveCount, setBest, setLooks, dummyEntry, everyCharacter, findCharacter, libraryOf, removeCharacter, saveCharacter, savedOf, setDummy, setPublic, setStarters, starterEntries, starterIds, setHeld, takeDown, unsaveCharacter, upsertCharacter } from "./library";
import { HOUSE_ROSTER } from "../shared/house";
import { drawWeighted } from "./weighted";

/** The character creator and the library, over HTTP, for signed-in players. */
export function attachCharacters(api: express.Router, forgeToken = "", dataDir = ""): void {
  api.get("/library", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    res.json({ player, characters: libraryWithSaves(player.id), forge: standingOf(player, clientIp(req)) });
  });

  // someone else's public character into your library, by reference
  api.post("/library/saved/:id", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    const id = req.params.id;
    const listed = communityCharacters().find((c) => c.entry.id === id);
    if (!listed) return res.status(404).json({ error: "no such public character" });
    if (listed.entry.owner === player.id) return res.status(400).json({ error: "that one's yours" });
    if (saveCharacter(player.id, id)) countSave(player.id, id);
    res.json({ saved: true });
  });
  api.delete("/library/saved/:id", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    if (!unsaveCharacter(player.id, req.params.id)) return res.status(404).json({ error: "not saved" });
    res.json({ saved: false });
  });

  // a star on any ready character in your library (yours, saved, a starter): favorites lead the library
  api.post("/library/favorites/:id", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    if (!libraryWithSaves(player.id).some((c) => c.id === req.params.id && c.status === "ready")) return res.status(404).json({ error: "not in your library" });
    setFavorite(player.id, req.params.id, true);
    res.json({ favorite: true });
  });
  api.delete("/library/favorites/:id", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    setFavorite(player.id, req.params.id, false);
    res.json({ favorite: false });
  });

  // { public } on one of your own characters
  api.patch("/library/:id", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    const body = req.body ?? {};
    const keys = Object.keys(body);
    if (keys.length !== 1 || keys[0] !== "public") return res.status(400).json({ error: "send public" });
    const on = body.public;
    if (typeof on !== "boolean") return res.status(400).json({ error: "public must be true or false" });
    const entry = setPublic(player.id, req.params.id, on);
    if (!entry) return res.status(404).json({ error: "not in your library" });
    res.json({ character: entry });
  });

  // everyone's public characters, a page at a time: the hand-picked ones then the best scored, or newest first; `q` keeps the ones whose name has it in
  api.get("/characters/community", (req, res) => {
    const sort = req.query.sort === undefined ? "best" : COMMUNITY_SORTS.find((s) => s === req.query.sort);
    if (!sort) return res.status(400).json({ error: `sort is ${COMMUNITY_SORTS.join(", ")}` });
    const page = Math.max(0, Math.floor(Number(req.query.page) || 0));
    const caller = playerOf(req)?.id ?? "";
    const saved = new Set(caller ? savedOf(caller).map((e) => e.id) : []);
    const q = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";
    const picks = bestIds();
    const all = rankedCommunity(sort).filter(({ entry }) => !q || (entry.name ?? "").toLowerCase().includes(q));
    const characters = all.slice(page * COMMUNITY_PAGE, (page + 1) * COMMUNITY_PAGE).map((c) => asCommunity(c, caller, saved, picks));
    res.json({ characters, pages: Math.ceil(all.length / COMMUNITY_PAGE), picker: staffIds().has(caller) });
  });

  // one public character, for a fighter clicked in the title-screen brawl
  api.get("/characters/community/:id", (req, res) => {
    const listed = communityCharacters().find((c) => c.entry.id === req.params.id);
    if (!listed) return res.status(404).json({ error: "no such public character" });
    const caller = playerOf(req)?.id ?? "";
    res.json({ character: asCommunity(listed, caller, new Set(caller ? savedOf(caller).map((e) => e.id) : []), bestIds()) });
  });

  // staff pick what leads BEST: { best: true } puts it first, false drops it
  api.post("/characters/community/:id/best", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    if (!staffIds().has(player.id)) return res.status(403).json({ error: "only admins pick BEST" });
    if (typeof req.body?.best !== "boolean") return res.status(400).json({ error: "best: true or false" });
    if (!communityCharacters().some((c) => c.entry.id === req.params.id)) return res.status(404).json({ error: "no such public character" });
    setBest(req.params.id, req.body.best);
    res.json({ best: req.body.best });
  });

  // the most played community characters, at most FEATURED_PER_CREATOR from any one player, and how many players have made: the release card
  api.get("/characters/featured", (_req, res) => {
    const perCreator = new Map<string, number>();
    const characters: FeaturedCharacter[] = [];
    for (const { entry: e } of communityCharacters().sort((a, b) => b.plays - a.plays)) {
      const n = perCreator.get(e.owner) ?? 0;
      if (n >= FEATURED_PER_CREATOR) continue;
      perCreator.set(e.owner, n + 1);
      characters.push({ id: e.id, drawingUrl: e.drawingUrl, bundleUrl: e.bundleUrl! });
      if (characters.length === FEATURED) break;
    }
    res.json({ characters, made: everyCharacter().filter((c) => !starterIds().includes(c.id)).length });
  });

  // reference fighters every player starts with; the forge token sets the list
  api.get("/starters", (_req, res) => res.json({ ids: starterIds(), characters: starterEntries() }));
  api.post("/starters", (req, res) => {
    if (!forgeToken || req.get("x-forge-token") !== forgeToken) return res.status(401).json({ error: "bad token" });
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : null;
    if (!ids) return res.status(400).json({ error: "ids required" });
    try { res.json({ ids: setStarters(ids) }); } catch (e) { res.status(404).json({ error: (e as Error).message }); }
  });

  // how cool characters look, 1 to 10; the forge token adds or replaces grades: { looks: { <id>: <grade> } }
  api.post("/looks", (req, res) => {
    if (!forgeToken || req.get("x-forge-token") !== forgeToken) return res.status(401).json({ error: "bad token" });
    const looks = req.body?.looks;
    if (!looks || typeof looks !== "object" || Array.isArray(looks)) return res.status(400).json({ error: "looks required" });
    try { setLooks(looks as Record<string, number>); res.json({ graded: Object.keys(looks).length }); } catch (e) { res.status(400).json({ error: (e as Error).message }); }
  });

  // the practice dummy; the forge token picks which character it is
  api.get("/dummy", (_req, res) => res.json({ character: dummyEntry() }));
  api.post("/dummy", (req, res) => {
    if (!forgeToken || req.get("x-forge-token") !== forgeToken) return res.status(401).json({ error: "bad token" });
    if (typeof req.body?.id !== "string") return res.status(400).json({ error: "id required" });
    try { setDummy(req.body.id); res.json({ character: dummyEntry() }); } catch (e) { res.status(404).json({ error: (e as Error).message }); }
  });

  api.delete("/library/:id", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    if (starterIds().includes(req.params.id)) return res.status(403).json({ error: "that one is everyone's" });
    if (!removeCharacter(player.id, req.params.id)) return res.status(404).json({ error: "not in your library" });
    res.status(204).end();
  });

  // a moderator taking a character down, from its owner and everyone who saved it
  api.post("/characters/:id/take-down", (req, res) => {
    if (!forgeToken || req.get("x-forge-token") !== forgeToken) return res.status(401).json({ error: "bad token" });
    if (starterIds().includes(req.params.id)) return res.status(403).json({ error: "that one is everyone's" });
    if (!takeDown(req.params.id)) return res.status(404).json({ error: "no such character" });
    res.status(204).end();
  });

  // the auto moderator holding a character out of COMMUNITY and the menu brawl, and Ben releasing it
  for (const [route, held] of [["hold", true], ["release", false]] as const) {
    api.post(`/characters/:id/${route}`, (req, res) => {
      if (!forgeToken || req.get("x-forge-token") !== forgeToken) return res.status(401).json({ error: "bad token" });
      if (!setHeld(req.params.id, held)) return res.status(404).json({ error: "no such character" });
      res.status(204).end();
    });
  }

  // { png: <data URL>, strokes? (shared/strokes.ts), name?, description? } -> the new library entry, queued for the forge
  api.post("/characters", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    const png = typeof req.body?.png === "string" ? decodePng(req.body.png) : null;
    if (!png) return res.status(400).json({ error: "drawing must be a PNG data URL" });
    if (png.length > DRAW_PNG_MAX_BYTES) return res.status(400).json({ error: "drawing too large" });
    const name = String(req.body?.name ?? "").replace(/[^\w .'!?-]/g, "").trim().slice(0, HINT_NAME_MAX).toUpperCase();
    const description = String(req.body?.description ?? "").replace(/\s+/g, " ").trim().slice(0, HINT_DESCRIPTION_MAX);
    const hint = name || description ? { name, description } : null;
    if (req.body?.public !== undefined && typeof req.body.public !== "boolean") return res.status(400).json({ error: "public must be true or false" });
    const event = res.locals.event as WideEvent | undefined;
    const ip = clientIp(req);
    const before = standingOf(player, ip);
    const admitted = admit(before);
    event?.set("allowance", "refused" in admitted ? { refused: admitted.refused } : admitted.allowance);
    if ("refused" in admitted) return res.status(429).json({ error: admitted.refused, forge: before });
    const job = enqueueJob({ fighterId: newFighterId(player.id.replace(/\W+/g, "").slice(-4) || "p"), player, ip, allowance: admitted.allowance, png, strokes: req.body?.strokes, origin: "creator", hint, public: req.body?.public ?? true, parent: event?.trace ?? null });
    if (admitted.allowance !== "bonus") spendDrawing(player.id);
    event?.set("forge", `f-${job.id}`);
    res.json({ character: entryOf(job), forge: standingOf(player, ip) });
  });

  // staff only: a full pile of drawings, to try things
  api.post("/characters/allowance/reset", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    if (!staffIds().has(player.id)) return res.status(403).json({ error: "only admins can reset their limit" });
    refillDrawings(player.id);
    res.json({ forge: standingOf(player, clientIp(req)) });
  });

  // the player closed their bonus grant's card: it doesn't show again
  api.post("/characters/bonus/close", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    if (!giftOf(player.id)) return res.status(409).json({ error: "no bonus card to close" });
    closeGift(player.id);
    res.json({ forge: standingOf(player, clientIp(req)) });
  });

  // TRY AGAIN on a character that failed through no fault of the player's: forged once more, free
  api.post("/characters/:id/retry", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    const event = res.locals.event as WideEvent | undefined;
    const job = retryJob(player, req.params.id, event?.trace ?? null);
    if (typeof job === "string") return res.status(409).json({ error: job });
    event?.set("forge", `f-${job.id}`);
    res.json({ character: entryOf(job), forge: standingOf(player, clientIp(req)) });
  });

  // the forge token's holder sends a player's failed character back, as the player's own free retry would
  api.post("/characters/:id/requeue", (req, res) => {
    if (!forgeToken || req.get("x-forge-token") !== forgeToken) return res.status(401).json({ error: "bad token" });
    const event = res.locals.event as WideEvent | undefined;
    const job = retryJob(null, req.params.id, event?.trace ?? null);
    if (typeof job === "string") return res.status(409).json({ error: job });
    event?.set("forge", `f-${job.id}`);
    res.json({ character: entryOf(job) });
  });

  // a finished character made elsewhere (a CLI forge run), dropped straight into a player's library
  api.post("/characters/import", async (req, res) => {
    if (!forgeToken || req.get("x-forge-token") !== forgeToken) return res.status(401).json({ error: "bad token" });
    const owner = String(req.body?.owner ?? ""), id = String(req.body?.id ?? "");
    if (!owner || !/^gen-[\w-]+$/.test(id)) return res.status(400).json({ error: "owner and a gen-… id required" });
    try {
      const result = await storeCharacter(id, req.body);
      if (typeof req.body?.drawing === "string") { const f = path.join(dataDir, "gen", "drawings", `${id}.png`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.from(req.body.drawing, "base64")); }
      const entry = upsertCharacter({ id, owner, status: "ready", stage: "", error: null, ...result, drawingUrl: drawingUrlOf(id), createdAt: Date.now(), origin: "creator", public: true });
      res.json({ character: entry });
    } catch (e) { res.status(400).json({ error: (e as Error).message }); }
  });

  // a new module (and the forge's CPU study of it) for a character that already exists (an engine migration, a fix), keeping everything else
  api.post("/characters/:id/source", async (req, res) => {
    const source = typeof req.body?.source === "string" ? req.body.source : "";
    if (!source) return res.status(400).json({ error: "source required" });
    await revise(req, res, { source, cpu: req.body?.cpu });
  });

  // a new CPU study for a character that already exists (the study changed): { cpu }
  api.post("/characters/:id/cpu", async (req, res) => {
    if (!req.body?.cpu) return res.status(400).json({ error: "cpu required" });
    await revise(req, res, { cpu: req.body.cpu });
  });

  // new cells for a character that already exists (a normalize.py fix, a redrawn sheet): { cells: { <cell>: base64 png }, heightPx, sheet? }
  api.post("/characters/:id/cells", async (req, res) => {
    const cells = req.body?.cells, heightPx = Number(req.body?.heightPx);
    if (!cells || typeof cells !== "object" || !(heightPx > 0)) return res.status(400).json({ error: "cells and heightPx required" });
    const sheet = typeof req.body?.sheet === "string" ? req.body.sheet : undefined;
    await revise(req, res, { cells, heightPx, sheet });
  });

  async function revise(req: express.Request, res: express.Response, change: Parameters<typeof reviseCharacter>[1]): Promise<void> {
    if (!forgeToken || req.get("x-forge-token") !== forgeToken) { res.status(401).json({ error: "bad token" }); return; }
    const entry = findCharacter(req.params.id);
    if (!entry || entry.status !== "ready") { res.status(404).json({ error: "no such finished character" }); return; }
    try { res.json({ character: upsertCharacter({ ...entry, ...(await reviseCharacter(entry, change)) }) }); }
    catch (e) { res.status(400).json({ error: (e as Error).message }); }
  }

  // a random handful of contenders for the title screen's brawl, none of `not`: the house four (no bundle
  // URL; the client knows where those live) and everyone's finished characters, drawn by BEST standing:
  // `brawlWeight` of saves and looks, and a BEST pick as often as the heaviest of the rest
  api.get("/characters/sample", (req, res) => {
    const n = Math.max(1, Math.min(24, Number(req.query.n) || 8));
    const not = new Set(String(req.query.not ?? "").split(",").filter(Boolean));
    const picks = new Set(bestIds());
    const scored = [
      ...HOUSE_ROSTER.map((h) => ({ item: { id: h.id as string, name: h.name as string | null, bundleUrl: null as string | null }, weight: brawlWeight(0, null) })),
      ...everyCharacter().filter(isListed).map((c) => ({ item: { id: c.id, name: c.name, bundleUrl: c.bundleUrl }, weight: brawlWeight(saveCount(c.id), lookOf(c.id)) })),
    ];
    const top = Math.max(...scored.map((s) => s.weight));
    const pool = scored.filter((s) => !not.has(s.item.id)).map((s) => (picks.has(s.item.id) ? { ...s, weight: top } : s));
    res.json({ characters: drawWeighted(pool, n) });
  });

  // every finished character, for the tools (forge token only): just enough to load and name them
  api.get("/characters/everyone", (req, res) => {
    if (!forgeToken || req.get("x-forge-token") !== forgeToken) return res.status(401).json({ error: "bad token" });
    res.json({ characters: everyCharacter().map((c) => ({ id: c.id, name: c.name, bundleUrl: c.bundleUrl })) });
  });

  api.get("/characters/:id", (req, res) => {
    const caller = playerOf(req)?.id;
    const entry = (caller ? libraryWithSaves(caller) : starterEntries()).find((c) => c.id === req.params.id);
    if (!entry) return res.status(404).json({ error: "no such character" });
    res.json({ character: entry });
  });
  void jobOf;
}

/** A player's library as they see it: their own, the ones they saved, then the starters they don't already have, each favorite marked with when it was starred. */
function libraryWithSaves(owner: string): LibraryEntry[] {
  const own = [...libraryOf(owner), ...savedOf(owner)];
  const favorites = favoritesOf(owner);
  return [...own, ...starterEntries().filter((s) => !own.some((c) => c.id === s.id))]
    .map((c) => (favorites.has(c.id) ? { ...c, favorite: favorites.get(c.id) } : c));
}

export function decodePng(dataUrl: string): Buffer | null {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) return null;
  const buf = Buffer.from(m[1], "base64");
  return buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47 ? buf : null;
}

function asCommunity({ entry: e, creator, plays, saves }: ReturnType<typeof communityCharacters>[number], caller: string, saved: Set<string>, picks: string[]): CommunityCharacter {
  return {
    id: e.id, name: e.name, tagline: e.tagline, drawingUrl: e.drawingUrl, bundleUrl: e.bundleUrl!, createdAt: e.createdAt,
    creator: { name: creator?.name ?? "?" }, plays, saves, best: picks.includes(e.id), saved: saved.has(e.id), mine: e.owner === caller,
  };
}

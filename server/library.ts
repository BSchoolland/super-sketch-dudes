import fs from "node:fs";
import path from "node:path";
import { GAME_VERSION, LOOK_MAX, bestScore, isGuest, type CommunitySort, type LastPlayed, type LibraryEntry, type News, type Played, type Player } from "../shared/account";
import { FRESH_MS, compareVersions, releasesSince, type Fresh } from "../shared/releases";
import type { ChosenSettings } from "../shared/settings";

/**
 * Every player's record (who they are, when they last played, their characters and saves), one JSON file per player under
 * <dataDir>/players/. `saved` are other players' characters this player keeps in their library: references by id, like starters.
 */
interface PlayerRecord {
  player: Player | null; lastPlayed: LastPlayed | null; news?: News | null;
  /** The newest release whose card they closed (LET'S GO); a record from before is taken to have closed its last version's. */
  cardsSeen?: string;
  settings?: ChosenSettings;
  characters: LibraryEntry[]; saved: Saved[]; favorites?: Saved[];
}
/** Someone else's character in this player's library, and when they saved it; or a favorite, and when it was starred. */
interface Saved { id: string; at: number }
let dir = "";
const cache = new Map<string, PlayerRecord>();
/** How many players have each character saved; built by scanAll, kept current by save and unsave. */
const saves = new Map<string, number>();
let scanned = false;
/** Fighter ids every player sees in their library (reference fighters), kept in <dataDir>/starters.json. */
let starters: string[] = [];
let startersFile = "";
/** The fighter PRACTICE and the move previews put in front of you, kept in <dataDir>/dummy.json. */
let dummy: string | null = null;
let dummyFile = "";
/** Online matches each fighter has been picked for, one per slot, kept in <dataDir>/plays.json. */
let plays: Record<string, number> = {};
let playsFile = "";
/** Hand-picked characters, newest pick first: they lead COMMUNITY's BEST. Kept in <dataDir>/best.json. */
let best: string[] = [];
let bestFile = "";
/** Looks grades by character id, kept in <dataDir>/looks.json. */
let looks: Record<string, number> = {};
let looksFile = "";

function fileOf(owner: string): string {
  return path.join(dir, `${owner.replace(/[^\w-]/g, "_")}.json`);
}
function load(owner: string): PlayerRecord {
  let lib = cache.get(owner);
  if (!lib) {
    const f = fileOf(owner);
    lib = fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, "utf8")) as PlayerRecord) : { player: null, lastPlayed: null, characters: [], saved: [] };
    if (!("lastPlayed" in lib)) throw new Error(`${f} predates lastPlayed: run scripts/migrate-last-played.mjs on the data dir`);
    lib.saved ??= [];
    if (lib.saved.some((s) => typeof s === "string")) throw new Error(`${f} has saves without times: run scripts/migrate-saved-at.mjs on the data dir`);
    for (const c of lib.characters) c.public ??= true;
    cache.set(owner, lib);
    for (const { id } of lib.saved) saves.set(id, (saves.get(id) ?? 0) + 1);
  }
  return lib;
}
function write(owner: string): void {
  fs.writeFileSync(fileOf(owner), JSON.stringify(load(owner), null, 1));
}

export function initLibrary(dataDir: string): void {
  dir = path.join(dataDir, "players");
  cache.clear(); saves.clear(); scanned = false;
  fs.mkdirSync(dir, { recursive: true });
  startersFile = path.join(dataDir, "starters.json");
  starters = fs.existsSync(startersFile) ? JSON.parse(fs.readFileSync(startersFile, "utf8")) : [];
  dummyFile = path.join(dataDir, "dummy.json");
  dummy = fs.existsSync(dummyFile) ? JSON.parse(fs.readFileSync(dummyFile, "utf8")) : null;
  playsFile = path.join(dataDir, "plays.json");
  plays = fs.existsSync(playsFile) ? JSON.parse(fs.readFileSync(playsFile, "utf8")) : {};
  bestFile = path.join(dataDir, "best.json");
  best = fs.existsSync(bestFile) ? JSON.parse(fs.readFileSync(bestFile, "utf8")) : [];
  looksFile = path.join(dataDir, "looks.json");
  looks = fs.existsSync(looksFile) ? JSON.parse(fs.readFileSync(looksFile, "utf8")) : {};
}

/** How cool a character looks, 1 to LOOK_MAX, or null if nobody graded it. */
export function lookOf(id: string): number | null {
  return looks[id] ?? null;
}
/** Adds or replaces looks grades. Throws on a grade that isn't a whole number from 1 to LOOK_MAX or a character there isn't. */
export function setLooks(grades: Record<string, number>): void {
  for (const [id, n] of Object.entries(grades)) {
    if (!Number.isInteger(n) || n < 1 || n > LOOK_MAX) throw new Error(`${id}: a looks grade is a whole number from 1 to ${LOOK_MAX}, not ${n}`);
    if (!findCharacter(id)) throw new Error(`no such character: ${id}`);
  }
  looks = { ...looks, ...grades };
  fs.writeFileSync(looksFile, JSON.stringify(looks));
}

export function bestIds(): string[] {
  return [...best];
}
/** Picks a character for BEST, ahead of the earlier picks, or drops it. */
export function setBest(id: string, on: boolean): void {
  if (!findCharacter(id)) throw new Error(`no such character: ${id}`);
  best = best.filter((b) => b !== id);
  if (on) best.unshift(id);
  fs.writeFileSync(bestFile, JSON.stringify(best));
}

/** The name this player goes by, once they have a record. */
export function nameOf(id: string): string | null {
  return load(id).player?.name ?? null;
}

export function renamePlayer(id: string, name: string): Player {
  const lib = load(id);
  if (!lib.player) throw new Error(`renaming ${id}, who has no record`);
  lib.player = { ...lib.player, name };
  write(id);
  return lib.player;
}

/** A room started a match with these fighters, one per player. */
export function recordPlays(fighters: string[]): void {
  for (const id of fighters) plays[id] = (plays[id] ?? 0) + 1;
  fs.writeFileSync(playsFile, JSON.stringify(plays));
}
export function playCount(id: string): number {
  return plays[id] ?? 0;
}

export function setDummy(id: string): void {
  if (!findCharacter(id)) throw new Error(`no such character: ${id}`);
  dummy = id;
  fs.writeFileSync(dummyFile, JSON.stringify(dummy));
}
/** The practice dummy, once it's set and made. */
export function dummyEntry(): LibraryEntry | null {
  const e = dummy ? findCharacter(dummy) : null;
  return e?.status === "ready" ? e : null;
}

export function starterIds(): string[] {
  return [...starters];
}
export function setStarters(ids: string[]): string[] {
  const missing = ids.filter((id) => !findCharacter(id));
  if (missing.length) throw new Error(`no such character: ${missing.join(", ")}`);
  starters = [...ids];
  fs.writeFileSync(startersFile, JSON.stringify(starters));
  return starters;
}
/** The starters as library entries, marked so the client won't offer to delete them. */
export function starterEntries(): LibraryEntry[] {
  return starters.map((id) => findCharacter(id)).filter((e): e is LibraryEntry => !!e && e.status === "ready").map((e) => ({ ...e, starter: true }));
}

/**
 * The player is playing now, on `version`: what their game code says it is (VERSION_HEADER), null from a build before
 * it said, which never moves their version on (its tab may be older than the server). Returns when they last played
 * before (null for a new player) and their NEW stickers: a returning player's first visit on a newer version starts
 * them, for FRESH_MS.
 */
export function markPlayed(player: Player, version: string | null): Played {
  const lib = load(player.id);
  const previous = lib.lastPlayed, now = Date.now();
  const on = version !== null && compareVersions(version, GAME_VERSION) <= 0 ? version : null;
  if (previous && on && compareVersions(previous.version, on) < 0) {
    const fresh = [...new Set(releasesSince(previous.version, on).flatMap((r) => r.fresh))];
    lib.news = fresh.length ? { since: now, fresh, seen: [] } : null;
  }
  if (lib.news && now - lib.news.since >= FRESH_MS) lib.news = null;
  lib.player = player;
  lib.cardsSeen ??= previous?.version ?? GAME_VERSION;
  const kept = previous && (!on || compareVersions(previous.version, on) > 0) ? previous.version : null;
  lib.lastPlayed = { version: kept ?? on ?? GAME_VERSION, at: now };
  write(player.id);
  return { lastPlayed: previous, news: lib.news ?? null, cardsSeen: lib.cardsSeen, settings: lib.settings ?? null };
}

/** They closed the card of release `version` (no newer than this build's). */
export function seeCards(owner: string, version: string): string {
  const lib = load(owner);
  if (compareVersions(version, GAME_VERSION) <= 0 && (!lib.cardsSeen || compareVersions(version, lib.cardsSeen) > 0)) {
    lib.cardsSeen = version;
    write(owner);
  }
  return lib.cardsSeen ?? version;
}

/** Their game's settings, kept on their account. */
export function keepSettings(owner: string, settings: ChosenSettings): void {
  load(owner).settings = settings;
  write(owner);
}

/** The player opened something that had a NEW sticker. */
export function seeNews(owner: string, what: Fresh): News | null {
  const lib = load(owner);
  if (lib.news && !lib.news.seen.includes(what)) {
    lib.news.seen.push(what);
    write(owner);
  }
  return lib.news ?? null;
}

/** The player's own characters, without the ones they deleted that others still have saved. */
export function libraryOf(owner: string): LibraryEntry[] {
  return load(owner).characters.filter((c) => !c.deleted);
}

/** The characters the player saved, marked so the client offers to unsave rather than delete. */
export function savedOf(owner: string): LibraryEntry[] {
  return load(owner).saved.flatMap(({ id, at }) => {
    const e = findCharacter(id);
    return e?.status === "ready" ? [{ ...e, saved: at }] : [];
  });
}

export function saveCount(id: string): number {
  scanAll();
  return saves.get(id) ?? 0;
}

/** False if it was already saved. */
export function saveCharacter(owner: string, id: string): boolean {
  scanAll();
  const lib = load(owner);
  if (lib.saved.some((s) => s.id === id)) return false;
  lib.saved.push({ id, at: Date.now() });
  saves.set(id, saveCount(id) + 1);
  write(owner);
  return true;
}

/** False if it wasn't saved. The last saver of a character its creator deleted takes it with them. */
export function unsaveCharacter(owner: string, id: string): boolean {
  scanAll();
  const lib = load(owner);
  if (!lib.saved.some((s) => s.id === id)) return false;
  lib.saved = lib.saved.filter((s) => s.id !== id);
  const left = saveCount(id) - 1;
  if (left > 0) saves.set(id, left); else saves.delete(id);
  lib.favorites = lib.favorites?.filter((f) => f.id !== id);
  write(owner);
  const e = findCharacter(id);
  if (e?.deleted && !left) purge(e.owner, id);
  return true;
}

/** When the player starred each of their favorites, by character id. */
export function favoritesOf(owner: string): Map<string, number> {
  return new Map((load(owner).favorites ?? []).map((f) => [f.id, f.at]));
}

/** Stars a character in the player's library, or takes the star off. False if it already was (or wasn't). */
export function setFavorite(owner: string, id: string, on: boolean): boolean {
  const lib = load(owner), favorites = lib.favorites ?? [];
  if (favorites.some((f) => f.id === id) === on) return false;
  lib.favorites = on ? [...favorites, { id, at: Date.now() }] : favorites.filter((f) => f.id !== id);
  write(owner);
  return true;
}

export function setPublic(owner: string, id: string, pub: boolean): LibraryEntry | null {
  const e = libraryOf(owner).find((c) => c.id === id);
  if (!e) return null;
  e.public = pub;
  write(owner);
  return e;
}

/**
 * Has a page anyone can open by its link (server/share.ts): finished, public, no moderator holds it, not deleted (a
 * taken-down one isn't on file at all). A guest's counts: sharing is how a newcomer's first character finds friends.
 */
export const isShareable = (c: LibraryEntry): boolean => c.status === "ready" && !!c.bundleUrl && c.public && !c.held && !c.deleted;

/** Shown to other players (COMMUNITY, the menu brawl): its owner made it public, has an account, and no moderator holds it. */
export const isListed = (c: LibraryEntry): boolean => c.public && !c.held && !isGuest(c.owner);

/** Ready characters anyone can find and save: listed, not deleted, not a starter (everyone has those). */
export function communityCharacters(): { entry: LibraryEntry; creator: Player | null; plays: number; saves: number }[] {
  scanAll();
  return [...cache.values()].flatMap((lib) => lib.characters
    .filter((c) => c.status === "ready" && c.bundleUrl && isListed(c) && !c.deleted && !starters.includes(c.id))
    .map((entry) => ({ entry, creator: lib.player, plays: playCount(entry.id), saves: saveCount(entry.id) })));
}

/** COMMUNITY in a sort's order: BEST leads with the picks, newest pick first, then by `bestScore`; MOST SAVED by all-time saves; NEWEST by creation. Ties go newest first. */
export function rankedCommunity(sort: CommunitySort): ReturnType<typeof communityCharacters> {
  const pick = (id: string): number => { const i = best.indexOf(id); return i < 0 ? best.length : i; };
  const score = (c: ReturnType<typeof communityCharacters>[number]): number => bestScore(c.saves, lookOf(c.entry.id));
  const order = (a: ReturnType<typeof communityCharacters>[number], b: ReturnType<typeof communityCharacters>[number]): number =>
    sort === "best" ? pick(a.entry.id) - pick(b.entry.id) || score(b) - score(a) : sort === "saved" ? b.saves - a.saves : 0;
  return communityCharacters().sort((a, b) => order(a, b) || b.entry.createdAt - a.entry.createdAt);
}

/** Every library into the cache, once; from then on every owner is in it (new ones arrive through upsertCharacter). */
function scanAll(): void {
  if (scanned) return;
  for (const f of fs.readdirSync(dir)) load(path.basename(f, ".json"));
  scanned = true;
}

export function findCharacter(id: string): LibraryEntry | null {
  scanAll();
  for (const lib of cache.values()) { const e = lib.characters.find((c) => c.id === id); if (e) return e; }
  return null;
}

/** Every ready character in every library. */
export function everyCharacter(): LibraryEntry[] {
  scanAll();
  return [...cache.values()].flatMap((lib) => lib.characters.filter((c) => c.status === "ready" && c.bundleUrl && !c.deleted));
}

/** Adds or replaces the entry (by id) in its owner's library. A replacement keeps what the owner set on it (public, deleted) and a hold. */
export function upsertCharacter(entry: LibraryEntry, player?: Player): LibraryEntry {
  const lib = load(entry.owner);
  if (player) lib.player = player;
  const i = lib.characters.findIndex((c) => c.id === entry.id);
  if (i >= 0) {
    const was = lib.characters[i];
    entry = { ...entry, public: was.public };
    if (was.deleted) entry.deleted = true;
    if (was.held) entry.held = true;
    lib.characters[i] = entry;
  } else lib.characters.push(entry);
  write(entry.owner);
  return entry;
}

/** Deletes the owner's character; one somebody has saved stays on file, marked deleted, until the last of them unsaves it. */
export function removeCharacter(owner: string, id: string): boolean {
  const e = libraryOf(owner).find((c) => c.id === id);
  if (!e) return false;
  const lib = load(owner);
  lib.favorites = lib.favorites?.filter((f) => f.id !== id);
  if (saveCount(id)) { e.deleted = true; write(owner); }
  else purge(owner, id);
  return true;
}

/** Holds a character out of COMMUNITY and the menu brawl, or releases it. False if there's no such character. */
export function setHeld(id: string, held: boolean): boolean {
  const e = findCharacter(id);
  if (!e) return false;
  if (held) e.held = true; else delete e.held;
  write(e.owner);
  return true;
}

/** The generator's second pass is on a character (queued or running), or no longer is. False if there's no such character. */
export function setPolishing(id: string, on: boolean): boolean {
  const e = findCharacter(id);
  if (!e) return false;
  if (on) e.polishing = true; else delete e.polishing;
  write(e.owner);
  return true;
}

/** A moderator pulling a character: gone from its owner's library and from everyone who saved it. False if there's no such character. */
export function takeDown(id: string): boolean {
  const e = findCharacter(id);
  if (!e) return false;
  for (const [owner, lib] of cache) if (lib.saved.some((s) => s.id === id)) { lib.saved = lib.saved.filter((s) => s.id !== id); write(owner); }
  saves.delete(id);
  purge(e.owner, id);
  return true;
}

function purge(owner: string, id: string): void {
  const lib = load(owner);
  lib.characters = lib.characters.filter((c) => c.id !== id);
  write(owner);
}

/**
 * A guest signing in: their characters and saves join `to`'s library and the guest's record is gone. A save of a
 * character `to` already owns or has saved is the one reference kept (the earlier save time).
 */
export function moveLibrary(from: string, to: string): { characters: number; saved: number } {
  if (from === to) throw new Error(`moving ${from}'s library onto itself`);
  scanAll();
  const src = load(from), dst = load(to);
  for (const c of src.characters) { c.owner = to; dst.characters.push(c); }
  let saved = 0;
  for (const s of src.saved) {
    const had = dst.saved.find((x) => x.id === s.id);
    if (had || dst.characters.some((c) => c.id === s.id)) {
      if (had && s.at < had.at) had.at = s.at;
      const left = saveCount(s.id) - 1;
      if (left > 0) saves.set(s.id, left); else saves.delete(s.id);
      continue;
    }
    dst.saved.push(s);
    saved++;
  }
  for (const f of src.favorites ?? []) if (!dst.favorites?.some((x) => x.id === f.id)) (dst.favorites ??= []).push(f);
  write(to);
  cache.delete(from);
  fs.rmSync(fileOf(from), { force: true });
  return { characters: src.characters.length, saved };
}

/** Every guest's record: who, when they last played, and whether they made or saved anything. */
export function guestRecords(): { id: string; lastPlayed: number; made: boolean; characters: string[] }[] {
  scanAll();
  return [...cache].filter(([id]) => isGuest(id)).map(([id, lib]) => ({
    id, lastPlayed: lib.lastPlayed?.at ?? 0, made: lib.characters.length > 0 || lib.saved.length > 0, characters: lib.characters.map((c) => c.id),
  }));
}

/** Deletes a player's record: their characters' entries and their saves (the last saver of a deleted character takes it). */
export function forgetPlayer(owner: string): void {
  for (const { id } of [...load(owner).saved]) unsaveCharacter(owner, id);
  cache.delete(owner);
  fs.rmSync(fileOf(owner), { force: true });
}

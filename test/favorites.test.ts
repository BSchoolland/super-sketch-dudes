import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { attachAuth } from "../server/auth";
import { attachCharacters } from "../server/characters";
import { favoritesOf, initLibrary, moveLibrary, removeCharacter, saveCharacter, setFavorite, unsaveCharacter, upsertCharacter } from "../server/library";
import { initEvents } from "../server/events";
import { libraryOrder, type LibraryEntry } from "../shared/account";

/** Favorites: a star on characters in your library, kept on your record, leading the library's order. */
let server: http.Server, port: number, dataDir: string;
const api = (p: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}/api${p}`, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
const signIn = async (name: string) => (await (await api("/auth/dev", { method: "POST", body: JSON.stringify({ name }) })).json()) as { session: string; player: { id: string } };

let made = 0;
/** A finished, public character owned by `owner`. */
function ready(owner: string, at: number): LibraryEntry {
  const id = `fav${made++}`;
  return upsertCharacter({
    id, owner, status: "ready", stage: "done", error: null, name: id, tagline: null, description: null,
    drawingUrl: `/gen/${id}/drawing.png`, bundleUrl: `/gen/${id}/bundle.json`, sheetUrl: null, createdAt: at, origin: "creator", public: true,
  });
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-favorites-"));
  const app = express();
  app.use(express.json());
  const router = express.Router();
  app.use("/api", router);
  initLibrary(dataDir);
  initEvents(dataDir);
  attachAuth(router, { dataDir, devLogin: true, botKey: null, discord: { api: "http://discord.invalid", clientSecret: null }, crazygames: { jwks: "http://crazygames.invalid", gameId: null } });
  attachCharacters(router);
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  port = (server.address() as { port: number }).port;
});
afterAll(() => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

describe("the library's order", () => {
  it("puts favorites first, the last starred first, then the newest in", () => {
    const e = (id: string, createdAt: number, extra: Partial<LibraryEntry> = {}) => ({ id, createdAt, ...extra }) as LibraryEntry;
    const entries = [e("old", 1), e("new", 5), e("saved", 2, { saved: 9 }), e("starredFirst", 3, { favorite: 10 }), e("starredLast", 0, { favorite: 20 })];
    expect([...entries].sort(libraryOrder).map((c) => c.id)).toEqual(["starredLast", "starredFirst", "saved", "new", "old"]);
  });
});

describe("favorites on the server", () => {
  it("star any ready character in your library over HTTP, come back marked, and refuse what isn't yours to star", async () => {
    const ann = await signIn("Ann"), bob = await signIn("Bob");
    const H = { "x-session": ann.session };
    const own = ready(ann.player.id, 100), other = ready(bob.player.id, 200);
    expect((await api(`/library/saved/${other.id}`, { method: "POST", headers: H })).status).toBe(200);
    for (const id of [other.id, own.id]) expect((await (await api(`/library/favorites/${id}`, { method: "POST", headers: H })).json()).favorite).toBe(true);
    const lib = (await (await api("/library", { headers: H })).json()).characters as LibraryEntry[];
    const starred = lib.filter((c) => c.favorite !== undefined).map((c) => c.id);
    expect(starred.sort()).toEqual([own.id, other.id].sort());
    // Bob's own copy of his character isn't starred: a star is the player's, not the character's
    const bobs = (await (await api("/library", { headers: { "x-session": bob.session } })).json()).characters as LibraryEntry[];
    expect(bobs.find((c) => c.id === other.id)?.favorite).toBeUndefined();
    expect((await api(`/library/favorites/${ready(bob.player.id, 300).id}`, { method: "POST", headers: H })).status).toBe(404);
    expect((await api(`/library/favorites/${own.id}`, { method: "POST" })).status).toBe(401);
    expect((await (await api(`/library/favorites/${own.id}`, { method: "DELETE", headers: H })).json()).favorite).toBe(false);
    expect([...favoritesOf(ann.player.id).keys()]).toEqual([other.id]);
  });

  it("drop the star when the character is unsaved or deleted, and follow a guest's library onto the account they sign in to", () => {
    const me = "dev-favorites-me", them = "dev-favorites-them", guest = "guest-favorites";
    const mine = ready(me, 1), theirs = ready(them, 2);
    saveCharacter(me, theirs.id);
    setFavorite(me, mine.id, true);
    setFavorite(me, theirs.id, true);
    expect(setFavorite(me, mine.id, true)).toBe(false);
    unsaveCharacter(me, theirs.id);
    expect([...favoritesOf(me).keys()]).toEqual([mine.id]);
    removeCharacter(me, mine.id);
    expect(favoritesOf(me).size).toBe(0);

    const guests = ready(guest, 3);
    setFavorite(guest, guests.id, true);
    moveLibrary(guest, me);
    expect([...favoritesOf(me).keys()]).toEqual([guests.id]);
  });
});

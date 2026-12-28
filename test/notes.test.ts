import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { attachAuth } from "../server/auth";
import { attachNotes } from "../server/notes";
import { initLibrary } from "../server/library";
import type { Note } from "../shared/notes";

const TOKEN = "t0ken";
let server: http.Server, port: number, dataDir: string;
const call = (p: string, headers: Record<string, string>, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${port}/api${p}`, { ...init, headers: { "content-type": "application/json", ...headers } });
const as = (session: string) => ({ "x-session": session });
const worker = { "x-generator-token": TOKEN };
const signIn = async (name: string) => ((await (await call("/auth/dev", {}, { method: "POST", body: JSON.stringify({ name }) })).json()) as { session: string; player: { id: string } });
const unseen = async (session: string) => ((await (await call("/notes/unseen", as(session))).json()) as { notes: Note[] }).notes;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-notes-"));
  const a = express();
  a.use(express.json());
  const router = express.Router();
  a.use("/api", router);
  initLibrary(dataDir);
  attachAuth(router, { dataDir, devLogin: true, botKey: null, discord: { api: "http://discord.invalid", clientSecret: null }, crazygames: { jwks: "http://crazygames.invalid", gameId: null } });
  attachNotes(router, { dataDir, token: TOKEN });
  server = http.createServer(a).listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", () => r()));
  port = (server.address() as { port: number }).port;
});
afterAll(() => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

describe("notes from Ben", () => {
  it("only the token writes one, only its player sees it, once", async () => {
    const ann = await signIn("ann"), bob = await signIn("bob");
    expect((await call("/worker/notes", as(ann.session), { method: "POST", body: JSON.stringify({ to: ann.player.id, text: "hi" }) })).status).toBe(401);
    expect((await call("/worker/notes", worker, { method: "POST", body: JSON.stringify({ to: ann.player.id, text: "" }) })).status).toBe(400);
    expect((await call("/worker/notes", worker, { method: "POST", body: JSON.stringify({ to: ann.player.id, text: "your map looks cool" }) })).status).toBe(200);
    expect(await unseen(bob.session)).toEqual([]);
    const notes = await unseen(ann.session);
    expect(notes.map((n) => n.text)).toEqual(["your map looks cool"]);
    // someone else can't mark it seen
    await call("/notes/seen", as(bob.session), { method: "POST", body: JSON.stringify({ ids: [notes[0].id] }) });
    expect(await unseen(ann.session)).toHaveLength(1);
    expect((await call("/notes/seen", as(ann.session), { method: "POST", body: JSON.stringify({ ids: [notes[0].id] }) })).status).toBe(204);
    expect(await unseen(ann.session)).toEqual([]);
    // kept across a restart
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, "notes.json"), "utf8"));
    expect(saved[0]).toMatchObject({ to: ann.player.id, text: "your map looks cool" });
    expect(saved[0].seenAt).not.toBeNull();
  });
});

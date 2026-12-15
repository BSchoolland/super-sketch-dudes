import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type express from "express";
import { playerOf } from "./auth";
import { requireToken } from "./worker-auth";
import { NOTE_MAX, type Note } from "../shared/notes";

/**
 * Notes from Ben to one player, unprompted (a reply to their feedback is server/feedback.ts). BenBot writes them with
 * the generator token; the player sees each once, over the title screen, until they close it. Kept in notes.json.
 */
interface Stored extends Note { to: string; seenAt: string | null }

export function attachNotes(api: express.Router, opts: { dataDir: string; token: string }): void {
  const file = path.join(opts.dataDir, "notes.json");
  const notes: Stored[] = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
  const save = () => fs.writeFileSync(file, JSON.stringify(notes, null, 1));
  const shown = ({ id, text, at }: Stored): Note => ({ id, text, at });

  // { to: <player id>, text }
  api.post("/worker/notes", (req, res) => {
    if (!requireToken(req, res, opts.token)) return;
    const to = typeof req.body?.to === "string" ? req.body.to : "";
    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (!to || !text) return res.status(400).json({ error: "to and text are required" });
    if (text.length > NOTE_MAX) return res.status(400).json({ error: `at most ${NOTE_MAX} letters` });
    const note: Stored = { id: crypto.randomBytes(6).toString("hex"), to, text, at: new Date().toISOString(), seenAt: null };
    notes.push(note);
    save();
    res.json({ id: note.id });
  });

  // every note and whether its player has seen it
  api.get("/worker/notes", (req, res) => {
    if (requireToken(req, res, opts.token)) res.json({ notes });
  });

  // the caller's unseen notes, oldest first
  api.get("/notes/unseen", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    res.json({ notes: notes.filter((n) => n.to === player.id && !n.seenAt).map(shown) });
  });

  api.post("/notes/seen", (req, res) => {
    const player = playerOf(req);
    if (!player) return res.status(401).json({ error: "not signed in" });
    const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).filter((v): v is string => typeof v === "string") : [];
    const now = new Date().toISOString();
    let changed = false;
    for (const n of notes) if (n.to === player.id && ids.includes(n.id) && !n.seenAt) { n.seenAt = now; changed = true; }
    if (changed) save();
    res.status(204).end();
  });
}

// The second pass's gate, run by generator/tools/polish-deploy.ts and again by the worker on what the agent left: the
// fighter with its taunt and sounds must play exactly as the live one does (same defs, same frames, same CPU study),
// its taunt must be a real taunt, and every sound it declares must be there and pass.
import fs from "node:fs";
import path from "node:path";
import { registerFighter } from "../shared/fighters/index";
import { buildGenerated, SOUND_EVENTS, type GeneratedBundle, type SoundCue } from "../shared/gen/load";
import { playChanges } from "../shared/gen/same-play";
import { SPECIALS, studyFighter } from "../shared/cpu-study";
import type { FighterDef } from "../shared/types";
import { sameGame } from "./same-game";
import { look, soundProblems } from "./sound";
import type { CellsMeta } from "./tools/gate";

/** What the agent says about each sound in sfx/sounds.json: when it plays, how loud, and (for the record) what it is and where it came from. */
export interface SoundDecl { on: SoundCue["on"]; gain: number; what?: string; from?: string }

export interface PolishWork { base: GeneratedBundle; js: string; cells: string; sfx: string; /** win.json: { "cell" } the win celebration strikes. */ win: string }
export interface GateResult { problems: string[]; notes: string[]; bundle: GeneratedBundle; sounds: Record<string, SoundDecl>; tauntCells: string[] }

/** The files of a second pass in a work folder, as the agent leaves them. */
export const workOf = (work: string, fighterId: string, base: GeneratedBundle): PolishWork =>
  ({ base, js: path.join(work, `${fighterId}.fighter.js`), cells: path.join(work, "cells"), sfx: path.join(work, "sfx"), win: path.join(work, "win.json") });

/** `requireTaunt`: a pass without a taunt fails (polish-deploy, unless the agent says why it can't have one). */
export async function polishGate(w: PolishWork, opts: { requireTaunt: boolean }): Promise<GateResult> {
  const problems: string[] = [], notes: string[] = [];
  const meta = JSON.parse(fs.readFileSync(path.join(w.cells, "cells.json"), "utf8")) as CellsMeta;
  const tauntCells = Object.keys(meta.cells).filter((c) => /^(taunt(-[\w-]+)?|win)$/.test(c));
  for (const c of [...Object.keys(w.base.sprite.cells), ...tauntCells]) if (!fs.existsSync(path.join(w.cells, `${c}.png`))) problems.push(`cells/${c}.png is missing`);
  const declFile = path.join(w.sfx, "sounds.json");
  let sounds: Record<string, SoundDecl> = {};
  if (fs.existsSync(declFile)) {
    try { sounds = JSON.parse(fs.readFileSync(declFile, "utf8")); } catch (e) { problems.push(`sfx/sounds.json isn't JSON: ${(e as Error).message}`); }
  } else problems.push("sfx/sounds.json is missing: it declares each sound's slot, on and gain");
  let win: string | undefined;
  if (!fs.existsSync(w.win)) problems.push('win.json is missing: { "cell": "<the cell the win celebration strikes>" }');
  else {
    try { win = (JSON.parse(fs.readFileSync(w.win, "utf8")) as { cell?: string }).cell; } catch (e) { problems.push(`win.json isn't JSON: ${(e as Error).message}`); }
    if (win !== undefined && !(win in w.base.sprite.cells) && !tauntCells.includes(win)) problems.push(`win.json: ${win} isn't one of its cells (${[...Object.keys(w.base.sprite.cells), ...tauntCells].join(", ")})`);
  }
  const bundle: GeneratedBundle = {
    ...w.base,
    source: fs.readFileSync(w.js, "utf8"),
    sprite: { ...w.base.sprite, cells: { ...w.base.sprite.cells, ...Object.fromEntries(tauntCells.map((c) => [c, `/gen/x/${c}.png`])) } },
    sounds: Object.fromEntries(Object.entries(sounds).map(([slot, d]) => [slot, { url: `/gen/x/sfx/${slot}.mp3`, on: d?.on, gain: d?.gain } as SoundCue])),
    ...(win ? { win } : {}),
  };
  let before: FighterDef, after: FighterDef;
  try { before = await buildGenerated(w.base); } catch (e) { throw new Error(`the live fighter itself doesn't build: ${(e as Error).message}`); }
  try { after = await buildGenerated(bundle); } catch (e) {
    problems.push(...String((e as Error).message).split("\n").slice(1).map((l) => `build: ${l}`));
    return { problems, notes, bundle, sounds, tauntCells };
  }
  if (!after.moves.taunt && opts.requireTaunt) problems.push("there's no taunt move (cell \"taunt\"): add it, or deploy with --no-taunt \"why\" if this character can't have one");
  if (after.moves.taunt && !tauntCells.includes("taunt")) problems.push("the taunt move has no taunt cell: draw it with generator/tools/taunt.ts");

  for (const c of playChanges(before, after)) problems.push(`gameplay: ${c} (the second pass may add the taunt and its draw, nothing else)`);
  if (!problems.length) {
    for (const c of await sameGame(w.base, bundle, ["taunt"])) problems.push(`gameplay: ${c}`);
    const studied = await buildGenerated({ ...bundle, cpu: undefined });
    registerFighter(studied);
    const study = JSON.stringify(studyFighter(studied));
    // against a fresh study of the live fighter, not the one stored with it: the sim moves on, so a stored study can be stale
    const live = await buildGenerated({ ...w.base, cpu: undefined });
    registerFighter(live);
    if (study !== JSON.stringify(studyFighter(live))) problems.push("gameplay: the CPU's study of it changed");
    if (JSON.stringify(w.base.cpu) !== study) notes.push("the live fighter's stored CPU study is stale (today's sim studies it differently); the pass compared fresh studies and keeps the stored one");
  }

  for (const [slot, d] of Object.entries(sounds)) {
    const f = path.join(w.sfx, `${slot}.mp3`);
    if (!fs.existsSync(f)) { problems.push(`sounds.json declares ${slot} but sfx/${slot}.mp3 isn't there`); continue; }
    for (const p of soundProblems(slot, look(f, undefined, undefined, "none"))) problems.push(`sfx/${slot}.mp3: ${p}`);
    if (!d?.what) notes.push(`${slot}: say what it is in sounds.json ("what")`);
  }
  const unused = fs.existsSync(w.sfx) ? fs.readdirSync(w.sfx).filter((f) => f.endsWith(".mp3") && !(f.replace(/\.mp3$/, "") in sounds)) : [];
  if (unused.length) notes.push(`not declared in sounds.json, so not uploaded: ${unused.join(", ")}`);
  const wanted = [...SPECIALS, "fsmash", "usmash", "dsmash", ...SOUND_EVENTS, ...(after.moves.taunt ? ["taunt"] : [])].filter((s) => !(s in sounds));
  if (wanted.length) notes.push(`no sound for ${wanted.join(", ")}`);
  return { problems, notes, bundle, sounds, tauntCells };
}

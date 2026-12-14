import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { buildGenerated, validateSounds, type GeneratedBundle } from "../shared/gen/load";
import { playChanges } from "../shared/gen/same-play";
import { SPRITE_CELLS } from "../shared/gen/sprite";
import { polishGate } from "../generator/polish-gate";
import { cutSound } from "../generator/sound";

const exemplar = new URL("../generator/exemplar/sword-guy/", import.meta.url).pathname;
const source = fs.readFileSync(new URL("../generator/exemplar/sword-guy.fighter.js", import.meta.url), "utf8");
const anchor = /\n(\s*)getupAttack: mv\(/;
const withTaunt = (src: string, taunt: string) => src.replace(anchor, (m, ind) => `\n${ind}${taunt},${m}`);
const TAUNT = 'taunt: { id: "taunt", total: 90, hitboxes: [], poses: [key(0, rest), key(45, { sy: 1.2 }), key(90, rest)], cell: "taunt" }';
const cells = (extra: string[] = []) => Object.fromEntries([...SPRITE_CELLS, ...extra].map((c) => [c, `/gen/x/${c}.png`]));
const bundle = (src: string, extra: string[] = [], sounds?: GeneratedBundle["sounds"]): GeneratedBundle =>
  ({ id: "gen-gate", description: "", source: src, sprite: { px: 512, feetPx: 448, heightPx: 300, anims: {}, cells: cells(extra) }, ...(sounds ? { sounds } : {}) });
const problems = async (b: GeneratedBundle): Promise<string> => buildGenerated(b).then(() => "", (e: Error) => e.message);

describe("the taunt and sounds in a bundle", () => {
  it("takes a taunt that only poses on its own cell, and nothing that could touch a fight", async () => {
    expect(await problems(bundle(withTaunt(source, TAUNT), ["taunt"]))).toBe("");
    expect(await problems(bundle(withTaunt(source, TAUNT.replace("hitboxes: []", "hitboxes: [], hook: \"drive\"")), ["taunt"]))).toMatch(/taunt can't set hook/);
    expect(await problems(bundle(withTaunt(source, TAUNT.replace("total: 90", "total: 20")), ["taunt"]))).toMatch(/taunt.total must be 45..150/);
    expect(await problems(bundle(withTaunt(source, TAUNT.replace('cell: "taunt"', 'cell: "idle"')), ["taunt"]))).toMatch(/taunt.cell must be "taunt"/);
    expect(await problems(bundle(withTaunt(source, TAUNT), []))).toBe("");
  });

  it("drops the taunt fighters made before October still define, which has no drawing of its own", async () => {
    const legacy = withTaunt(source, 'taunt: mv("taunt", 50, [], [key(0, rest), key(10, { dy: -10, sy: 1.1 }), key(50, rest)], { cell: "atk-up" })');
    const def = await buildGenerated(bundle(legacy));
    expect(def.moves.taunt).toBeUndefined();
    expect(await problems(bundle(legacy, [], { taunt: { url: "/x.mp3", on: "start", gain: 1 } }))).toMatch(/no move taunt/);
  });

  it("checks every sound names a move or an event, when it plays and how loud", async () => {
    const def = await buildGenerated(bundle(withTaunt(source, TAUNT), ["taunt"]));
    expect(validateSounds({ fsmash: { url: "/a.mp3", on: "hit", gain: 1 }, taunt: { url: "/b.mp3", on: "start", gain: 2 }, ko: { url: "/c.mp3", on: "start", gain: 0.5 } }, def)).toEqual([]);
    const p = validateSounds({ walk: { url: "/a.mp3", on: "start", gain: 1 }, fsmash: { url: 3, on: "end", gain: 0 }, win: { url: "/w.mp3", on: "hit", gain: 1 } }, def).join("\n");
    expect(p).toMatch(/no move walk/);
    expect(p).toMatch(/fsmash.url must be a string/);
    expect(p).toMatch(/fsmash.on must be "start" or "hit"/);
    expect(p).toMatch(/fsmash.gain must be a number above 0/);
    expect(p).toMatch(/win.on must be "start": win is an event/);
  });

  it("takes a sound at a later frame of a move and a projectile's own hit sound", async () => {
    const def = await buildGenerated(bundle(withTaunt(source, TAUNT), ["taunt"]));
    const total = def.moves.fsmash.total;
    expect(validateSounds({ "fsmash@5": { url: "/a.mp3", on: "start", gain: 1 }, "blade@hit": { url: "/b.mp3", on: "hit", gain: 1 } }, def)).toEqual([]);
    const p = validateSounds({ "fsmash@0": { url: "/a.mp3", on: "start", gain: 1 }, [`fsmash@${total}`]: { url: "/a.mp3", on: "start", gain: 1 }, "walk@3": { url: "/a.mp3", on: "start", gain: 1 }, "fsmash@4": { url: "/a.mp3", on: "hit", gain: 1 }, "blade@hit": { url: "/b.mp3", on: "start", gain: 1 }, "a b": { url: "/c.mp3", on: "start", gain: 1 } }, def).join("\n");
    expect(p).toMatch(/sounds.fsmash@0: fsmash runs frames/);
    expect(p).toMatch(new RegExp(`sounds.fsmash@${total}: fsmash runs frames`));
    expect(p).toMatch(/no move walk/);
    expect(p).toMatch(/fsmash@4.on must be "start"/);
    expect(p).toMatch(/blade@hit.on must be "hit"/);
    expect(p).toMatch(/sounds.a b: not a sound slot/);
  });
});

describe("whether the second pass left the gameplay alone", () => {
  it("sees a taunt and its draw as no change, and a stat, a move or a hook as one", async () => {
    const before = await buildGenerated(bundle(source));
    const after = (src: string) => buildGenerated(bundle(src, ["taunt"]));
    expect(playChanges(before, await after(withTaunt(source, TAUNT)))).toEqual([]);
    expect(playChanges(before, await after(withTaunt(source, TAUNT).replace("weight: 92", "weight: 99")))).toEqual(["stats changed"]);
    expect(playChanges(before, await after(withTaunt(source, TAUNT).replace("f.vy = -11 + (f.frame - 5) * 0.3;", "f.vy = -12 + (f.frame - 5) * 0.3;")))).toEqual(["hooks changed"]);
  });

  describe("the gate polish-deploy and the worker run", () => {
    let work: string;
    const base: GeneratedBundle = { ...JSON.parse(fs.readFileSync(path.join(exemplar, "bundle.json"), "utf8")), id: "gen-gate", source, cpu: undefined };
    beforeAll(() => {
      work = fs.mkdtempSync(path.join(os.tmpdir(), "sb-gate-"));
      fs.cpSync(exemplar, path.join(work, "cells"), { recursive: true });
      fs.copyFileSync(path.join(exemplar, "idle.png"), path.join(work, "cells", "taunt.png"));
      const meta = JSON.parse(fs.readFileSync(path.join(work, "cells", "cells.json"), "utf8"));
      meta.cells.taunt = meta.cells.idle;
      fs.writeFileSync(path.join(work, "cells", "cells.json"), JSON.stringify(meta));
      const tone = path.join(work, "tone.wav");
      execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.8", tone]);
      for (const slot of ["fsmash", "ko"]) cutSound(tone, path.join(work, "sfx"), slot);
      fs.writeFileSync(path.join(work, "sfx", "sounds.json"), JSON.stringify({ fsmash: { on: "hit", gain: 1, what: "a beep" }, ko: { on: "start", gain: 1, what: "a beep" } }));
      fs.writeFileSync(path.join(work, "win.json"), JSON.stringify({ cell: "taunt" }));
    });
    const gate = (src: string) => {
      fs.writeFileSync(path.join(work, "gen-gate.fighter.js"), src);
      return polishGate({ base, js: path.join(work, "gen-gate.fighter.js"), cells: path.join(work, "cells"), sfx: path.join(work, "sfx"), win: path.join(work, "win.json") }, { requireTaunt: true });
    };

    it("passes the fighter with a taunt and sounds added", async () => {
      const r = await gate(withTaunt(source, TAUNT));
      expect(r.problems).toEqual([]);
      expect(r.tauntCells).toEqual(["taunt"]);
      expect(r.bundle.win).toBe("taunt");
      expect(Object.keys(r.bundle.sounds!)).toEqual(["fsmash", "ko"]);
    }, 120_000);

    it("needs the win pose named, as one of its cells", async () => {
      fs.writeFileSync(path.join(work, "win.json"), JSON.stringify({ cell: "nope" }));
      expect((await gate(withTaunt(source, TAUNT))).problems.join("\n")).toMatch(/win.json: nope isn't one of its cells/);
      fs.rmSync(path.join(work, "win.json"));
      expect((await gate(withTaunt(source, TAUNT))).problems.join("\n")).toMatch(/win.json is missing/);
      fs.writeFileSync(path.join(work, "win.json"), JSON.stringify({ cell: "atk-up" }));
      expect((await gate(withTaunt(source, TAUNT))).problems).toEqual([]);
    }, 120_000);

    it("refuses one that plays differently where the defs can't show it, and one with a missing sound", async () => {
      // a module-level number a hook reads: the defs read the same, the frames don't
      const sneaky = withTaunt(source, TAUNT).replace("const BLADE_OUT = 16", "const BLADE_OUT = 19");
      expect(sneaky).toContain("BLADE_OUT = 19");
      const r = await gate(sneaky);
      expect(r.problems.join("\n")).toMatch(/plays differently from frame \d+/);
      expect(r.problems.join("\n")).toMatch(/the CPU's study of it changed/);
      fs.rmSync(path.join(work, "sfx", "ko.mp3"));
      expect((await gate(withTaunt(source, TAUNT))).problems).toEqual(["sounds.json declares ko but sfx/ko.mp3 isn't there"]);
      expect((await gate(source)).problems.join("\n")).toMatch(/there's no taunt move/);
    }, 120_000);
  });
});

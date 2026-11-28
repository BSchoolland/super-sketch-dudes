import { beforeAll, describe, expect, it } from "vitest";
import { registerFighter, roster } from "../shared/fighters/index";
import { startMove } from "../shared/fighter";
import type { HookCtx } from "../shared/types";
import { DemoRun, YOU_X, demoMoves, showings, stage, type DemoMove, type Rep, type Showing } from "../client/src/screens/demorun";
import { loadAllHouse } from "./house";

const all = <T,>(job: Generator<void, T>): T => {
  for (;;) { const r = job.next(); if (r.done) return r.value; }
};
const reps = (job: Generator<void, Showing[]>): Rep[] => all(job).map((s) => s.rep);
const plain = (dir: Rep["dir"]): Rep => ({ dir, bar: null, tap: false });
const move = (id: string, name: string): DemoMove => demoMoves(roster[id]).find((m) => m.name === name)!;

beforeAll(async () => {
  await loadAllHouse();
  const base = roster.lampjack;
  // full RAGE turns the special into the forward smash; so does a full bar the player never sees
  const smashWhenFull = (key: string) => (ctx: HookCtx) => {
    if (ctx.f.frame === 1 && ctx.f.bars[key] >= 10) { startMove(ctx.state, ctx.f, "fsmash"); return; }
    base.hooks.flash(ctx);
  };
  registerFighter({
    ...base, id: "raging",
    bars: { ...base.bars, rage: { label: "RAGE", color: "#f00", max: 10 } },
    hooks: { ...base.hooks, flash: smashWhenFull("rage") },
  });
  registerFighter({
    ...base, id: "hidden",
    bars: { ...base.bars, secret: { label: "SECRET", color: "#f00", max: 10, show: () => false } },
    hooks: { ...base.hooks, flash: smashWhenFull("secret") },
  });
});

describe("move demo showings", () => {
  it("find a scene where every move of the house fighters hits the dummy, and play it back the same", () => {
    const missed: string[] = [], kinds = new Map<string, string>();
    for (const id of ["woodstove", "slugbert", "rocket", "wizard", "lampjack"]) {
      for (const m of demoMoves(roster[id])) for (const dir of m.dirs) {
        const s = all(stage(id, "woodstove", m, plain(dir)));
        kinds.set(`${id} ${m.kind}:${dir}`, s.scene.kind);
        if (s.hitAt === null) { missed.push(`${id} ${m.kind}:${dir}`); continue; }
        const run = new DemoRun(id, "woodstove", m, s.rep, s.scene, s.hitAt);
        let hitAt = -1;
        while (!run.done && hitAt < 0) if (run.tick().some((e) => e.t === "hit" && e.attacker === 0 && e.victim === 1)) hitAt = run.frame - 1;
        expect(hitAt, `${id} ${m.kind}:${dir} played back`).toBe(s.hitAt);
      }
    }
    expect(missed).toEqual([]);
    expect([...kinds.values()]).toContain("spring");
    // lampjack's down special is a counter: the dummy has to swing into it
    expect(kinds.get("lampjack special:d")).toBe("attack");
  });

  it("put the dummy out where a shot reaches, not where it's fired from", () => {
    const s = all(stage("wizard", "woodstove", move("wizard", "SPECIAL"), plain("n")));
    expect(s.scene.kind).toBe("stand");
    expect(s.scene.x - YOU_X).toBeGreaterThan(400);
  });

  it("meet a shot that sits or crawls soon after it can hurt, not as it fades", () => {
    for (const id of ["slugbert", "wizard"]) {
      const s = all(stage(id, "woodstove", move(id, "DOWN+SPECIAL"), plain("d")));
      expect(s.hitAt, id).not.toBeNull();
      expect(s.hitAt!, id).toBeLessThan(140);
    }
  });

  it("are just the directions when no bar or tap changes what happens", () => {
    // lampjack's HEAT only makes it glow, and its charge never reaches a hit
    for (const m of demoMoves(roster.lampjack)) {
      expect(reps(showings("lampjack", "wizard", m))).toEqual(m.dirs.map(plain));
    }
  });

  it("add the move with a bar full when that makes it another move", () => {
    expect(reps(showings("raging", "wizard", move("raging", "SPECIAL")))).toEqual([plain("n"), { dir: "n", bar: "rage", tap: false }]);
  });

  it("leave out a bar that's never drawn", () => {
    expect(reps(showings("hidden", "wizard", move("hidden", "SPECIAL")))).toEqual([plain("n")]);
  });

  it("tap a held special first when tapping it does something else", () => {
    expect(reps(showings("wizard", "lampjack", move("wizard", "SPECIAL")))).toEqual([{ dir: "n", bar: null, tap: true }, plain("n")]);
  });
});

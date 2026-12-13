import type { FighterDef, Move } from "../types";

/** A def's parts as text, functions as their source, so two builds of different modules compare. */
const text = (v: unknown): string => JSON.stringify(v ?? null, (_k, x) => (typeof x === "function" ? `fn:${x.toString()}` : x));

const playMoves = (moves: Record<string, Move> | undefined): Record<string, Move> =>
  Object.fromEntries(Object.entries(moves ?? {}).filter(([id]) => id !== "taunt"));

/**
 * Where `after` could play differently from `before`, read off the defs: stats, every move but the taunt, hooks,
 * the fighter's own callbacks, bars and forms. Empty when only how it looks changed (draws, looks, the taunt). It
 * can't see a module-level value a hook reads changing; generator/same-game.ts plays both to catch that.
 */
export function playChanges(before: FighterDef, after: FighterDef): string[] {
  const p: string[] = [];
  const same = (what: string, a: unknown, b: unknown) => { if (text(a) !== text(b)) p.push(`${what} changed`); };
  same("stats", before.stats, after.stats);
  const ma = playMoves(before.moves), mb = playMoves(after.moves);
  const ka = Object.keys(ma).sort().join(","), kb = Object.keys(mb).sort().join(",");
  if (ka !== kb) p.push(`the moves changed: before ${ka}; after ${kb}`);
  for (const id of Object.keys(ma)) if (mb[id]) same(`move ${id}`, ma[id], mb[id]);
  same("special()", before.special, after.special);
  same("hooks", before.hooks, after.hooks);
  for (const k of ["onHit", "onHurt", "onFrame", "onProjectileEnd", "form"] as const) same(k, before[k], after[k]);
  same("bars", before.bars, after.bars);
  const fa = Object.keys(before.forms ?? {}).sort().join(","), fb = Object.keys(after.forms ?? {}).sort().join(",");
  if (fa !== fb) p.push(`the forms changed: before ${fa || "none"}; after ${fb || "none"}`);
  else for (const name of Object.keys(before.forms ?? {})) {
    const a = before.forms![name], b = after.forms![name];
    same(`forms.${name}.stats`, a.stats, b.stats);
    same(`forms.${name}.moves`, playMoves(a.moves), playMoves(b.moves));
  }
  return p;
}

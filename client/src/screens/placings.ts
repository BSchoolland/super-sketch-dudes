import type { Fighter, State } from "../../../shared/types";

/** Where a player finished: 1 for the winner (each of a winning team); players who tie share a place, as do team-mates. */
export interface Placing { slot: number; place: number }

/** Negative when `a` lasted longer than `b`: more stocks left, then less damage, then knocked out later. */
function lasted(a: Fighter, b: Fighter): number {
  return b.stocks - a.stocks || (a.stocks > 0 ? a.percent - b.percent : b.outFrame - a.outFrame);
}

/** A finished match's players, best first: the winner, then whoever lasted longest. A team places as its best player. */
export function placings(st: Pick<State, "winner" | "rules" | "fighters">): Placing[] {
  const side = (f: Fighter): number => (st.rules.teams ? f.team : f.slot);
  const best = new Map<number, Fighter>();
  for (const f of st.fighters) {
    const b = best.get(side(f));
    if (!b || lasted(f, b) < 0) best.set(side(f), f);
  }
  const cmp = (a: Fighter, b: Fighter): number => {
    const sa = side(a), sb = side(b);
    return Number(sb === st.winner) - Number(sa === st.winner) || lasted(best.get(sa)!, best.get(sb)!);
  };
  const order = [...st.fighters].sort((a, b) => cmp(a, b) || lasted(a, b) || a.slot - b.slot);
  const sides = [...best.values()];
  return order.map((f) => ({ slot: f.slot, place: 1 + sides.filter((b) => cmp(b, f) < 0).length }));
}

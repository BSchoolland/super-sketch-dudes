import type { Stage, State } from "../../../shared/types";
import { inkPath } from "./paper";

/**
 * What makes a scripted stage readable at a glance: a top you can stand on that the drawing doesn't make obvious
 * gets a firm inked line.
 */

/** A standable top drawn over the stage's art: a thick stroke in `color` with a darker underline. */
export function drawStandable(ctx: CanvasRenderingContext2D, pts: readonly (readonly [number, number])[], color: string, seed: number, width = 8): void {
  ctx.save();
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(41,39,34,0.55)"; ctx.lineWidth = width + 4;
  inkPath(ctx, pts.map(([x, y]) => [x, y + 2]), false, seed); ctx.stroke();
  ctx.strokeStyle = color; ctx.lineWidth = width;
  inkPath(ctx, pts, false, seed); ctx.stroke();
  ctx.restore();
}

/** Platform `i`'s top where it is now, or null when the stage has taken it away. */
export function topNow(state: Pick<State, "platOffsets">, stage: Stage, i: number): [number, number][] | null {
  const o = state.platOffsets[i];
  if (!o || o.off) return null;
  const p = stage.platforms[i];
  const pts: [number, number][] = p.top ? p.top.map(([x, y]) => [x, y]) : [[p.x1, p.y], [p.x2, p.y]];
  return pts.map(([x, y]) => [x + o.dx, y + o.dy]);
}

import { FONT, hatch, inkArc, inkPath, PAPER } from "../render/paper";
import { myBounties } from "../bounties";
import type { BountyBoard } from "../../../shared/bounties";
import { clicked, hover, INK, label, title } from "./ui";

/** A pencil in ink, point down-left, `size` long, centered on x, y. */
export function drawPencil(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, seed = 0, width = 2): void {
  const w = size * 0.26, body = size * 0.62, tip = size * 0.22, rub = size * 0.16;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-Math.PI / 4);
  const left = -size / 2, end = left + tip + body;
  ctx.lineWidth = width; ctx.strokeStyle = INK; ctx.fillStyle = PAPER;
  inkPath(ctx, [[left + tip, -w / 2], [end + rub, -w / 2], [end + rub, w / 2], [left + tip, w / 2]], true, seed);
  ctx.fill(); ctx.stroke();
  inkPath(ctx, [[end, -w / 2], [end, w / 2]], false, seed + 1);
  ctx.stroke();
  inkPath(ctx, [[left + tip, -w / 2], [left, 0], [left + tip, w / 2]], true, seed + 2);
  ctx.fill(); ctx.stroke();
  inkPath(ctx, [[left + tip * 0.35, -w * 0.18], [left, 0], [left + tip * 0.35, w * 0.18]], true, seed + 3);
  ctx.fillStyle = INK; ctx.fill();
  ctx.restore();
}

/** The level: its number in a small ink circle. */
export function drawLevelBadge(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, level: number): void {
  inkArc(ctx, x, y, r, 0, Math.PI * 2, INK, 2.2, 7);
  ctx.fillStyle = PAPER; ctx.fill();
  inkArc(ctx, x, y, r, 0, Math.PI * 2, INK, 2.2, 7);
  title(ctx, String(level), x, y + r * 0.38, r * 1.1, INK);
}

/** XP toward the next level: a pencil-gray ring, filled in ink `share` of the way round from the top. */
export function drawXpRing(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, share: number): void {
  inkArc(ctx, x, y, r, 0, Math.PI * 2, "rgba(41,39,34,0.15)", 4, 11);
  if (share > 0) inkArc(ctx, x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, share), INK, 4, 12);
}

/** A bar in ink, hatched `share` of the way along. */
export function drawInkBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, share: number, seed = 0): void {
  const s = Math.max(0, Math.min(1, share));
  if (s > 0) {
    ctx.save();
    inkPath(ctx, [[x, y], [x + w * s, y], [x + w * s, y + h], [x, y + h]], true, seed);
    ctx.clip();
    hatch(ctx, x, y, w * s, h, INK);
    ctx.restore();
  }
  inkPath(ctx, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true, seed + 1);
  ctx.lineWidth = 2; ctx.strokeStyle = INK; ctx.stroke();
}

/** A folded paper map in ink, a dashed way across it to an X, `size` wide, centered on x, y. */
export function drawMapIcon(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, seed = 0, width = 2): void {
  const w = size, h = size * 0.78, d = size * 0.09, l = x - w / 2, t = y - h / 2;
  const xs = [0, 1, 2, 3].map((i) => l + (w * i) / 3);
  ctx.save();
  ctx.lineWidth = width; ctx.strokeStyle = INK; ctx.fillStyle = PAPER; ctx.lineJoin = "round";
  const top = xs.map((px, i) => [px, t + (i % 2 ? d : 0)] as const), bottom = xs.map((px, i) => [px, t + h + (i % 2 ? d : 0)] as const);
  inkPath(ctx, [...top, ...bottom.reverse()], true, seed);
  ctx.fill(); ctx.stroke();
  for (let i = 1; i < 3; i++) {
    inkPath(ctx, [[xs[i], t + (i % 2 ? d : 0)], [xs[i], t + h + (i % 2 ? d : 0)]], false, seed + i);
    ctx.lineWidth = width * 0.7; ctx.stroke();
  }
  ctx.setLineDash([size * 0.07, size * 0.07]);
  ctx.lineWidth = width * 0.8;
  inkPath(ctx, [[l + w * 0.12, t + h * 0.78], [l + w * 0.38, t + h * 0.5], [l + w * 0.6, t + h * 0.62], [l + w * 0.76, t + h * 0.36]], false, seed + 4);
  ctx.stroke();
  ctx.setLineDash([]);
  const cx = l + w * 0.8, cy = t + h * 0.3, r = size * 0.08;
  ctx.lineWidth = width;
  inkPath(ctx, [[cx - r, cy - r], [cx + r, cy + r]], false, seed + 5); ctx.stroke();
  inkPath(ctx, [[cx + r, cy - r], [cx - r, cy + r]], false, seed + 6); ctx.stroke();
  ctx.restore();
}

/** An ink dot with a number in it, on the corner of something that has rewards waiting. */
function waitingDot(ctx: CanvasRenderingContext2D, x: number, y: number, n: number): void {
  inkArc(ctx, x, y, 13, 0, Math.PI * 2, INK, 2, 4);
  ctx.fillStyle = INK; ctx.fill();
  label(ctx, String(n), x, y + 7, 19, PAPER, "center", 900);
}

/** Map generations show in the corner once they matter to the player: they hold or wait on one, or have made a map. */
export const showsMaps = (b: BountyBoard, madeMaps: number): boolean => b.maps > 0 || b.waiting.some((w) => w.maps) || madeMaps > 0;

/** What the player holds of one thing, as the corner shows it: the number, or ∞ for someone who never runs out of it. */
const countText = (n: number, unlimited: boolean): string => (unlimited && !n ? "∞" : String(n));

/** The map generations the player holds, a map and the number, from `x` rightward, centered on `cy`. */
export function drawMapBalance(ctx: CanvasRenderingContext2D, x: number, cy: number, size = 46): void {
  const b = myBounties.board;
  if (!b) return;
  drawMapIcon(ctx, x + size * 0.55, cy, size, 23, 2.2);
  title(ctx, countText(b.maps, b.mapsUnlimited), x + size * 1.25, cy + size * 0.34, size, INK, "left");
}

let shownHeld = -1, bump = 0;

/**
 * What the player holds: a pencil and the drawings (bonus characters with them), and, once they matter, a map and
 * the map generations, right-aligned to `right` and centered on `cy`; with `level`, the level badge in its XP ring
 * beside them (for a guest, who has no avatar to wear it). Rewards waiting on BOUNTIES are a numbered dot on their
 * icon. A click on it is `clicked`; `left` is where it starts.
 */
export function drawStatus(ctx: CanvasRenderingContext2D, right: number, cy: number, dt: number, opts: { level?: boolean; bonus?: number; madeMaps?: number } = {}): { clicked: boolean; left: number } | null {
  const b = myBounties.board;
  if (!b) return null;
  const drawings = b.held + (opts.bonus ?? 0);
  if (shownHeld >= 0 && drawings !== shownHeld) bump = 1;
  shownHeld = drawings;
  bump = Math.max(0, bump - dt * 2.5);
  const k = 1 + Math.sin(bump * Math.PI) * 0.25;
  let x = right;
  if (opts.level) {
    drawXpRing(ctx, x - 26, cy, 24, (b.level.xp - b.level.from) / (b.level.to - b.level.from));
    drawLevelBadge(ctx, x - 26, cy, 16, b.level.level);
    x -= 70;
  }
  const number = (text: string): number => {
    ctx.save();
    ctx.font = `900 46px ${FONT}`;
    const w = ctx.measureText(text).width;
    ctx.restore();
    title(ctx, text, x, cy + 16, 46, INK, "right");
    return w;
  };
  let nw = number(String(drawings));
  ctx.save();
  ctx.translate(x - nw - 30, cy);
  ctx.scale(k, k);
  drawPencil(ctx, 0, 0, 48, 5, 2.2);
  ctx.restore();
  const draws = b.waiting.reduce((n, w) => n + w.draws, 0);
  if (draws) waitingDot(ctx, x - nw - 8, cy - 24, draws);
  x -= nw + 74;
  if (showsMaps(b, opts.madeMaps ?? 0)) {
    nw = number(countText(b.maps, b.mapsUnlimited));
    drawMapIcon(ctx, x - nw - 30, cy, 44, 21, 2.2);
    const maps = b.waiting.reduce((n, w) => n + w.maps, 0);
    if (maps) waitingDot(ctx, x - nw - 8, cy - 24, maps);
    x -= nw + 74;
  }
  const box = { x: x + 14, y: cy - 32, w: right - x - 14, h: 64 };
  if (hover(box.x, box.y, box.w, box.h)) document.body.style.cursor = "pointer";
  return { clicked: clicked(box.x, box.y, box.w, box.h), left: box.x };
}

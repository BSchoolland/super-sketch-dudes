import { FONT, hatch, inkArc, inkPath, PAPER } from "../render/paper";
import { myBounties } from "../bounties";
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

let shownHeld = -1, bump = 0;

/**
 * The drawings the player holds: a pencil and the number, right-aligned to `right` and centered on `cy`; with `level`,
 * the level badge in its XP ring beside them (for a guest, who has no avatar to wear it). A click on it is `clicked`.
 */
export function drawStatus(ctx: CanvasRenderingContext2D, right: number, cy: number, dt: number, opts: { level?: boolean } = {}): { clicked: boolean } | null {
  const b = myBounties.board;
  if (!b) return null;
  if (shownHeld >= 0 && b.held !== shownHeld) bump = 1;
  shownHeld = b.held;
  bump = Math.max(0, bump - dt * 2.5);
  const k = 1 + Math.sin(bump * Math.PI) * 0.25;
  let x = right;
  if (opts.level) {
    drawXpRing(ctx, x - 26, cy, 24, (b.level.xp - b.level.from) / (b.level.to - b.level.from));
    drawLevelBadge(ctx, x - 26, cy, 16, b.level.level);
    x -= 70;
  }
  ctx.save();
  ctx.font = `900 46px ${FONT}`;
  const nw = ctx.measureText(String(b.held)).width;
  ctx.restore();
  title(ctx, String(b.held), x, cy + 16, 46, INK, "right");
  ctx.save();
  ctx.translate(x - nw - 30, cy);
  ctx.scale(k, k);
  drawPencil(ctx, 0, 0, 48, 5, 2.2);
  ctx.restore();
  // something waits on the board to be claimed
  if (b.waiting.length) {
    // rewards wait on the board: an ink dot with how many
    const dx = x - nw - 8, dy = cy - 24;
    inkArc(ctx, dx, dy, 13, 0, Math.PI * 2, INK, 2, 4);
    ctx.fillStyle = INK; ctx.fill();
    label(ctx, String(b.waiting.reduce((n, w) => n + w.draws, 0)), dx, dy + 7, 19, PAPER, "center", 900);
  }
  const box = { x: x - nw - 60, y: cy - 32, w: right - (x - nw - 60), h: 64 };
  if (hover(box.x, box.y, box.w, box.h)) document.body.style.cursor = "pointer";
  return { clicked: clicked(box.x, box.y, box.w, box.h) };
}

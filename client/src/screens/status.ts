import { FONT, inkArc, inkPath, PAPER, PENCIL } from "../render/paper";
import { myBounties } from "../bounties";
import { clicked, hover, INK, label, title } from "./ui";

const YELLOW = "#f6d34a", PINK = "#f3a0a0", GOLD = "#f6e27a";

/** A pencil, point down-left, `size` long, centered on x, y. */
export function drawPencil(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, seed = 0): void {
  const w = size * 0.26, body = size * 0.62, tip = size * 0.22, rub = size * 0.16;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-Math.PI / 4);
  const left = -size / 2;
  // eraser, body, wood, lead
  inkPath(ctx, [[left + tip + body, -w / 2], [left + tip + body + rub, -w / 2], [left + tip + body + rub, w / 2], [left + tip + body, w / 2]], true, seed);
  ctx.fillStyle = PINK; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = INK; ctx.stroke();
  inkPath(ctx, [[left + tip, -w / 2], [left + tip + body, -w / 2], [left + tip + body, w / 2], [left + tip, w / 2]], true, seed + 1);
  ctx.fillStyle = YELLOW; ctx.fill(); ctx.stroke();
  inkPath(ctx, [[left + tip, -w / 2], [left, 0], [left + tip, w / 2]], true, seed + 2);
  ctx.fillStyle = "#e9c89a"; ctx.fill(); ctx.stroke();
  inkPath(ctx, [[left + tip * 0.35, -w * 0.18], [left, 0], [left + tip * 0.35, w * 0.18]], true, seed + 3);
  ctx.fillStyle = INK; ctx.fill();
  ctx.restore();
}

/** The level: a star with the number in it. */
export function drawLevelStar(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, level: number): void {
  inkPath(ctx, Array.from({ length: 10 }, (_, i) => { const a = -Math.PI / 2 + (i / 10) * Math.PI * 2, rr = i % 2 ? r * 0.62 : r; return [x + Math.cos(a) * rr, y + Math.sin(a) * rr] as [number, number]; }), true, 7);
  ctx.fillStyle = GOLD; ctx.fill();
  ctx.lineWidth = 2.2; ctx.strokeStyle = INK; ctx.stroke();
  title(ctx, String(level), x, y + r * 0.32, r * 0.9, INK);
}

/** A ring `share` of the way round, from the top, clockwise: XP toward the next level. */
export function drawXpRing(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, share: number): void {
  inkArc(ctx, x, y, r, 0, Math.PI * 2, "rgba(41,39,34,0.18)", 5, 11);
  if (share > 0) inkArc(ctx, x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, share), "#e0b520", 6, 12);
}

let shownHeld = -1, bump = 0;

/**
 * The player's drawings and level, wherever the corner has room: a pencil with how many they hold, and the level star.
 * Drawn right-aligned to `right`, centered on `cy`. Returns its box; a click on it is `clicked`.
 */
export function drawStatus(ctx: CanvasRenderingContext2D, right: number, cy: number, dt: number, opts: { star?: boolean } = {}): { x: number; y: number; w: number; h: number; clicked: boolean } | null {
  const b = myBounties.board;
  if (!b) return null;
  if (shownHeld >= 0 && b.held !== shownHeld) bump = 1;
  shownHeld = b.held;
  bump = Math.max(0, bump - dt * 2.5);
  const k = 1 + Math.sin(bump * Math.PI) * 0.25;
  const star = opts.star ?? true;
  const w = (star ? 96 : 0) + 150, h = 70, x = right - w, y = cy - h / 2;
  const over = hover(x, y, w, h);
  if (over) document.body.style.cursor = "pointer";
  inkPath(ctx, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true, 71);
  ctx.fillStyle = PAPER; ctx.fill();
  ctx.lineWidth = over ? 3 : 1.8; ctx.strokeStyle = INK; ctx.stroke();
  ctx.save();
  ctx.translate(x + 40, cy);
  ctx.scale(k, k);
  drawPencil(ctx, 0, 0, 58, 5);
  ctx.restore();
  title(ctx, String(b.held), x + 76, cy + 16, 44, b.held ? INK : "#c0392b", "left");
  ctx.font = `900 44px ${FONT}`;
  label(ctx, `/${b.cap}`, x + 80 + ctx.measureText(String(b.held)).width, cy + 16, 20, PENCIL, "left", 700);
  if (b.waiting.length) {
    // something waits to be claimed: a dot
    inkArc(ctx, x + 136, y + 12, 8, 0, Math.PI * 2, INK, 1.5, 3);
    ctx.fillStyle = "#c0392b"; ctx.fill();
  }
  if (star) {
    const sx = x + w - 48;
    drawXpRing(ctx, sx, cy, 30, (b.level.xp - b.level.from) / (b.level.to - b.level.from));
    drawLevelStar(ctx, sx, cy, 22, b.level.level);
  }
  return { x, y, w, h, clicked: clicked(x, y, w, h) };
}

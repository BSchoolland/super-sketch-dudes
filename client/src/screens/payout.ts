import type { LevelStanding, Payout, Reward } from "../../../shared/bounties";
import { inkPath, PENCIL } from "../render/paper";
import { INK, label, title } from "./ui";

const GOLD = "#f6e27a";

/** "+2 characters · +40 XP" */
export function rewardText(r: Reward): string {
  const parts: string[] = [];
  if (r.draws) parts.push(`+${r.draws} drawing${r.draws === 1 ? "" : "s"}`);
  if (r.xp) parts.push(`+${r.xp} XP`);
  return parts.join(" · ");
}

/** A pencilled bar, `share` of it filled. */
export function drawBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, share: number, fill = GOLD, seed = 3): void {
  const s = Math.max(0, Math.min(1, share));
  if (s > 0) {
    inkPath(ctx, [[x, y], [x + w * s, y], [x + w * s, y + h], [x, y + h]], true, seed);
    ctx.fillStyle = fill;
    ctx.fill();
  }
  inkPath(ctx, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true, seed + 1);
  ctx.lineWidth = 2.2; ctx.strokeStyle = INK; ctx.stroke();
}

/** The level badge and the bar toward the next, `w` wide from `x`. */
export function drawLevel(ctx: CanvasRenderingContext2D, lv: LevelStanding, x: number, y: number, w: number, size = 1): void {
  const r = 34 * size;
  inkPath(ctx, Array.from({ length: 12 }, (_, i) => { const a = (i / 12) * Math.PI * 2, rr = i % 2 ? r * 0.86 : r; return [x + r + Math.cos(a) * rr, y + Math.sin(a) * rr] as [number, number]; }), true, 9);
  ctx.fillStyle = GOLD; ctx.fill();
  ctx.lineWidth = 2.4; ctx.strokeStyle = INK; ctx.stroke();
  title(ctx, String(lv.level), x + r, y + 12 * size, 34 * size, INK);
  const bx = x + r * 2 + 18 * size, bw = w - (bx - x);
  label(ctx, `LEVEL ${lv.level}`, bx, y - 12 * size, 26 * size, INK, "left", 900);
  label(ctx, `${lv.xp - lv.from} / ${lv.to - lv.from} XP`, bx + bw, y - 12 * size, 20 * size, PENCIL, "right", 700);
  drawBar(ctx, bx, y, bw, 18 * size, (lv.xp - lv.from) / (lv.to - lv.from));
  label(ctx, `next level: ${rewardText(lv.next)}`, bx, y + 44 * size, 19 * size, PENCIL, "left", 700);
}

/**
 * What a match paid, on a note pinned above the results: its XP, each bounty it finished and each level it reached.
 * `t`: seconds it has been up (it drops in).
 */
export function drawPayout(ctx: CanvasRenderingContext2D, p: Payout, cx: number, bottom: number, t: number): void {
  const lines: { text: string; big?: boolean; gold?: boolean }[] = [];
  for (const l of p.levels) lines.push({ text: `LEVEL ${l.level}!  ${rewardText(l.reward)}`, big: true, gold: true });
  for (const b of p.bounties) lines.push({ text: `BOUNTY DONE: ${b.text}  ${rewardText(b.reward)}`, gold: true });
  if (p.waiting) lines.push({ text: `You're holding all you can: ${p.waiting} waiting on BOUNTIES to claim, or turn into XP` });
  const w = 760, lh = 40, h = 70 + lines.length * lh;
  const drop = Math.min(1, t * 4), y = bottom - h - (1 - drop) * 30;
  ctx.save();
  ctx.globalAlpha = drop;
  ctx.translate(cx, y + h / 2);
  ctx.rotate(-0.012);
  ctx.translate(-w / 2, -h / 2);
  inkPath(ctx, [[0, 0], [w, 0], [w, h], [0, h]], true, 21);
  ctx.fillStyle = "#fbf8f0"; ctx.fill();
  ctx.lineWidth = 2.4; ctx.strokeStyle = INK; ctx.stroke();
  title(ctx, `+${p.xp} XP${p.draws ? `   +${p.draws} DRAWING${p.draws === 1 ? "" : "S"}` : ""}`, w / 2, 48, 36, INK);
  lines.forEach((l, i) => {
    const ly = 58 + (i + 1) * lh - 8;
    if (l.gold) { inkPath(ctx, [[24, ly - 28], [w - 24, ly - 28], [w - 24, ly + 8], [24, ly + 8]], true, 30 + i); ctx.fillStyle = "rgba(246,226,122,0.55)"; ctx.fill(); }
    label(ctx, l.text, w / 2, ly, l.big ? 30 : 24, INK, "center", l.big ? 900 : 700, w - 60);
  });
  ctx.restore();
}

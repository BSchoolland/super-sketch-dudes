import type { Payout, Reward } from "../../../shared/bounties";
import { FONT } from "../render/paper";
import { card, INK, label, title } from "./ui";
import { drawMapIcon, drawPencil } from "./status";

const ICON = { pencil: 30, map: 40 };

/** Width of `text` at a size and weight. */
function widthOf(ctx: CanvasRenderingContext2D, text: string, size: number, weight: number): number {
  ctx.save();
  ctx.font = `${weight} ${size}px ${FONT}`;
  const w = ctx.measureText(text).width;
  ctx.restore();
  return w;
}

/** A line of text and then a pencil per drawing and a map per map generation, centered on `cx`. */
function rewardLine(ctx: CanvasRenderingContext2D, text: string, r: Reward, cx: number, y: number, size: number, weight: number, seed: number): void {
  const draws = r.draws ?? 0, maps = r.maps ?? 0;
  const icons = draws * ICON.pencil + maps * ICON.map + (draws || maps ? 14 : 0);
  const tw = widthOf(ctx, text, size, weight), x = cx - (tw + icons) / 2;
  label(ctx, text, x, y, size, INK, "left", weight);
  let ix = x + tw + 14;
  const iy = y - size * 0.35;
  for (let i = 0; i < draws; i++, ix += ICON.pencil) drawPencil(ctx, ix + ICON.pencil / 2, iy, 32, seed + i * 3, 1.6);
  for (let i = 0; i < maps; i++, ix += ICON.map) drawMapIcon(ctx, ix + ICON.map / 2, iy, 32, seed + 20 + i * 3, 1.6);
}

function payoutLines(p: Payout): { text: string; reward: Reward; big?: boolean }[] {
  const lines: { text: string; reward: Reward; big?: boolean }[] = [];
  for (const l of p.levels) lines.push({ text: `LEVEL ${l.level}`, reward: l.reward, big: true });
  for (const b of p.bounties) lines.push({ text: `✓ ${b.text}`, reward: b.reward });
  if (p.waiting.draws || p.waiting.maps) lines.push({ text: "you're full: waiting on BOUNTIES", reward: p.waiting });
  return lines;
}

const LINE_H = 42;
/** The note's size. */
export function payoutSize(p: Payout): { w: number; h: number } {
  return { w: 760, h: 76 + payoutLines(p).length * LINE_H };
}

/**
 * What a match paid, on a note beside the result screen's buttons: its XP with the drawings and map generations it added, each
 * bounty it finished and each level it reached. `t`: seconds it has been up (it drops in).
 */
export function drawPayout(ctx: CanvasRenderingContext2D, p: Payout, cx: number, bottom: number, t: number): void {
  const lines = payoutLines(p), lh = LINE_H, { w, h } = payoutSize(p);
  const drop = Math.min(1, t * 4), y = bottom - h - (1 - drop) * 30;
  ctx.save();
  ctx.globalAlpha = drop;
  ctx.translate(cx, y + h / 2);
  ctx.rotate(-0.012);
  ctx.translate(-w / 2, -h / 2);
  card(ctx, 0, 0, w, h, "", false);
  // the headline: XP, then a pencil and how many drawings, a map and how many map generations
  const parts: { text: string; icon?: "pencil" | "map" }[] = [{ text: `+${p.xp} XP` }];
  if (p.draws) parts.push({ text: `+${p.draws}`, icon: "pencil" });
  if (p.maps) parts.push({ text: `+${p.maps}`, icon: "map" });
  const gap = 40, iconW = 46;
  const total = parts.reduce((n, q) => n + widthOf(ctx, q.text, 36, 900) + (q.icon ? iconW : 0), 0) + gap * (parts.length - 1);
  let x = w / 2 - total / 2;
  parts.forEach((q, i) => {
    const tw = widthOf(ctx, q.text, 36, 900);
    title(ctx, q.text, x, 50, 36, INK, "left");
    x += tw;
    if (q.icon === "pencil") drawPencil(ctx, x + iconW / 2 + 2, 38, 40, 70 + i, 2);
    if (q.icon === "map") drawMapIcon(ctx, x + iconW / 2 + 4, 38, 38, 80 + i, 2);
    x += (q.icon ? iconW : 0) + gap;
  });
  lines.forEach((l, i) => rewardLine(ctx, l.text, l.reward, w / 2, 62 + (i + 1) * lh - 6, l.big ? 30 : 24, l.big ? 900 : 700, 100 + i * 10));
  ctx.restore();
}

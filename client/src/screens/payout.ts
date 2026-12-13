import type { LevelStanding, Payout, Reward } from "../../../shared/bounties";
import { card, INK, label, title } from "./ui";

/** "+2 drawings · +40 XP" */
export function rewardText(r: Reward): string {
  const parts: string[] = [];
  if (r.draws) parts.push(`+${r.draws} drawing${r.draws === 1 ? "" : "s"}`);
  if (r.xp) parts.push(`+${r.xp} XP`);
  return parts.join(" · ");
}

/**
 * What a match paid, on a note pinned above the results: its XP, each bounty it finished and each level it reached.
 * `t`: seconds it has been up (it drops in).
 */
export function drawPayout(ctx: CanvasRenderingContext2D, p: Payout, cx: number, bottom: number, t: number): void {
  const lines: { text: string; big?: boolean }[] = [];
  for (const l of p.levels) lines.push({ text: `LEVEL ${l.level}  ${rewardText(l.reward)}`, big: true });
  for (const b of p.bounties) lines.push({ text: `✓ ${b.text}  ${rewardText(b.reward)}` });
  if (p.waiting) lines.push({ text: `${p.waiting} waiting on BOUNTIES: you're full` });
  const w = 760, lh = 40, h = 70 + lines.length * lh;
  const drop = Math.min(1, t * 4), y = bottom - h - (1 - drop) * 30;
  ctx.save();
  ctx.globalAlpha = drop;
  ctx.translate(cx, y + h / 2);
  ctx.rotate(-0.012);
  ctx.translate(-w / 2, -h / 2);
  card(ctx, 0, 0, w, h, "", false);
  title(ctx, `+${p.xp} XP${p.draws ? `   +${p.draws} DRAWING${p.draws === 1 ? "" : "S"}` : ""}`, w / 2, 48, 36, INK);
  lines.forEach((l, i) => {
    const ly = 58 + (i + 1) * lh - 8;
    label(ctx, l.text, w / 2, ly, l.big ? 30 : 24, INK, "center", l.big ? 900 : 700, w - 60);
  });
  ctx.restore();
}

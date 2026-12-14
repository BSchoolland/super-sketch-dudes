import { VIEW_H, VIEW_W } from "../render/camera";
import { FONT, inkPath } from "../render/paper";
import type { MenuInput } from "../input/devices";
import { sfx } from "../audio/audio";
import { claimWaiting, convertWaiting, myBounties, refreshBounties } from "../bounties";
import { TIERS, type BountyBoard, type BountyCard, type Reward, type Waiting } from "../../../shared/bounties";
import { backButton, bg, button, card, goTo, grow, hover, keyHint, label, title, type Screen, INK } from "./ui";
import { drawInkBar, drawLevelBadge, drawMapIcon, drawPencil, drawXpRing } from "./status";
import { myLibrary } from "../fighters";

const X = VIEW_W / 2 - 600, W = 1200, Y0 = 270, BOTTOM = VIEW_H - 150, FADED = "rgba(41,39,34,0.8)";
/** The bounties' grid: a row per difficulty, its name in the margin, its cards side by side. */
const TIER_W = 150, GAP = 20;

/** There's room for some of it now. */
const claimable = (b: BountyBoard, w: Waiting): boolean => (w.draws > 0 && b.held < b.cap) || (w.maps > 0 && b.maps < b.mapCap);

/** One line of the screen: a waiting reward across it, or a difficulty's bounties side by side. */
type Row = { kind: "waiting"; w: Waiting } | { kind: "tier"; tier: string; cards: BountyCard[] };

/** Icons for drawings and map generations, a pencil or a map each, from `x` toward the right; how wide they took. */
function drawIcons(ctx: CanvasRenderingContext2D, draws: number, maps: number, x: number, cy: number, seed: number): number {
  for (let i = 0; i < draws; i++) drawPencil(ctx, x + 17 + i * 34, cy, 38, seed + i * 5, 1.8);
  for (let i = 0; i < maps; i++) drawMapIcon(ctx, x + draws * 34 + 24 + i * 46, cy, 38, seed + 40 + i * 5, 1.8);
  return draws * 34 + maps * 46 + (maps ? 4 : 0);
}

/** The reward, ending at `right`: a pencil for each drawing, a map for each map generation, and its XP under them. */
function drawReward(ctx: CanvasRenderingContext2D, r: Reward, right: number, cy: number, seed: number): void {
  const draws = r.draws ?? 0, maps = r.maps ?? 0, xp = r.xp ?? 0;
  if (!draws && !maps) return label(ctx, `+${xp} XP`, right, cy + 9, 26, INK, "right", 800);
  const w = draws * 34 + maps * 46 + (maps ? 4 : 0);
  drawIcons(ctx, draws, maps, right - w, cy - 10, seed);
  if (xp) label(ctx, `+${xp} XP`, right, cy + 30, 18, FADED, "right", 700);
}

/** "3h 20m" */
function until(at: number): string {
  const min = Math.max(1, Math.ceil((at - Date.now()) / 60_000));
  return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h ${min % 60}m`;
}

/** A tick, hand-drawn. */
function tick(ctx: CanvasRenderingContext2D, x: number, y: number, seed: number): void {
  inkPath(ctx, [[x - 16, y], [x - 4, y + 13], [x + 18, y - 16]], false, seed);
  ctx.lineWidth = 4; ctx.strokeStyle = INK; ctx.stroke();
}

/** BOUNTIES: rewards waiting to be claimed, then today's bounties, a row for each difficulty. */
export class BountiesScreen implements Screen {
  t = 0;
  sel = 0;
  /** Which of a difficulty's bounties is picked. */
  private col = 0;
  /** On a waiting reward: 0 CLAIM, 1 its XP. */
  private choice = 0;
  private busy = false;
  constructor(private onBack: () => Screen) {}
  enter(): void {
    void refreshBounties();
  }
  private rows(b: BountyBoard): Row[] {
    const tiers = TIERS.map((tier) => ({ kind: "tier" as const, tier, cards: b.cards.filter((c) => c.tier === tier) })).filter((r) => r.cards.length);
    return [...b.waiting.map((w) => ({ kind: "waiting" as const, w })), ...tiers];
  }
  private layout(n: number): { step: number; h: number } {
    const step = Math.min(130, (BOTTOM - Y0) / Math.max(1, n));
    return { step, h: step - 14 };
  }
  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    if (m.back) { sfx.menuBack(); return this.onBack(); }
    const b = myBounties.board;
    if (!b) return null;
    const rows = this.rows(b), n = rows.length;
    if (this.sel >= n) this.sel = 0;
    if (m.up) { this.sel = (this.sel + n - 1) % n; sfx.menuMove(); }
    if (m.down) { this.sel = (this.sel + 1) % n; sfx.menuMove(); }
    const row = rows[this.sel];
    if (row?.kind === "tier") {
      this.col = Math.min(this.col, row.cards.length - 1);
      if (m.left && this.col > 0) { this.col--; sfx.menuMove(); }
      if (m.right && this.col < row.cards.length - 1) { this.col++; sfx.menuMove(); }
    }
    if (row?.kind === "waiting") {
      if (!claimable(b, row.w)) this.choice = 1;
      else if (m.left || m.right) { this.choice = 1 - this.choice; sfx.menuMove(); }
      if (m.confirm) this.act(row.w, this.choice ? "convert" : "claim");
    }
    return null;
  }
  draw(ctx: CanvasRenderingContext2D, dt: number): void {
    bg(ctx, this.t);
    title(ctx, "BOUNTIES", VIEW_W / 2, 110, 72);
    const b = myBounties.board;
    if (b) this.drawHeader(ctx, b);
    if (!b) {
      label(ctx, myBounties.error ? "Couldn't load your bounties." : "…", VIEW_W / 2, 400, 34, FADED);
    } else {
      const rows = this.rows(b), { step, h } = this.layout(rows.length);
      rows.forEach((row, i) => {
        const y = Y0 + i * step, selected = i === this.sel;
        if (row.kind === "waiting") {
          if (hover(X, y, W, h)) this.sel = i;
          this.drawWaiting(ctx, b, row.w, y, h, selected, i);
          return;
        }
        label(ctx, row.tier.toUpperCase(), X + TIER_W - 24, y + h / 2 + 10, 28, FADED, "right", 900);
        const n = row.cards.length, cw = (W - TIER_W - GAP * (n - 1)) / n;
        row.cards.forEach((c, j) => {
          const x = X + TIER_W + j * (cw + GAP);
          if (hover(x, y, cw, h)) { this.sel = i; this.col = j; }
          this.drawBounty(ctx, c, x, y, cw, h, selected && j === this.col, i * 2 + j);
        });
      });
      label(ctx, `New bounties in ${until(b.resetsAt)}`, VIEW_W / 2, BOTTOM + 40, 22, FADED, "center", 700);
    }
    if (backButton(ctx)) goTo(this.onBack());
    keyHint(ctx, "click, or arrows · Esc: back");
  }

  /** The level and its XP bar on the left; on the right the map generations, then the drawings, each out of the most they can hold. */
  private drawHeader(ctx: CanvasRenderingContext2D, b: BountyBoard): void {
    const cy = 205, lv = b.level;
    drawXpRing(ctx, X + 30, cy, 30, (lv.xp - lv.from) / (lv.to - lv.from));
    drawLevelBadge(ctx, X + 30, cy, 21, lv.level);
    label(ctx, `LEVEL ${lv.level}`, X + 76, cy - 6, 28, INK, "left", 900);
    drawInkBar(ctx, X + 76, cy + 6, 260, 16, (lv.xp - lv.from) / (lv.to - lv.from), 5);
    label(ctx, `${lv.xp - lv.from} / ${lv.to - lv.from} XP`, X + 348, cy + 21, 18, FADED, "left", 700);
    /** "12 / 15" ending at `right`, the icon before it; where it starts. */
    const held = (n: number, cap: number, right: number, icon: (x: number) => void): number => {
      ctx.font = `700 26px ${FONT}`;
      const capW = ctx.measureText(`/ ${cap}`).width;
      ctx.font = `900 56px ${FONT}`;
      const nW = ctx.measureText(String(n)).width;
      label(ctx, `/ ${cap}`, right, cy + 20, 26, FADED, "right", 700);
      title(ctx, String(n), right - capW - 8, cy + 20, 56, INK, "right");
      icon(right - capW - nW - 44);
      return right - capW - nW - 76;
    };
    const left = held(b.held, b.cap, X + W, (x) => drawPencil(ctx, x, cy, 56, 9, 2.4));
    const bonus = myLibrary.standing?.bonus ?? 0;
    if (bonus) label(ctx, `+${bonus} bonus`, X + W, cy + 46, 18, FADED, "right", 700);
    held(b.maps, b.mapCap, left - 20, (x) => drawMapIcon(ctx, x - 6, cy, 50, 19, 2.4));
  }

  private drawBounty(ctx: CanvasRenderingContext2D, c: BountyCard, x: number, y: number, w: number, h: number, selected: boolean, i: number): void {
    ctx.save();
    if (c.done) ctx.globalAlpha = 0.45;
    card(ctx, x, y, w, h, INK, selected);
    // the text and its progress on the left, the reward on the right
    const r = c.reward, rewardW = Math.max(90, (r.draws ?? 0) * 34 + (r.maps ?? 0) * 46);
    const tx = x + 28, room = w - 28 - 26 - rewardW - 24;
    // a long bounty takes two lines rather than shrinking to fit one
    const text = c.text.toUpperCase();
    ctx.font = `900 28px ${FONT}`;
    if (ctx.measureText(text).width > room) {
      const words = text.split(" "), half = Math.ceil(words.length / 2);
      title(ctx, words.slice(0, half).join(" "), tx, y + h * 0.3, 24, INK, "left", room);
      title(ctx, words.slice(half).join(" "), tx, y + h * 0.3 + 26, 24, INK, "left", room);
    } else title(ctx, text, tx, y + h * 0.44, 28, INK, "left", room);
    const bar = Math.min(220, w - 28 - 150 - 70);
    drawInkBar(ctx, tx, y + h * 0.66, bar, 14, c.progress / c.count, 20 + i);
    label(ctx, `${c.progress} / ${c.count}`, tx + bar + 14, y + h * 0.66 + 13, grow(20, 11), selected ? INK : FADED, "left", 700);
    drawReward(ctx, c.reward, x + w - 26, y + h / 2, 30 + i * 10);
    ctx.restore();
    if (c.done) tick(ctx, x + w - 60, y + h * 0.3, 60 + i);
  }

  /** A reward that didn't fit: CLAIM it once there's room, or take its XP. */
  private drawWaiting(ctx: CanvasRenderingContext2D, b: BountyBoard, w: Waiting, y: number, h: number, selected: boolean, i: number): void {
    const can = claimable(b, w);
    card(ctx, X, y, W, h, INK, selected);
    const tx = X + 50 + drawIcons(ctx, w.draws, w.maps, X + 26, y + h / 2, 90 + i);
    const bw = 170, bh = Math.min(64, h - 24), by = y + (h - bh) / 2;
    const claimX = X + W - 2 * bw - 40, xpX = X + W - bw - 20, room = claimX - tx - 16;
    const big = Math.min(32, h * 0.36), small = Math.min(grow(20, 11), h * 0.26);
    title(ctx, w.from.toUpperCase(), tx, y + h / 2 - 2, big, INK, "left", room);
    const full = w.draws ? "you're full: draw one to claim" : "you're full: draw a map to claim";
    label(ctx, can ? "waiting" : full, tx, y + h / 2 + small + 4, small, selected ? INK : FADED, "left", 700, room);
    if (button(ctx, claimX, by, bw, bh, "CLAIM", { size: 26, disabled: !can || this.busy, focused: selected && this.choice === 0 })) this.act(w, "claim");
    if (button(ctx, xpX, by, bw, bh, `+${w.draws * b.xpPerDrawing + w.maps * b.xpPerMap} XP`, { size: 26, disabled: this.busy, focused: selected && this.choice === 1 })) this.act(w, "convert");
  }

  private act(w: Waiting, what: "claim" | "convert"): void {
    if (this.busy) return;
    sfx.menuConfirm();
    this.busy = true;
    (what === "claim" ? claimWaiting(w.id) : convertWaiting(w.id)).finally(() => (this.busy = false));
  }
}

import { VIEW_H, VIEW_W } from "../render/camera";
import { inkPath } from "../render/paper";
import type { MenuInput } from "../input/devices";
import { sfx } from "../audio/audio";
import { claimWaiting, convertWaiting, myBounties, refreshBounties } from "../bounties";
import type { BountyBoard, BountyCard, Waiting } from "../../../shared/bounties";
import { backButton, bg, button, card, goTo, grow, hover, keyHint, label, title, type Screen, INK } from "./ui";
import { drawPencil, drawStatus } from "./status";

const X = VIEW_W / 2 - 420, W = 840, Y0 = 190, BOTTOM = VIEW_H - 140, FADED = "rgba(41,39,34,0.8)";

type Row = { kind: "waiting"; w: Waiting } | { kind: "bounty"; c: BountyCard };

/** N pencils in a row, ending at `right`; or, for an XP-only reward, its XP. */
function drawReward(ctx: CanvasRenderingContext2D, draws: number, xp: number, right: number, cy: number, seed: number): void {
  if (!draws) return label(ctx, `+${xp} XP`, right, cy + 9, 26, INK, "right", 800);
  for (let i = 0; i < draws; i++) drawPencil(ctx, right - 18 - i * 34, cy, 40, seed + i * 5, 1.8);
}

/** A tick, hand-drawn. */
function tick(ctx: CanvasRenderingContext2D, x: number, y: number, seed: number): void {
  inkPath(ctx, [[x - 16, y], [x - 4, y + 13], [x + 18, y - 16]], false, seed);
  ctx.lineWidth = 4; ctx.strokeStyle = INK; ctx.stroke();
}

/** BOUNTIES: rewards waiting to be claimed, then today's bounties, one column like BATTLE's. */
export class BountiesScreen implements Screen {
  t = 0;
  sel = 0;
  /** On a waiting reward: 0 CLAIM, 1 its XP. */
  private choice = 0;
  private busy = false;
  constructor(private onBack: () => Screen) {}
  enter(): void {
    void refreshBounties();
  }
  private rows(b: BountyBoard): Row[] {
    return [...b.waiting.map((w) => ({ kind: "waiting" as const, w })), ...b.cards.map((c) => ({ kind: "bounty" as const, c }))];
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
    if (row?.kind === "waiting") {
      if (b.held >= b.cap) this.choice = 1;
      else if (m.left || m.right) { this.choice = 1 - this.choice; sfx.menuMove(); }
      if (m.confirm) this.act(row.w, this.choice ? "convert" : "claim");
    }
    return null;
  }
  draw(ctx: CanvasRenderingContext2D, dt: number): void {
    bg(ctx, this.t);
    title(ctx, "BOUNTIES", VIEW_W / 2, 110, 72);
    drawStatus(ctx, VIEW_W - 50, 80, dt, { level: true });
    const b = myBounties.board;
    if (!b) {
      label(ctx, myBounties.error ? "Couldn't load your bounties." : "…", VIEW_W / 2, 400, 34, FADED);
    } else {
      const rows = this.rows(b), { step, h } = this.layout(rows.length);
      rows.forEach((row, i) => {
        const y = Y0 + i * step, selected = i === this.sel;
        if (hover(X, y, W, h)) { this.sel = i; }
        if (row.kind === "waiting") this.drawWaiting(ctx, b, row.w, y, h, selected, i);
        else this.drawBounty(ctx, row.c, y, h, selected, i);
      });
    }
    if (backButton(ctx)) goTo(this.onBack());
    keyHint(ctx, "click, or up/down · Esc: back");
  }

  private drawBounty(ctx: CanvasRenderingContext2D, c: BountyCard, y: number, h: number, selected: boolean, i: number): void {
    ctx.save();
    if (c.done) ctx.globalAlpha = 0.45;
    card(ctx, X, y, W, h, INK, selected);
    title(ctx, c.text.toUpperCase(), VIEW_W / 2, y + h * 0.48, 36, INK, "center", W - 300);
    label(ctx, `${c.progress} / ${c.count}`, VIEW_W / 2, y + h * 0.82, grow(21, 11), selected ? INK : FADED, "center", 700);
    drawReward(ctx, c.reward.draws ?? 0, c.reward.xp ?? 0, X + W - 30, y + h / 2, 30 + i * 10);
    ctx.restore();
    if (c.done) tick(ctx, X + 50, y + h / 2, 60 + i);
  }

  /** A reward that didn't fit: CLAIM it once there's room, or take its XP. */
  private drawWaiting(ctx: CanvasRenderingContext2D, b: BountyBoard, w: Waiting, y: number, h: number, selected: boolean, i: number): void {
    const full = b.held >= b.cap;
    card(ctx, X, y, W, h, INK, selected);
    for (let k = 0; k < w.draws; k++) drawPencil(ctx, X + 44 + k * 34, y + h / 2, 40, 90 + i + k * 5, 1.8);
    title(ctx, w.from.toUpperCase(), X + 70 + w.draws * 34, y + h * 0.48, 32, INK, "left", W - 520);
    label(ctx, full ? "you're full: draw one to claim" : "waiting", X + 70 + w.draws * 34, y + h * 0.82, grow(20, 11), selected ? INK : FADED, "left", 700);
    const bw = 170, bh = Math.min(64, h - 24), by = y + (h - bh) / 2;
    const claimX = X + W - 2 * bw - 40, xpX = X + W - bw - 20;
    if (button(ctx, claimX, by, bw, bh, "CLAIM", { size: 26, disabled: full || this.busy, focused: selected && this.choice === 0 })) this.act(w, "claim");
    if (button(ctx, xpX, by, bw, bh, `+${w.draws * b.xpPerDrawing} XP`, { size: 26, disabled: this.busy, focused: selected && this.choice === 1 })) this.act(w, "convert");
  }

  private act(w: Waiting, what: "claim" | "convert"): void {
    if (this.busy) return;
    sfx.menuConfirm();
    this.busy = true;
    (what === "claim" ? claimWaiting(w.id) : convertWaiting(w.id)).finally(() => (this.busy = false));
  }
}

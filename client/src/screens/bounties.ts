import { VIEW_W } from "../render/camera";
import { inkLine, inkPath, PENCIL } from "../render/paper";
import type { MenuInput } from "../input/devices";
import { sfx } from "../audio/audio";
import { claimWaiting, convertWaiting, myBounties, refreshBounties } from "../bounties";
import { TIERS, type BountyBoard, type BountyCard } from "../../../shared/bounties";
import { backButton, bg, button, card, goTo, label, title, type Screen, INK } from "./ui";
import { drawBar, drawLevel, rewardText } from "./payout";
import { drawPencil } from "./status";

const COL_W = 560, COL_GAP = 40, TOP = 330, CARD_H = 150, CARD_GAP = 22;
const TIER_NAMES = { easy: "EASY", medium: "MEDIUM", hard: "HARD" } as const;
const RED = "#c0392b";

/** "5h 12m" */
function until(at: number): string {
  const min = Math.max(1, Math.ceil((at - Date.now()) / 60_000));
  return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h ${min % 60}m`;
}

function stamp(ctx: CanvasRenderingContext2D, x: number, y: number, text: string, seed: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-0.18);
  inkPath(ctx, [[-78, -30], [78, -30], [78, 30], [-78, 30]], true, seed);
  ctx.lineWidth = 3.5; ctx.strokeStyle = RED; ctx.stroke();
  title(ctx, text, 0, 14, 40, RED);
  ctx.restore();
}

function drawCard(ctx: CanvasRenderingContext2D, c: BountyCard, x: number, y: number, i: number): void {
  card(ctx, x, y, COL_W, CARD_H, "", false, c.done ? 0.75 : 1);
  label(ctx, c.text, x + 24, y + 46, 28, c.done ? PENCIL : INK, "left", 800, COL_W - 48);
  label(ctx, rewardText(c.reward), x + 24, y + 86, 23, c.done ? PENCIL : INK, "left", 700);
  if (c.done) return stamp(ctx, x + COL_W - 110, y + CARD_H - 52, "DONE", 40 + i);
  drawBar(ctx, x + 24, y + CARD_H - 42, COL_W - 170, 20, c.progress / c.count, "#f6e27a", 50 + i);
  label(ctx, `${c.progress} / ${c.count}`, x + COL_W - 24, y + CARD_H - 24, 26, INK, "right", 800);
}

/** Today's bounties, the player's level, the drawings they hold and any that wait to be claimed. */
export class BountiesScreen implements Screen {
  t = 0;
  private busy = false;
  constructor(private onBack: () => Screen) {}
  enter(): void {
    void refreshBounties();
  }
  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    if (m.back) { sfx.menuBack(); return this.onBack(); }
    return null;
  }
  draw(ctx: CanvasRenderingContext2D): void {
    bg(ctx, this.t);
    title(ctx, "BOUNTIES", VIEW_W / 2, 110, 84, INK);
    inkLine(ctx, VIEW_W / 2 - 230, 128, VIEW_W / 2 + 230, 122, INK, 3);
    const b = myBounties.board;
    if (!b) {
      label(ctx, myBounties.error ? "Couldn't load your bounties." : "…", VIEW_W / 2, 400, 34, PENCIL);
    } else {
      drawLevel(ctx, b.level, 120, 220, 700);
      this.drawPile(ctx, b);
      const left = (VIEW_W - (COL_W * 3 + COL_GAP * 2)) / 2;
      TIERS.forEach((tier, ti) => {
        const x = left + ti * (COL_W + COL_GAP);
        title(ctx, TIER_NAMES[tier], x + COL_W / 2, TOP + 30, 38, INK);
        b.cards.filter((c) => c.tier === tier).forEach((c, i) => drawCard(ctx, c, x, TOP + 60 + i * (CARD_H + CARD_GAP), ti * 10 + i));
      });
      const below = TOP + 60 + 2 * (CARD_H + CARD_GAP) + 10;
      if (b.waiting.length) this.drawWaiting(ctx, b, left, below);
      else label(ctx, `New bounties in ${until(b.resetsAt)}`, VIEW_W / 2, below + 40, 26, PENCIL, "center", 700);
    }
    if (backButton(ctx)) goTo(this.onBack());
  }

  /** The drawings they hold, out of the most they can, and the day's gift. */
  private drawPile(ctx: CanvasRenderingContext2D, b: BountyBoard): void {
    const right = VIEW_W - 120, cy = 214;
    drawPencil(ctx, right - 330, cy, 96, 5);
    title(ctx, String(b.held), right - 260, cy + 30, 88, b.held ? INK : RED, "left");
    label(ctx, `/ ${b.cap}`, right - 260 + (b.held >= 10 ? 96 : 50), cy + 30, 34, PENCIL, "left", 700);
    // the day's gift, ticked: it's already in the pile
    label(ctx, `✓ +${b.gift} for playing today`, right, cy + 72, 24, PENCIL, "right", 700);
  }

  /** Rewards that didn't fit: claim each (as many as fit) or turn it into XP now; at midnight they turn into XP by themselves. */
  private drawWaiting(ctx: CanvasRenderingContext2D, b: BountyBoard, left: number, y: number): void {
    const w = COL_W * 3 + COL_GAP * 2, rowH = 64;
    const full = b.held >= b.cap;
    label(ctx, full ? `WAITING: you're holding ${b.cap}, the most you can. Draw one, then claim these, or take XP now.` : "WAITING: claim these now.", left, y + 30, 26, INK, "left", 800, w);
    b.waiting.slice(0, 3).forEach((wt, i) => {
      const ry = y + 50 + i * (rowH + 10);
      card(ctx, left, ry, w, rowH, "", false);
      drawPencil(ctx, left + 40, ry + rowH / 2, 40, 80 + i);
      label(ctx, `${wt.from}: +${wt.draws}`, left + 76, ry + 42, 26, INK, "left", 800, w - 600);
      if (button(ctx, left + w - 500, ry + 8, 220, rowH - 16, "CLAIM", { size: 26, disabled: full || this.busy })) this.act(() => claimWaiting(wt.id));
      if (button(ctx, left + w - 260, ry + 8, 240, rowH - 16, `+${wt.draws * b.xpPerDrawing} XP`, { size: 26, disabled: this.busy })) this.act(() => convertWaiting(wt.id));
    });
    label(ctx, `Anything still waiting at midnight turns into XP · new bounties in ${until(b.resetsAt)}`, VIEW_W / 2, y + 50 + Math.min(3, b.waiting.length) * (rowH + 10) + 34, 22, PENCIL, "center", 700);
  }

  private act(go: () => Promise<void>): void {
    sfx.menuConfirm();
    this.busy = true;
    go().finally(() => (this.busy = false));
  }
}

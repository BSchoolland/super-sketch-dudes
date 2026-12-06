import { VIEW_W } from "../render/camera";
import { inkLine, inkPath, PENCIL } from "../render/paper";
import type { MenuInput } from "../input/devices";
import { sfx } from "../audio/audio";
import { myBounties, refreshBounties } from "../bounties";
import { myLibrary, refreshLibrary } from "../fighters";
import { playingAsGuest } from "../account";
import { TIERS, type BountyCard } from "../../../shared/bounties";
import { backButton, bg, card, goTo, label, title, type Screen, INK } from "./ui";
import { drawBar, drawLevel, rewardText } from "./payout";

const COL_W = 560, COL_GAP = 40, TOP = 330, CARD_H = 150, CARD_GAP = 22;
const TIER_NAMES = { easy: "EASY", medium: "MEDIUM", hard: "HARD" } as const;

/** "5h 12m" */
function until(at: number): string {
  const min = Math.max(1, Math.ceil((at - Date.now()) / 60_000));
  return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h ${min % 60}m`;
}

function drawCard(ctx: CanvasRenderingContext2D, c: BountyCard, x: number, y: number, i: number): void {
  card(ctx, x, y, COL_W, CARD_H, "", false, c.done ? 0.75 : 1);
  label(ctx, c.text, x + 24, y + 46, 28, c.done ? PENCIL : INK, "left", 800, COL_W - 48);
  label(ctx, rewardText(c.reward), x + 24, y + 86, 23, c.done ? PENCIL : INK, "left", 700);
  if (c.done) {
    // a stamp across the corner
    ctx.save();
    ctx.translate(x + COL_W - 110, y + CARD_H - 52);
    ctx.rotate(-0.18);
    inkPath(ctx, [[-78, -30], [78, -30], [78, 30], [-78, 30]], true, 40 + i);
    ctx.lineWidth = 3.5; ctx.strokeStyle = "#c0392b"; ctx.stroke();
    title(ctx, "DONE", 0, 14, 40, "#c0392b");
    ctx.restore();
    return;
  }
  drawBar(ctx, x + 24, y + CARD_H - 42, COL_W - 170, 20, c.progress / c.count, "#f6e27a", 50 + i);
  label(ctx, `${c.progress} / ${c.count}`, x + COL_W - 24, y + CARD_H - 24, 26, INK, "right", 800);
}

/** Today's bounties, the player's level, and the new characters they have to draw. */
export class BountiesScreen implements Screen {
  t = 0;
  constructor(private onBack: () => Screen) {}
  enter(): void {
    void refreshBounties();
    void refreshLibrary();
  }
  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    if (m.back || m.confirm) { sfx.menuBack(); return this.onBack(); }
    return null;
  }
  draw(ctx: CanvasRenderingContext2D, dt: number): void {
    bg(ctx, this.t += 0 * dt);
    title(ctx, "BOUNTIES", VIEW_W / 2, 110, 84, INK);
    inkLine(ctx, VIEW_W / 2 - 230, 128, VIEW_W / 2 + 230, 122, INK, 3);
    const b = myBounties.board;
    if (!b) {
      label(ctx, myBounties.error ? "Couldn't load your bounties." : "…", VIEW_W / 2, 400, 34, PENCIL);
    } else {
      drawLevel(ctx, b.level, 120, 220, 760);
      this.drawDraws(ctx, b.earned);
      const left = (VIEW_W - (COL_W * 3 + COL_GAP * 2)) / 2;
      TIERS.forEach((tier, ti) => {
        const x = left + ti * (COL_W + COL_GAP);
        title(ctx, TIER_NAMES[tier], x + COL_W / 2, TOP + 30, 38, INK);
        b.cards.filter((c) => c.tier === tier).forEach((c, i) => drawCard(ctx, c, x, TOP + 60 + i * (CARD_H + CARD_GAP), ti * 10 + i));
      });
      label(ctx, `New bounties in ${until(b.resetsAt)}${b.earned ? ` · up to ${b.keepEarned} earned characters carry over` : ""}`, VIEW_W / 2, TOP + 60 + 2 * (CARD_H + CARD_GAP) + 40, 26, PENCIL, "center", 700);
    }
    if (backButton(ctx)) goTo(this.onBack());
  }

  /** The note with what they can draw now: the day's free ones and the earned ones. */
  private drawDraws(ctx: CanvasRenderingContext2D, earned: number): void {
    const x = VIEW_W - 120 - 700, y = 160, w = 700, h = 130;
    ctx.save();
    ctx.translate(x + w / 2, y + h / 2);
    ctx.rotate(0.015);
    ctx.translate(-w / 2, -h / 2);
    inkPath(ctx, [[0, 0], [w, 0], [w, h - 20], [w - 20, h], [0, h]], true, 61);
    ctx.fillStyle = "#f6e27a"; ctx.fill();
    ctx.lineWidth = 2.4; ctx.strokeStyle = INK; ctx.stroke();
    const st = myLibrary.forge, free = st?.freeLeft ?? 0;
    title(ctx, `${free + earned} NEW CHARACTER${free + earned === 1 ? "" : "S"} TO DRAW`, w / 2, 56, 38, INK, "center", w - 40);
    const freeWords = `${free} free today${st && st.allowance ? ` (${st.allowance} a day)` : ""}`;
    label(ctx, `${freeWords} · ${earned} earned`, w / 2, 96, 25, INK, "center", 700);
    if (playingAsGuest() && st) label(ctx, `sign in for ${st.perPlayerPerDay} free a day`, w / 2, h + 30, 22, PENCIL, "center", 700);
    ctx.restore();
  }
}

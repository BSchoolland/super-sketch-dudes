import { VIEW_H, VIEW_W } from "../render/camera";
import { inkPath, PAPER } from "../render/paper";
import type { MenuInput } from "../input/devices";
import { sfx } from "../audio/audio";
import { seeMapNudge } from "../bounties";
import { drawMapIcon } from "./status";
import { button, label, title, INK } from "./ui";

const W = 1100, H = 560, X = (VIEW_W - W) / 2, Y = (VIEW_H - H) / 2;
const BTN_W = 380, BTN_H = 100, GAP = 40, BTN_Y = Y + H - BTN_H - 50;
const CHOICES = [{ id: "draw", text: "DRAW A MAP" }, { id: "later", text: "LATER" }] as const;
export type MapNudgeChoice = (typeof CHOICES)[number]["id"];

/** Over the title screen, once: the player holds their first map generation, and what it's for. */
export class MapNudgeCard {
  private sel = 0;
  private picked: MapNudgeChoice | null = null;

  /** What they picked, once they have: either way it isn't shown again. */
  update(_dt: number, m: MenuInput): MapNudgeChoice | null {
    if (m.left || m.right) { this.sel = 1 - this.sel; sfx.menuMove(); }
    if (m.confirm || m.start) this.picked = CHOICES[this.sel].id;
    if (m.back) this.picked = "later";
    if (!this.picked) return null;
    sfx.menuConfirm();
    seeMapNudge();
    return this.picked;
  }

  draw(ctx: CanvasRenderingContext2D): void {
    ctx.fillStyle = "rgba(41,39,34,0.45)";
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);
    inkPath(ctx, [[X, Y], [X + W, Y], [X + W, Y + H], [X, Y + H]], true, 31);
    ctx.fillStyle = PAPER; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = INK; ctx.stroke();
    drawMapIcon(ctx, VIEW_W / 2, Y + 95, 110, 41, 3);
    title(ctx, "You earned a map generation!", VIEW_W / 2, Y + 230, 60);
    label(ctx, "Draw a stage, write what happens on it, and it gets built", VIEW_W / 2, Y + 300, 32, INK, "center", 500);
    label(ctx, "for you to fight on.", VIEW_W / 2, Y + 342, 32, INK, "center", 500);
    const x0 = VIEW_W / 2 - BTN_W - GAP / 2;
    CHOICES.forEach((c, i) => {
      if (button(ctx, x0 + i * (BTN_W + GAP), BTN_Y, BTN_W, BTN_H, c.text, { focused: this.sel === i, size: 44 })) { this.sel = i; this.picked = c.id; }
    });
  }
}

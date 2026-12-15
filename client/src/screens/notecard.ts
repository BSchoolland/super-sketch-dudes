import { VIEW_H, VIEW_W } from "../render/camera";
import { inkPath, PAPER } from "../render/paper";
import type { MenuInput } from "../input/devices";
import { sfx } from "../audio/audio";
import { consumeTaps } from "../input/pointer";
import { markNoteSeen } from "../notes";
import type { Note } from "../../../shared/notes";
import { fitLines, LINE } from "./feedbackcard";
import { card, hover, label, title, INK } from "./ui";

const W = 1300, X = (VIEW_W - W) / 2, PAD = 70, HEAD = 140, FOOT = 170, TEXT_MAX = 620;
const OK_W = 300, OK_H = 90;

/** Ben's notes to this player they haven't seen, one card each, over the title screen. */
export class NoteCard {
  /** The OK button as last drawn: the card is as tall as what's on it. */
  private ok = { x: VIEW_W / 2 - OK_W / 2, y: 0, w: OK_W, h: OK_H };
  constructor(private notes: Note[]) {}

  /** True once the last card is closed. */
  update(_dt: number, m: MenuInput): boolean {
    const ok = this.ok;
    const tapped = consumeTaps().some((t) => t.x >= ok.x && t.x <= ok.x + ok.w && t.y >= ok.y && t.y <= ok.y + ok.h);
    if (!(m.confirm || m.start || m.back || tapped)) return false;
    sfx.menuConfirm();
    markNoteSeen(this.notes.shift()!);
    return !this.notes.length;
  }

  draw(ctx: CanvasRenderingContext2D): void {
    const note = this.notes[0];
    if (!note) return;
    const fit = fitLines(ctx, note.text, W - 2 * PAD, TEXT_MAX, 30, 18);
    const h = HEAD + fit.lines.length * fit.size * LINE + FOOT, y = (VIEW_H - h) / 2;
    ctx.fillStyle = "rgba(41,39,34,0.45)";
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);
    inkPath(ctx, [[X, y], [X + W, y], [X + W, y + h], [X, y + h]], true, 17);
    ctx.fillStyle = PAPER; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = INK; ctx.stroke();
    title(ctx, "A note from the developer", VIEW_W / 2, y + 95, 64);
    fit.lines.forEach((l, i) => label(ctx, l, X + PAD, y + HEAD + fit.size + i * fit.size * LINE, fit.size, INK, "left", 500));
    const ok = this.ok;
    ok.y = y + h - OK_H - 40;
    if (hover(ok.x, ok.y, ok.w, ok.h)) document.body.style.cursor = "pointer";
    card(ctx, ok.x, ok.y, ok.w, ok.h, INK, true);
    title(ctx, "OK", VIEW_W / 2, ok.y + ok.h / 2 + 16, 46);
  }
}

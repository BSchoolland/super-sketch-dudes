import { VIEW_H, VIEW_W } from "../render/camera";
import { PENCIL } from "../render/paper";
import type { LibraryEntry, Player } from "../../../shared/account";
import { practiceDummy } from "../fighters";
import { fighterLoad } from "../gen";
import { card, grow, label, small, title, INK } from "./ui";
import type { Button } from "./buttons";
import { drawBy } from "./by";
import { drawImageIn } from "./images";
import { inkRect } from "../render/paper";
import { wrapped } from "./text";
import { MoveDemo } from "./movedemo";
import { demoMoves, type DemoMove } from "./demorun";
import { roster } from "../../../shared/fighters/index";
import { drawStillPolishing, madeOn } from "./character";
import { Celebration } from "../render/celebration";

export const DEMO = { x: 90, y: 100, w: 1060 };
export const COL_X = 1210, COL_W = 620, ROW_H = 56, ROW_GAP = 10;
/** The baseline of "by NAME", under the character's name. */
const BY_Y = DEMO.y + 130;

/** One of the fighter's moves as a button in the right-hand column, or its win celebration. */
export interface MoveRow { i: number; head: string; move: DemoMove | "win"; x: number; y: number; w: number; h: number }

/** Where the move rows end: above the buttons along the bottom. */
const ROWS_END = VIEW_H - 166;

/** The fighter's moves (none until its bundle has loaded): one column, or on a small screen two of taller rows. Squeezed to end above the bottom buttons. */
export function moveRows(e: Pick<LibraryEntry, "id" | "polishing">, top: number): MoveRow[] {
  const def = roster[e.id];
  if (!def) return [];
  const moves: { head: string; move: DemoMove | "win" }[] = [...demoMoves(def).map((move) => ({ head: move.name, move })), { head: "WIN", move: "win" }];
  const cols = small() ? 2 : 1, colGap = 12, w = (COL_W - (cols - 1) * colGap) / cols;
  const full = small() ? 84 + 12 : ROW_H + ROW_GAP;
  const end = ROWS_END - (e.polishing ? grow(80, 30) : 0);
  const pitch = Math.min(full, (end - top) / Math.ceil(moves.length / cols)), h = pitch * (small() ? 84 / 96 : ROW_H / full);
  return moves.map((m, i) => ({ i, ...m, x: COL_X + (i % cols) * (w + colGap), y: top + Math.floor(i / cols) * pitch, w, h }));
}

export type DetailSource = Pick<LibraryEntry, "id" | "name" | "tagline" | "bundleUrl" | "drawingUrl" | "polishing" | "createdAt">;
/** Who made someone else's character, and how many online matches it has been in. */
export interface Credit { creator: Pick<Player, "name">; plays: number }

/**
 * A ready library character big: a live preview of it (against the practice dummy) on the left,
 * name, tagline and its moves on the right. Hover or focus a move and the preview does it; otherwise
 * it cycles through them all. The pinned drawing is dated with the day it was made.
 */
export class CharacterDetail {
  private demo: MoveDemo | null = null;
  /** The WIN row's celebration, while it's the one shown; `rest`: seconds since it finished, before it goes again. */
  private win: { show: Celebration; rest: number } | null = null;
  /** The celebration has played through once since the cycle came to it. */
  private winShown = false;
  /** The row the preview is on while nothing is hovered or focused. */
  private cycle = 0;
  /** Where the move buttons start, below however many lines the tagline took. */
  movesTop = 330;

  constructor(readonly entry: DetailSource, private credit: Credit | null = null) {}

  /** The "by NAME" line, as a button to its maker's page. */
  makerButton(): Button {
    return { id: "maker", x: COL_X - 10, y: BY_Y - 52, w: COL_W - 250, h: small() ? 84 : 66, text: "", custom: true };
  }

  private demoReady(): MoveDemo | null {
    if (this.demo) return this.demo;
    const you = this.entry.bundleUrl ? fighterLoad(this.entry.bundleUrl) : null;
    const dummy = practiceDummy.choice ? fighterLoad(practiceDummy.choice.bundleUrl) : null;
    if (you?.state !== "ready" || (dummy && dummy.state === "loading")) return null;
    this.demo = new MoveDemo(this.entry.id, dummy?.state === "ready" ? practiceDummy.choice!.id : null);
    return this.demo;
  }

  /** `maker`: whether "by NAME" is a button here, and has the focus. */
  draw(ctx: CanvasRenderingContext2D, rows: MoveRow[], active: MoveRow | null, dt: number, maker: { focused: boolean } | null = null): void {
    const e = this.entry;
    const h = (DEMO.w * VIEW_H) / VIEW_W;
    const demo = this.demoReady();
    if (!active && rows.length) {
      if (demo?.shownAll || this.winShown) { this.cycle++; this.winShown = false; }
      active = rows[this.cycle % rows.length];
    }
    const shown = active?.move ?? null;
    if (demo) {
      if (shown === "win") {
        // the demo stands still under it, and its last move's sound stops
        demo.play(null);
        this.drawWin(ctx, h, dt);
      } else {
        if (this.win) { this.win.show.skip(); this.win = null; }
        demo.play(shown);
        demo.update(dt);
        demo.draw(ctx, DEMO.x, DEMO.y, DEMO.w, dt);
      }
    } else {
      drawImageIn(ctx, e.drawingUrl, DEMO.x, DEMO.y + (h - DEMO.w * 0.5) / 2, DEMO.w * 0.5);
      label(ctx, "…", DEMO.x + DEMO.w / 2, DEMO.y + h / 2, 60, PENCIL);
    }
    // the drawing it all came from, pinned to the corner
    const pin = 170;
    ctx.save();
    ctx.translate(DEMO.x + DEMO.w - pin + 24, DEMO.y - 30);
    ctx.rotate(0.04);
    drawImageIn(ctx, e.drawingUrl, 0, 0, pin);
    inkRect(ctx, 0, 0, pin, pin, INK, 1.6);
    // dated under the sketch, ending inside the demo frame (its edge is 24 in from the pin's)
    label(ctx, madeOn(e.createdAt), pin - 34, pin + 22, grow(20, 10), PENCIL, "right", 800, pin);
    ctx.restore();

    title(ctx, e.name ?? "?", COL_X, DEMO.y + 70, 80, INK, "left", COL_W);
    let ty = DEMO.y + 130;
    if (this.credit) {
      const plays = this.credit.plays;
      const size = grow(28, 12);
      drawBy(ctx, this.credit.creator.name, COL_X, BY_Y, size, COL_W - 260, maker);
      label(ctx, `${plays} online ${plays === 1 ? "game" : "games"}`, COL_X + COL_W, BY_Y, size, PENCIL, "right", 800, 250);
      ty += 64;
    }
    if (e.tagline) ty += wrapped(ctx, e.tagline, COL_X, ty, COL_W, grow(30, 12), INK, 3, "left") + 24;
    this.movesTop = ty;
    const head = grow(24, 12), note = grow(22, 10);
    for (const r of rows) {
      const on = r === active;
      card(ctx, r.x, r.y, r.w, r.h, INK, on);
      title(ctx, r.head, r.x + 20, r.y + r.h / 2 + 9 + (head - 24) * 0.36, head, INK, "left", small() ? r.w - 40 : undefined);
      // the bars that make this move something else when full
      const bars = r.move === "win" ? null : demo?.barsFor(r.move);
      if (bars?.length) label(ctx, `+ ${bars.join(" + ")}`, r.x + r.w - 20, r.y + r.h / 2 + 8 + (note - 22) * 0.36, note, PENCIL, "right", 800);
    }
    if (e.polishing) {
      const last = rows[rows.length - 1], y = (last ? last.y + last.h : this.movesTop) + grow(46, 18), size = grow(40, 16);
      drawStillPolishing(ctx, COL_X + 6, y, size, performance.now() / 1000);
      label(ctx, "still adding its sounds and a taunt", COL_X + size * 2.2, y + size * 0.15, grow(24, 11), PENCIL, "left", 700, COL_W - size * 2.2);
    }
    if (!practiceDummy.choice) label(ctx, "no practice dummy yet", DEMO.x + DEMO.w / 2, DEMO.y + h + 34, grow(22, 11), PENCIL);
  }

  /** The win celebration in the preview box, over and over with a beat between; the cycle moves on after one. */
  private drawWin(ctx: CanvasRenderingContext2D, h: number, dt: number): void {
    const def = roster[this.entry.id];
    if (!this.win || this.win.rest > 1) {
      this.win = { show: new Celebration({ fighters: [def], title: def.name, sub: "", ring: null, inkOnly: INK, voice: def }), rest: 0 };
    }
    const w = this.win;
    if (w.show.done) {
      w.rest += dt;
      this.winShown = true;
    } else w.show.update(dt);
    const box = { x: DEMO.x, y: DEMO.y, w: DEMO.w, h };
    ctx.save();
    ctx.fillStyle = "#f4efe4"; ctx.fillRect(box.x, box.y, box.w, box.h);
    if (!w.show.done) w.show.draw(ctx, box, { x1: box.x, y1: box.y, x2: box.x + box.w, y2: box.y + box.h }, false);
    ctx.restore();
    inkRect(ctx, box.x, box.y, box.w, box.h, INK, 1.6);
  }
}

import { VIEW_H, VIEW_W } from "../render/camera";
import { inkLine, inkPath, PAPER, PENCIL } from "../render/paper";
import type { MenuInput } from "../input/devices";
import { sfx } from "../audio/audio";
import { consumeTaps } from "../input/pointer";
import { library, seeCards } from "../account";
import { fighterLoad } from "../gen";
import { roster } from "../../../shared/fighters/index";
import { FEATURED, type FeaturedCharacter } from "../../../shared/account";
import type { Note, Release } from "../../../shared/releases";
import { drawImageIn, image } from "./images";
import { site } from "../base";
import { drawFighterHop } from "./portrait";
import { wrapped } from "./text";
import { card, grow, hover, label, small, title, INK } from "./ui";

/**
 * The card, wider and taller on a small screen (its words bigger). Each fighter gets a `slot` of the line; its sprite cell
 * is drawn ART big, overlapping its neighbours' empty margins.
 */
function cardLayout(): { W: number; H: number; X: number; Y: number; SLOT: number; FLOOR: number; GO: { w: number; h: number; x: number; y: number } } {
  const W = small() ? 1600 : 1240, H = small() ? 1060 : 1040, X = (VIEW_W - W) / 2, Y = (VIEW_H - H) / 2;
  const go = small() ? { w: 400, h: 120 } : { w: 340, h: 96 };
  return { W, H, X, Y, SLOT: (W - 80) / FEATURED, FLOOR: Y + 340, GO: { ...go, x: VIEW_W / 2 - go.w / 2, y: Y + H - go.h - 34 } };
}
const ART = 210;
/** Seconds per jump, and how far behind its left neighbour each fighter jumps: the lineup jumps in a wave. */
const HOP_S = 1.4, WAVE_S = 0.11;

/** What came out since a returning player last played: one card per release, oldest first, over the title screen. */
export class UpdateCard {
  private t = 0;
  private lineup: FeaturedCharacter[] = [];
  /** How many characters players have made, for a note's {made}; null until it's fetched. */
  private made: number | null = null;

  constructor(private releases: Release[]) {
    library.featured().then(
      ({ characters, made }) => { this.lineup = characters; this.made = made; for (const c of characters) fighterLoad(c.bundleUrl); },
      (error: unknown) => console.error("featured characters failed", error),
    );
  }

  /** True once the last card is closed. */
  update(dt: number, m: MenuInput): boolean {
    this.t += dt;
    const { GO } = cardLayout();
    const tapped = consumeTaps().some((t) => t.x >= GO.x && t.x <= GO.x + GO.w && t.y >= GO.y && t.y <= GO.y + GO.h);
    if (!(m.confirm || m.start || m.back || tapped)) return false;
    sfx.menuConfirm();
    seeCards(this.releases.shift()!.version);
    this.t = 0;
    return !this.releases.length;
  }

  draw(ctx: CanvasRenderingContext2D, _dt: number): void {
    const r = this.releases[0];
    if (!r) return;
    const { W, H, X, Y, SLOT, FLOOR, GO } = cardLayout();
    ctx.fillStyle = "rgba(41,39,34,0.45)";
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);
    inkPath(ctx, [[X, Y], [X + W, Y], [X + W, Y + H], [X, Y + H]], true, 31);
    ctx.fillStyle = PAPER; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = INK; ctx.stroke();

    ctx.save();
    ctx.translate(VIEW_W / 2, Y + 110);
    ctx.rotate(-0.035);
    title(ctx, r.title, 0, 0, 70, INK, "center", W - 120);
    inkLine(ctx, -500, 22, 500, 12, INK, 5);
    ctx.restore();
    label(ctx, `v${r.version}`, X + W - 30, Y + 44, grow(24, 10), PENCIL, "right", 700);

    const n = this.lineup.length;
    if (r.image) drawPicture(ctx, `${site.base}${r.image}`, VIEW_W / 2, (Y + 180 + FLOOR + 60) / 2, W - 260, FLOOR + 60 - (Y + 180));
    else inkLine(ctx, X + 30, FLOOR, X + W - 30, FLOOR + 3, INK, 2.4);
    if (n && !r.image) {
      const x0 = VIEW_W / 2 - (n * SLOT) / 2;
      this.lineup.forEach((c, i) => {
        const cx = x0 + (i + 0.5) * SLOT, box = { x: cx - ART / 2, y: FLOOR - ART, w: ART, h: ART };
        const def = fighterLoad(c.bundleUrl).state === "ready" ? roster[c.id] : null;
        if (def) drawFighterHop(ctx, def, box, (((this.t - i * WAVE_S) / HOP_S) % 1 + 1) % 1);
        else drawImageIn(ctx, c.drawingUrl, cx - SLOT / 2 + 10, FLOOR - SLOT + 10, SLOT - 20);
      });
    }

    let y = r.image ? FLOOR + 115 : Y + 410;
    for (const p of r.note) y += this.paragraph(ctx, p, y, W - 200);

    const over = hover(GO.x, GO.y, GO.w, GO.h);
    if (over) document.body.style.cursor = "pointer";
    card(ctx, GO.x, GO.y, GO.w, GO.h, INK, true);
    const go = grow(46, 17);
    title(ctx, "LET'S GO!", VIEW_W / 2, GO.y + GO.h / 2 + 16 + (go - 46) * 0.36, go, INK);
  }

  /** Draws a note's paragraph from `y` down, a heading over a headed one; returns the height it took. */
  private paragraph(ctx: CanvasRenderingContext2D, p: Note, y: number, w: number): number {
    const made = (text: string) => text.replace("{made}", this.made === null ? "…" : String(this.made));
    const size = grow(28, 11);
    if (typeof p === "string") return wrapped(ctx, made(p), VIEW_W / 2, y, w, size, INK, 4, "center", 600) + 12;
    const head = grow(34, 13);
    title(ctx, p.head.toUpperCase(), VIEW_W / 2, y, head, INK);
    return head * 0.9 + wrapped(ctx, made(p.text), VIEW_W / 2, y + head * 0.9, w, size, INK, 5, "center", 600) + 18;
  }
}

/** A release's picture, taped onto the card a little crooked, fitted into w by h around (cx, cy). */
function drawPicture(ctx: CanvasRenderingContext2D, url: string, cx: number, cy: number, w: number, h: number): void {
  const e = image(url);
  if (!e.ok) return;
  const k = Math.min(w / e.img.naturalWidth, h / e.img.naturalHeight);
  const pw = e.img.naturalWidth * k, ph = e.img.naturalHeight * k;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(0.012);
  ctx.drawImage(e.img, -pw / 2, -ph / 2, pw, ph);
  inkPath(ctx, [[-pw / 2, -ph / 2], [pw / 2, -ph / 2], [pw / 2, ph / 2], [-pw / 2, ph / 2]], true, 7);
  ctx.lineWidth = 3; ctx.strokeStyle = INK; ctx.stroke();
  for (const [tx, rot] of [[-pw / 2 + 40, -0.5], [pw / 2 - 40, 0.45]] as const) {
    ctx.save();
    ctx.translate(tx, -ph / 2);
    ctx.rotate(rot);
    ctx.fillStyle = "rgba(244,239,228,0.82)";
    ctx.fillRect(-46, -14, 92, 28);
    ctx.lineWidth = 1.5; ctx.strokeStyle = PENCIL; ctx.strokeRect(-46, -14, 92, 28);
    ctx.restore();
  }
  ctx.restore();
}

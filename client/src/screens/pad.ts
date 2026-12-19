import { onPointer, type PointerStroke } from "../input/pointer";
import { PAPER, INK } from "../render/paper";
import { decodePng, pngDataUrl, type Pixels } from "./png";
import { Surface, type Op } from "../draw/surface";
import { paintLive } from "../draw/live";
import { hexRgba } from "../draw/tile";
import { strokesOf, type Strokes, type StrokesMark } from "../../../shared/strokes";

export const PAD_PX = 768;
/** Pen colours, black first. Lines are solid: the sheet model reads clean ink best. */
export const COLORS = [INK, "#e4483f", "#e98a2d", "#ddb51d", "#329854", "#287ad4", "#8b5a2b", "#7b4fb8"];
export const SIZES = [0.25, 0.6, 1, 1.5, 2.2];

export type ToolKind = "pen" | "eraser" | "fill" | "pick";
export interface Tool { kind: ToolKind; color: string }

type StrokeKind = "pen" | "eraser";

/** A pad's marks as a draft keeps them: each picture with its pixels, as a PNG data URL. */
export type SavedMark = Exclude<StrokesMark, { kind: "picture" }> | (Extract<StrokesMark, { kind: "picture" }> & { png: string });
interface Stroke { kind: StrokeKind; color: string; width: number; points: number[] }

const BASE_WIDTH: Record<StrokeKind, number> = { pen: 18, eraser: 40 };
/** How far outside the pad a press still starts a stroke, in view pixels: a finger landing just off the edge draws what it drags in. */
const START_MARGIN = 40;
const WHOLE = { x: 0, y: 0, w: PAD_PX, h: PAD_PX };

/**
 * The 768x768 drawing: a stack of marks (strokes, fills, pictures and clears) on a Surface (draw/surface.ts, the
 * map pad's too), the PNG sent being exactly what was drawn whatever the browser does to canvas readback. A fill may
 * not reach the edge: it would flood the background.
 */
export class DrawPad {
  tool: Tool = { kind: "pen", color: INK };
  size = 2;
  locked = false;
  /** When (performance.now) a fill was last refused for reaching the edge. */
  leakedAt = -Infinity;
  /** Called with the pixel under a press while the tool is "pick". */
  onPick: ((r: number, g: number, b: number) => void) | null = null;
  private surface = new Surface(hexRgba(PAPER), hexRgba(PAPER), WHOLE);
  /** Marks taken off by undo, most recent last; any new mark drops them. */
  private undone: Op[] = [];
  private current: { id: number; stroke: Stroke } | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(public rect: { x: number; y: number; w: number; h: number }) {}

  /** Goes up with every mark added or undone. */
  get revision(): number { return this.surface.revision; }

  attach(): void {
    if (!this.unsubscribe) this.unsubscribe = onPointer((stroke) => this.pointer(stroke));
  }

  detach(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.finishStroke();
    this.surface.release();
  }

  get blank(): boolean {
    const ops = this.surface.ops;
    return !ops.length || ops[ops.length - 1].kind === "clear";
  }

  /** Pen strokes and fills since the last clear; a picture laid down counts as a whole drawing. */
  get lines(): number {
    let n = 0;
    const ops = this.surface.ops;
    for (let i = ops.length - 1; i >= 0; i--) {
      const m = ops[i].mark;
      if (m.kind === "clear") break;
      if (m.kind === "picture") return Infinity;
      if (m.kind === "pen" || m.kind === "fill") n++;
    }
    return n;
  }

  get canUndo(): boolean { return this.surface.ops.length > 0; }
  get canRedo(): boolean { return this.undone.length > 0; }

  undo(): void {
    if (this.locked || !this.surface.ops.length) return;
    this.undone.push(this.surface.pop()!);
  }

  redo(): void {
    if (this.locked || !this.undone.length) return;
    this.surface.push(this.undone.pop()!);
  }

  clear(): void {
    if (this.locked || this.blank) return;
    this.add(this.surface.clear());
  }

  /** Lays down a whole picture (a copied character's drawing, an attached image); it undoes and clears like any mark. */
  startFrom(pixels: Pixels, source: string | null): void {
    this.finishStroke();
    this.add(this.surface.picture({ kind: "picture", source }, fitted(pixels, PAD_PX)));
  }

  /** The marks on the pad (not the undone ones), as the archive keeps them. */
  strokes(): Strokes {
    this.finishStroke();
    return strokesOf(this.surface.ops.map((o) => o.mark), PAD_PX);
  }

  /** Every finished mark on the pad (not the undone ones, nor a stroke still being drawn), pictures with their pixels: what `restore` puts back. */
  async saved(): Promise<SavedMark[]> {
    // unrounded, unlike strokesOf: a fill has to flood exactly what it flooded before
    return Promise.all(this.surface.ops.map(async (op): Promise<SavedMark> => {
      const m = op.mark;
      if (op.kind === "picture") return { kind: "picture", source: op.mark.source, png: await pictureUrl(op.image) };
      if (m.kind === "fill") return { kind: "fill", x: m.x, y: m.y, color: m.color };
      if (m.kind === "pen" || m.kind === "eraser") return { kind: m.kind, color: m.color, width: m.width, points: [...m.points] };
      return { kind: "clear" };
    }));
  }

  /** Puts `saved()` marks back on a blank pad, as marks that undo like any other. */
  async restore(marks: SavedMark[]): Promise<void> {
    if (this.surface.ops.length) throw new Error("restore needs a blank pad");
    const pictures = await Promise.all(marks.map((m) => (m.kind === "picture" ? decodePng(dataBytes(m.png)) : null)));
    marks.forEach((m, i) => {
      const op = m.kind === "picture" ? this.surface.picture({ kind: "picture", source: m.source }, pictures[i]!)
        : m.kind === "fill" ? this.surface.fill(m, WHOLE, false)
        : m.kind === "clear" ? this.surface.clear()
        : this.surface.line(m);
      if (!op) throw new Error(`a saved ${m.kind} mark wouldn't go back on the pad`);
      this.surface.push(op);
    });
  }

  /** The drawing as a PNG data URL. */
  async toPng(): Promise<string> {
    this.finishStroke();
    return pngDataUrl(this.surface.read(WHOLE));
  }

  draw(ctx: CanvasRenderingContext2D, at = this.rect): void {
    ctx.save();
    ctx.translate(at.x, at.y);
    ctx.scale(at.w / PAD_PX, at.h / PAD_PX);
    this.surface.draw(ctx, WHOLE, WHOLE);
    if (this.current) {
      const s = this.current.stroke;
      ctx.beginPath(); ctx.rect(0, 0, PAD_PX, PAD_PX); ctx.clip();
      paintLive(ctx, s.points, s.width, s.kind === "eraser" ? PAPER : s.color);
    }
    ctx.restore();
  }

  private pointer(e: PointerStroke): void {
    if (this.locked) return;
    const { x, y, w, h } = this.rect;
    const k = PAD_PX / w;
    const pts = e.points.map((p) => [(p.x - x) * k, (p.y - y) * (PAD_PX / h)] as const);
    if (e.phase === "down") {
      const [px, py] = pts[0], m = START_MARGIN * k;
      if (this.current || px < -m || py < -m || px > PAD_PX + m || py > PAD_PX + m) return;
      const ix = Math.max(0, Math.min(PAD_PX - 1, Math.floor(px))), iy = Math.max(0, Math.min(PAD_PX - 1, Math.floor(py)));
      const off = px < 0 || py < 0 || px >= PAD_PX || py >= PAD_PX;
      if (off && this.tool.kind !== "pen" && this.tool.kind !== "eraser") return;
      if (this.tool.kind === "fill") { this.fill(ix, iy); return; }
      if (this.tool.kind === "pick") { const [r, g, b] = this.surface.pixel(ix, iy); this.onPick?.(r, g, b); return; }
      this.current = { id: e.id, stroke: { kind: this.tool.kind, color: this.tool.color, width: BASE_WIDTH[this.tool.kind] * SIZES[this.size], points: [px, py] } };
      return;
    }
    if (!this.current || this.current.id !== e.id) return;
    for (const [px, py] of pts) this.current.stroke.points.push(px, py);
    if (e.phase === "up") this.finishStroke();
  }

  private finishStroke(): void {
    if (!this.current) return;
    const stroke = this.current.stroke;
    this.current = null;
    // a tap that ended where it started is a dot
    if (stroke.points.length === 4 && stroke.points[0] === stroke.points[2] && stroke.points[1] === stroke.points[3]) stroke.points.length = 2;
    // begun off the pad and never on it: nothing to keep, or to undo
    const op = this.surface.line(stroke);
    if (op) this.add(op);
  }

  /** Refused (null) when the region reaches the pad's edge (it would flood the background) or is that colour already. */
  private fill(x: number, y: number): void {
    const op = this.surface.fill({ kind: "fill", x, y, color: this.tool.color }, WHOLE, false);
    if (!op) { this.leakedAt = performance.now(); return; }
    this.add(op);
  }

  private add(op: Op): void {
    this.undone.length = 0;
    this.surface.push(op);
  }
}

/** A picture's PNG, made once: a draft is kept every second and the picture never changes. */
const pictureUrls = new WeakMap<Pixels, Promise<string>>();
function pictureUrl(p: Pixels): Promise<string> {
  let url = pictureUrls.get(p);
  if (!url) pictureUrls.set(p, (url = pngDataUrl(p)));
  return url;
}

const dataBytes = (url: string): Uint8Array => Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0));

/** A picture scaled to fit an n×n pad, centred: averaged over each pixel's footprint shrinking, bilinear growing. */
export function fitted(p: Pixels, n: number): Pixels {
  const data = new Uint8ClampedArray(n * n * 4);
  const k = n / Math.max(p.w, p.h);
  const dw = p.w * k, dh = p.h * k, ox = (n - dw) / 2, oy = (n - dh) / 2;
  const at = (x: number, y: number, c: number) => p.data[(Math.min(p.h - 1, Math.max(0, y)) * p.w + Math.min(p.w - 1, Math.max(0, x))) * 4 + c];
  const out = [0, 0, 0, 0];
  for (let y = Math.max(0, Math.floor(oy)); y < Math.min(n, Math.ceil(oy + dh)); y++) {
    for (let x = Math.max(0, Math.floor(ox)); x < Math.min(n, Math.ceil(ox + dw)); x++) {
      const sx = (x + 0.5 - ox) / k, sy = (y + 0.5 - oy) / k;
      if (sx < 0 || sy < 0 || sx >= p.w || sy >= p.h) continue;
      if (k < 1) {
        const fx1 = Math.floor((x - ox) / k), fx2 = Math.max(fx1 + 1, Math.ceil((x + 1 - ox) / k));
        const fy1 = Math.floor((y - oy) / k), fy2 = Math.max(fy1 + 1, Math.ceil((y + 1 - oy) / k));
        out.fill(0);
        let m = 0;
        for (let yy = fy1; yy < fy2; yy++) for (let xx = fx1; xx < fx2; xx++, m++) for (let c = 0; c < 4; c++) out[c] += at(xx, yy, c);
        for (let c = 0; c < 4; c++) out[c] /= m;
      } else {
        const x0 = Math.floor(sx - 0.5), y0 = Math.floor(sy - 0.5), fx = sx - 0.5 - x0, fy = sy - 0.5 - y0;
        for (let c = 0; c < 4; c++) {
          out[c] = (at(x0, y0, c) * (1 - fx) + at(x0 + 1, y0, c) * fx) * (1 - fy) + (at(x0, y0 + 1, c) * (1 - fx) + at(x0 + 1, y0 + 1, c) * fx) * fy;
        }
      }
      data.set(out, (y * n + x) * 4);
    }
  }
  return { w: n, h: n, data };
}

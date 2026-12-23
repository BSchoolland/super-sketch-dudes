import { onPointer, type PointerStroke } from "../input/pointer";
import { PAPER } from "../render/paper";
import { FONT } from "../screens/ui";
import { pngDataUrl } from "../screens/png";
import { Surface, type Op } from "../draw/surface";
import { paintLive } from "../draw/live";
import { hexRgba, type Rect } from "../draw/tile";
import type { StrokesMark } from "../../../shared/strokes";
import { MAP_PAD, MAP_PAD_MAX, MAP_STROKES_VERSION, type MapStrokes, type MapText } from "../../../shared/map-strokes";

/**
 * The map pad: a page (1600x1000 to start) with two layers. Drawing is the map's art; Markup is the maker's notes to
 * whoever builds it (strokes and text), drawn over a faded drawing. Every point is kept in surface pixels; zoom only
 * changes the view, and scrolling past an edge grows the page that way (and the other way too, to keep its shape).
 * Surface coordinates never move as it grows (the page's corner can go negative); strokes() hands them out from the
 * page's corner. Each layer is a Surface (draw/surface.ts), the character pad's: the same lines, fills (a tap that
 * reaches the page's edge is refused) and undo; the notes are see-through over the drawing.
 */
export const MAP_SIZES = [2, 4, 7, 11, 16, 22, 30, 40, 55, 75] as const;
export const TEXT_SIZES = [18, 22, 26, 30, 36, 44, 52, 62, 74, 90] as const;
export type Layer = "drawing" | "markup";
export type MapTool = "pen" | "eraser" | "fill" | "text" | "hand" | "pick";
const { w: W, h: H } = MAP_PAD;
const ZOOM_MAX = 8;
/** The page grows in steps of this many surface pixels. */
const GROW = 100;
/** The pictures sent are at most this big; a bigger page is sent scaled down by halves to fit. */
const PICTURE_MAX = { w: 4800, h: 3000 };

/** The page: where its corner is in surface pixels, and its size. */
type Page = Rect;

type Entry = { kind: "mark"; op: Op } | { kind: "text"; before: MapText | null; after: MapText | null; at: number };

let measuring: CanvasRenderingContext2D | null = null;
const measure = (): CanvasRenderingContext2D => (measuring ??= document.createElement("canvas").getContext("2d")!);

export class MapPad {
  layer: Layer = "drawing";
  tool: MapTool = "pen";
  color = "#292722";
  /** The markup layer's own color, so notes stay red while the drawing changes color. */
  noteColor = "#e4483f";
  size = 3;
  /** 1 = the starting page fits the rect. */
  zoom = 1;
  /** The surface point at the middle of the rect. */
  cx = W / 2; cy = H / 2;
  page: Page = { x: 0, y: 0, w: W, h: H };
  revision = 0;
  /** A text the maker is placing or editing: where, and which (null: a new one). */
  editing: { x: number; y: number; index: number | null } | null = null;
  locked = false;
  /** When (performance.now) a fill tap was last refused for reaching the page's edge: drawFillLeak says so. */
  leakedAt = -Infinity;
  /** Called with the color under a press while the tool is "pick" (ADVANCED's eyedropper). */
  onPick: ((r: number, g: number, b: number) => void) | null = null;

  readonly texts: MapText[] = [];
  private surfaces: Record<Layer, Surface> = MapPad.surfaces();
  private done: Record<Layer, Entry[]> = { drawing: [], markup: [] };
  private undone: Record<Layer, Entry[]> = { drawing: [], markup: [] };
  private current: { id: number; mark: Extract<StrokesMark, { kind: "pen" | "eraser" }> } | null = null;
  /** Fingers down for a pinch: id -> last point. */
  private touches = new Map<number, { x: number; y: number }>();
  private pinch: { d: number; mx: number; my: number } | null = null;
  private pan: { id: number; x: number; y: number } | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(public rect: { x: number; y: number; w: number; h: number }) {}

  private static surfaces(): Record<Layer, Surface> {
    return { drawing: new Surface(hexRgba(PAPER), hexRgba(PAPER)), markup: new Surface([0, 0, 0, 0], hexRgba(PAPER)) };
  }

  /** Starts from a map's strokes (a copy to edit): both layers and the notes' text, nothing to undo yet. */
  load(s: MapStrokes): void {
    const page = { x: 0, y: 0, w: s.size[0], h: s.size[1] };
    this.page = page;
    this.surfaces = MapPad.surfaces();
    this.pictureChanged();
    for (const layer of ["drawing", "markup"] as const) {
      for (const m of s.layers[layer]) {
        const op = this.opOf(layer, m);
        if (op) this.surfaces[layer].push(op, false);
      }
    }
    this.texts.splice(0, this.texts.length, ...s.texts.map((t) => ({ ...t })));
    this.done = { drawing: [], markup: [] };
    this.undone = { drawing: [], markup: [] };
    this.revision++;
    this.fit();
  }

  /** A kept mark made ready for a layer as it is now: a fill floods what's there, within the page. */
  private opOf(layer: Layer, m: StrokesMark): Op | null {
    const s = this.surfaces[layer];
    if (m.kind === "pen" || m.kind === "eraser") return s.line(m);
    if (m.kind === "fill") return s.fill(m, { ...this.page });
    if (m.kind === "clear") return s.clear();
    throw new Error(`a map has no ${m.kind} marks`);
  }

  attach(): void { if (!this.unsubscribe) this.unsubscribe = onPointer((s) => this.pointer(s)); }
  detach(): void {
    this.unsubscribe?.(); this.unsubscribe = null; this.finish();
    this.surfaces.drawing.release(); this.surfaces.markup.release();
  }

  get blank(): boolean { return !this.surfaces.drawing.ops.some((o) => o.kind === "line" && o.mark.kind === "pen" || o.kind === "fill"); }
  get canUndo(): boolean { return this.done[this.layer].length > 0; }
  get canRedo(): boolean { return this.undone[this.layer].length > 0; }
  /** The pen's width in surface pixels. */
  get width(): number { return MAP_SIZES[this.size]; }

  /** View pixels per surface pixel. */
  private get scale(): number { return Math.min(this.rect.w / W, this.rect.h / H) * this.zoom; }
  /** Zoomed all the way out: the whole page in view, or the starting page's view if that's bigger. */
  private get minZoom(): number {
    return Math.min(1, Math.min(this.rect.w / this.page.w, this.rect.h / this.page.h) / Math.min(this.rect.w / W, this.rect.h / H));
  }
  toView(px: number, py: number): { x: number; y: number } {
    const s = this.scale;
    return { x: this.rect.x + this.rect.w / 2 + (px - this.cx) * s, y: this.rect.y + this.rect.h / 2 + (py - this.cy) * s };
  }
  toPad(vx: number, vy: number): { x: number; y: number } {
    const s = this.scale;
    return { x: (vx - this.rect.x - this.rect.w / 2) / s + this.cx, y: (vy - this.rect.y - this.rect.h / 2) / s + this.cy };
  }

  /** Zooms by `k` keeping the surface point under view point (vx, vy) where it is. */
  zoomAt(k: number, vx = this.rect.x + this.rect.w / 2, vy = this.rect.y + this.rect.h / 2): void {
    const before = this.toPad(vx, vy);
    this.zoom = Math.max(this.minZoom, Math.min(ZOOM_MAX, this.zoom * k));
    const after = this.toPad(vx, vy);
    this.cx += before.x - after.x; this.cy += before.y - after.y;
    this.keepInView();
  }
  fit(): void { this.zoom = this.minZoom; this.cx = this.page.x + this.page.w / 2; this.cy = this.page.y + this.page.h / 2; }
  private keepInView(): void {
    const s = this.scale, hw = this.rect.w / 2 / s, hh = this.rect.h / 2 / s, p = this.page;
    this.cx = hw * 2 >= p.w ? p.x + p.w / 2 : Math.max(p.x + hw, Math.min(p.x + p.w - hw, this.cx));
    this.cy = hh * 2 >= p.h ? p.y + p.h / 2 : Math.max(p.y + hh, Math.min(p.y + p.h - hh, this.cy));
  }

  /**
   * Scrolls the view by (dx, dy) view pixels. Scrolling past an edge grows the page that way, in GROW steps, up to
   * MAP_PAD_MAX; zooming never grows it.
   */
  scrollBy(dx: number, dy: number): void {
    const s = this.scale, hw = this.rect.w / 2 / s, hh = this.rect.h / 2 / s;
    this.cx += dx / s; this.cy += dy / s;
    let { x, y, w, h } = this.page;
    const edge = (v: number, up: boolean) => (up ? Math.ceil(v / GROW) : Math.floor(v / GROW)) * GROW;
    if (dx < 0 && this.cx - hw < x) { const nx = Math.max(x + w - MAP_PAD_MAX.w, edge(this.cx - hw, false)); w += x - nx; x = nx; }
    if (dx > 0 && this.cx + hw > x + w) w = Math.min(MAP_PAD_MAX.w, edge(this.cx + hw, true) - x);
    if (dy < 0 && this.cy - hh < y) { const ny = Math.max(y + h - MAP_PAD_MAX.h, edge(this.cy - hh, false)); h += y - ny; y = ny; }
    if (dy > 0 && this.cy + hh > y + h) h = Math.min(MAP_PAD_MAX.h, edge(this.cy + hh, true) - y);
    // the page keeps the box's shape: growing one way grows the other evenly on both sides
    const shape = W / H;
    if (w < h * shape) { const nw = Math.min(MAP_PAD_MAX.w, Math.ceil((h * shape) / GROW) * GROW); x -= Math.round((nw - w) / 2 / GROW) * GROW; w = nw; }
    if (h < w / shape) { const nh = Math.min(MAP_PAD_MAX.h, Math.ceil((w / shape) / GROW) * GROW); y -= Math.round((nh - h) / 2 / GROW) * GROW; h = nh; }
    if (x !== this.page.x || y !== this.page.y || w !== this.page.w || h !== this.page.h) { this.page = { x, y, w, h }; this.pictureChanged(); this.revision++; }
    this.keepInView();
  }

  undo(): void {
    if (this.locked) return;
    const e = this.done[this.layer].pop();
    if (!e) return;
    this.undone[this.layer].push(e);
    if (e.kind === "mark") this.surfaces[this.layer].pop();
    else this.swapText(e.at, e.after, e.before);
    this.revision++;
  }
  redo(): void {
    if (this.locked) return;
    const e = this.undone[this.layer].pop();
    if (!e) return;
    this.done[this.layer].push(e);
    if (e.kind === "mark") this.surfaces[this.layer].push(e.op);
    else this.swapText(e.at, e.before, e.after);
    this.revision++;
  }
  clearLayer(): void { this.add(this.surfaces[this.layer].clear()); }

  /** Puts down, changes (same index) or removes (empty text) a note's text. */
  setText(index: number | null, text: MapText | null): void {
    const at = index ?? this.texts.length;
    const before = index === null ? null : this.texts[index];
    const after = text && text.text.trim() ? text : null;
    if (!before && !after) return;
    this.swapText(at, before, after);
    this.push("markup", { kind: "text", before, after, at });
  }
  /** Text slot `at` goes from `from` to `to`: null to a text inserts it, a text to null removes it. */
  private swapText(at: number, from: MapText | null, to: MapText | null): void {
    if (!from && to) this.texts.splice(at, 0, to);
    else if (from && !to) this.texts.splice(at, 1);
    else if (to) this.texts[at] = to;
  }
  /** The note's text under a surface point, if any. */
  textAt(px: number, py: number): number | null {
    for (let i = this.texts.length - 1; i >= 0; i--) {
      const t = this.texts[i];
      measure().font = `700 ${t.size}px ${FONT}`;
      const w = measure().measureText(t.text).width;
      if (px >= t.x - 8 && px <= t.x + w + 8 && py >= t.y - t.size && py <= t.y + t.size * 0.3) return i;
    }
    return null;
  }

  private push(layer: Layer, e: Entry): void {
    this.done[layer].push(e);
    this.undone[layer].length = 0;
    this.revision++;
  }
  private add(op: Op | null): void {
    if (!op) return;
    this.surfaces[this.layer].push(op);
    this.push(this.layer, { kind: "mark", op });
  }

  private pointer(e: PointerStroke): void {
    if (this.locked) return;
    const inRect = (p: { x: number; y: number }) => p.x >= this.rect.x && p.x <= this.rect.x + this.rect.w && p.y >= this.rect.y && p.y <= this.rect.y + this.rect.h;
    const last = e.points[e.points.length - 1];
    // two fingers: pinch to zoom, drag to pan, and no stroke
    if (e.phase === "down" && inRect(last)) this.touches.set(e.id, last);
    else if (this.touches.has(e.id) && e.phase !== "up") this.touches.set(e.id, last);
    if (this.touches.size >= 2) {
      if (this.current) { this.current = null; }
      const [a, b] = [...this.touches.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      if (this.pinch) {
        this.zoomAt(d / Math.max(1, this.pinch.d), mx, my);
        this.scrollBy(this.pinch.mx - mx, this.pinch.my - my);
      }
      this.pinch = { d, mx, my };
      if (e.phase === "up") { this.touches.delete(e.id); this.pinch = null; }
      return;
    }
    if (e.phase === "up") { this.touches.delete(e.id); this.pinch = null; }

    if (this.tool === "hand") {
      if (e.phase === "down" && inRect(last)) this.pan = { id: e.id, x: last.x, y: last.y };
      else if (this.pan?.id === e.id) {
        this.scrollBy(this.pan.x - last.x, this.pan.y - last.y);
        this.pan.x = last.x; this.pan.y = last.y;
        if (e.phase === "up") this.pan = null;
      }
      return;
    }
    const pts = e.points.map((p) => this.toPad(p.x, p.y));
    if (e.phase === "down") {
      if (!inRect(last) || this.current) return;
      const p = pts[pts.length - 1];
      const pg = this.page;
      const ix = Math.max(pg.x, Math.min(pg.x + pg.w - 1, Math.floor(p.x))), iy = Math.max(pg.y, Math.min(pg.y + pg.h - 1, Math.floor(p.y)));
      if (this.tool === "fill") {
        const op = this.surfaces[this.layer].tapFill({ kind: "fill", x: ix, y: iy, color: this.layer === "markup" ? this.noteColor : this.color }, { ...this.page });
        if (op === "leaks") this.leakedAt = performance.now();
        else this.add(op);
        return;
      }
      if (this.tool === "pick") {
        // the color as it shows: the notes' ink where there is some, the drawing under it otherwise
        const note = this.surfaces.markup.pixel(ix, iy);
        const [r, g, b] = note[3] > 128 ? note : this.surfaces.drawing.pixel(ix, iy);
        this.onPick?.(r, g, b);
        return;
      }
      if (this.tool === "text") {
        if (this.layer !== "markup") return;
        const hit = this.textAt(p.x, p.y);
        this.editing = hit === null ? { x: p.x, y: p.y, index: null } : { x: this.texts[hit].x, y: this.texts[hit].y, index: hit };
        return;
      }
      const kind = this.tool === "eraser" ? "eraser" : "pen";
      this.current = { id: e.id, mark: { kind, color: this.layer === "markup" ? this.noteColor : this.color, width: this.width, points: [p.x, p.y] } };
      return;
    }
    if (!this.current || this.current.id !== e.id) return;
    for (const p of pts) this.current.mark.points.push(Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10);
    if (e.phase === "up") this.finish();
  }

  private finish(): void {
    if (!this.current) return;
    const m = this.current.mark;
    this.current = null;
    if (m.points.length === 4 && m.points[0] === m.points[2] && m.points[1] === m.points[3]) m.points.length = 2;
    this.add(this.opOf(this.layer, m));
  }

  draw(ctx: CanvasRenderingContext2D): void {
    const { x, y, w, h } = this.rect;
    ctx.save();
    ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    ctx.fillStyle = "#d9d3c4"; ctx.fillRect(x, y, w, h);
    const o = this.toView(0, 0), s = this.scale;
    ctx.translate(o.x, o.y); ctx.scale(s, s);
    const tl = this.toPad(x, y), br = this.toPad(x + w, y + h), view = { x: tl.x, y: tl.y, w: br.x - tl.x, h: br.y - tl.y };
    // the layer being worked on is the one at full strength
    ctx.globalAlpha = this.layer === "markup" ? 0.45 : 1;
    this.surfaces.drawing.draw(ctx, view, this.page);
    ctx.globalAlpha = this.layer === "markup" ? 1 : 0.55;
    this.surfaces.markup.draw(ctx, view, this.page);
    this.drawTexts(ctx);
    ctx.globalAlpha = 1;
    if (this.current) {
      const m = this.current.mark;
      paintLive(ctx, m.points, m.width, m.kind === "pen" ? m.color : this.layer === "drawing" ? PAPER : "#ffffff");
    }
    ctx.restore();
  }

  private drawTexts(ctx: CanvasRenderingContext2D): void {
    ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    for (const t of this.texts) { ctx.fillStyle = t.color; ctx.font = `700 ${t.size}px ${FONT}`; ctx.fillText(t.text, t.x, t.y); }
  }

  /** How many halvings the page is sent at: none unless it's bigger than PICTURE_MAX. */
  private get pictureLevel(): number {
    let level = 0;
    while (this.page.w / 2 ** level > PICTURE_MAX.w || this.page.h / 2 ** level > PICTURE_MAX.h) level++;
    return level;
  }
  /** The surfaces keep thumbnails at the level the page is sent at. */
  private pictureChanged(): void { for (const s of Object.values(this.surfaces)) s.thumbLevel = this.pictureLevel; }
  /** The page at the picture level, in that level's pixels. */
  private get pictureRect(): Rect {
    const k = 2 ** this.pictureLevel, p = this.page;
    const x = Math.floor(p.x / k), y = Math.floor(p.y / k);
    return { x, y, w: Math.ceil((p.x + p.w) / k) - x, h: Math.ceil((p.y + p.h) / k) - y };
  }

  /** The Drawing layer alone, on paper, as a PNG. */
  drawingPng(): Promise<string> { return pngDataUrl(this.surfaces.drawing.read(this.pictureRect, this.pictureLevel)); }

  /** The notes (strokes and text) over the drawing at 35%, as a PNG: what the judges and the builder look at. */
  markupPng(): string {
    const r = this.pictureRect, level = this.pictureLevel, k = 2 ** level;
    const layer = (s: Surface) => {
      const px = s.read(r, level), c = document.createElement("canvas");
      c.width = r.w; c.height = r.h;
      c.getContext("2d")!.putImageData(new ImageData(px.data, r.w, r.h), 0, 0);
      return c;
    };
    const c = document.createElement("canvas");
    c.width = r.w; c.height = r.h;
    const g = c.getContext("2d")!;
    g.fillStyle = PAPER; g.fillRect(0, 0, r.w, r.h);
    g.globalAlpha = 0.35; g.drawImage(layer(this.surfaces.drawing), 0, 0); g.globalAlpha = 1;
    g.drawImage(layer(this.surfaces.markup), 0, 0);
    g.scale(1 / k, 1 / k);
    g.translate(-r.x * k, -r.y * k);
    this.drawTexts(g);
    return c.toDataURL("image/png");
  }

  strokes(): MapStrokes {
    this.finish();
    return this.finishedStrokes();
  }

  /** As `strokes`, leaving a stroke still being drawn alone. */
  finishedStrokes(): MapStrokes {
    // from the page's corner
    const { x, y, w, h } = this.page, r = (v: number) => Math.round(v * 10) / 10;
    const shift = (m: StrokesMark): StrokesMark =>
      m.kind === "pen" || m.kind === "eraser" ? { ...m, points: m.points.map((v, i) => r(v - (i % 2 ? y : x))) }
      : m.kind === "fill" ? { ...m, x: m.x - x, y: m.y - y } : m;
    return {
      version: MAP_STROKES_VERSION, size: [w, h],
      layers: { drawing: this.surfaces.drawing.ops.map((o) => shift(o.mark)), markup: this.surfaces.markup.ops.map((o) => shift(o.mark)) },
      texts: this.texts.map((t) => ({ ...t, x: t.x - x, y: t.y - y })),
    };
  }
}

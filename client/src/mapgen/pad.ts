import { onPointer, type PointerStroke } from "../input/pointer";
import { PAPER } from "../render/paper";
import { FONT } from "../screens/ui";
import { fillPixels } from "../screens/fill";
import type { StrokesMark } from "../../../shared/strokes";
import { MAP_PAD, MAP_PAD_MAX, MAP_STROKES_VERSION, type MapStrokes, type MapText } from "../../../shared/map-strokes";

/**
 * The map pad: a page (1600x1000 to start) with two layers. Drawing is the map's art; Markup is the maker's notes to
 * whoever builds it (strokes and text), drawn over a faded drawing. Every point is kept in surface pixels; zoom only
 * changes the view, and scrolling past an edge grows the page that way (and the other way too, to keep its shape). Surface coordinates never move as it grows
 * (the page's corner can go negative); strokes() hands them out from the page's corner. Each layer is a canvas repainted from its marks, so undo is a replay. Not the character pad
 * (screens/pad.ts), which is square and kept exactly as it is.
 */
export const MAP_SIZES = [2, 4, 7, 11, 16, 22, 30, 40, 55, 75] as const;
export const TEXT_SIZES = [18, 22, 26, 30, 36, 44, 52, 62, 74, 90] as const;
export type Layer = "drawing" | "markup";
export type MapTool = "pen" | "eraser" | "fill" | "text" | "hand" | "pick";
const { w: W, h: H } = MAP_PAD;
const ZOOM_MAX = 8;
/** The page grows in steps of this many surface pixels. */
const GROW = 100;

/** The page: where its corner is in surface pixels, and its size. */
interface Page { x: number; y: number; w: number; h: number }
/** A view's own canvas, which is in surface pixels already: for the stroke being drawn. */
const AS_IS: Page = { x: 0, y: 0, w: 0, h: 0 };

type Entry = { kind: "mark"; mark: StrokesMark } | { kind: "text"; before: MapText | null; after: MapText | null; at: number };

function surface(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true });
  if (!g) throw new Error("the map pad needs Canvas 2D");
  return [c, g];
}

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

/**
 * The page each fill was made on. A fill spreads to the page's edge, so replayed on a page that has grown since it
 * would run around line ends that used to stop at that edge; it stays inside the page it was made on.
 */
const fillPage = new WeakMap<StrokesMark, Page>();

/** Paints one mark onto a layer's canvas (which holds `page`) the way it was drawn. */
function paint(g: CanvasRenderingContext2D, m: StrokesMark, layer: Layer, page: Page): void {
  if (m.kind === "clear") {
    if (layer === "drawing") { g.fillStyle = PAPER; g.fillRect(0, 0, page.w, page.h); } else g.clearRect(0, 0, page.w, page.h);
    return;
  }
  if (m.kind === "fill") {
    const made = fillPage.get(m) ?? page;
    const x0 = Math.max(made.x, page.x), y0 = Math.max(made.y, page.y);
    const x1 = Math.min(made.x + made.w, page.x + page.w), y1 = Math.min(made.y + made.h, page.y + page.h);
    if (x1 > x0 && y1 > y0) flood(g, m.x - x0, m.y - y0, m.color, { x: x0 - page.x, y: y0 - page.y, w: x1 - x0, h: y1 - y0 });
    return;
  }
  if (m.kind !== "pen" && m.kind !== "eraser") return;
  g.save();
  g.translate(-page.x, -page.y);
  if (m.kind === "eraser") {
    if (layer === "drawing") g.strokeStyle = g.fillStyle = PAPER;
    else { g.globalCompositeOperation = "destination-out"; g.strokeStyle = g.fillStyle = "#000"; }
  } else g.strokeStyle = g.fillStyle = m.color;
  g.lineWidth = m.width; g.lineCap = "round"; g.lineJoin = "round";
  const p = m.points;
  if (p.length === 2) { g.beginPath(); g.arc(p[0], p[1], m.width / 2, 0, Math.PI * 2); g.fill(); }
  else {
    g.beginPath(); g.moveTo(p[0], p[1]);
    for (let i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]);
    g.stroke();
  }
  g.restore();
}

/**
 * Fills the region around (x, y) the way the character pad does (screens/fill.ts), so a line's soft edge is recolored
 * instead of left as a pale seam; it may run off the page. The notes layer is read as if on paper, and what's filled
 * is opaque.
 */
function flood(g: CanvasRenderingContext2D, x: number, y: number, color: string, area: Page): void {
  const { w, h } = area;
  if (x < 0 || y < 0 || x >= w || y >= h) return;
  const img = g.getImageData(area.x, area.y, w, h), d = img.data;
  const flat = new Uint8ClampedArray(d.length), [pr, pg, pb] = rgb(PAPER);
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3] / 255;
    flat[i] = d[i] * a + pr * (1 - a); flat[i + 1] = d[i + 1] * a + pg * (1 - a); flat[i + 2] = d[i + 2] * a + pb * (1 - a); flat[i + 3] = 255;
  }
  const px = fillPixels(flat, w, h, x, y, rgb(color), true);
  if (!px) return;
  for (let j = 0; j < px.h; j++) {
    for (let i = 0; i < px.w; i++) {
      const o = (j * px.w + i) * 4;
      if (!px.data[o + 3]) continue;
      const k = ((px.y + j) * w + px.x + i) * 4;
      d[k] = px.data[o]; d[k + 1] = px.data[o + 1]; d[k + 2] = px.data[o + 2]; d[k + 3] = 255;
    }
  }
  g.putImageData(img, area.x, area.y);
}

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
  /** Called with the color under a press while the tool is "pick" (ADVANCED's eyedropper). */
  onPick: ((r: number, g: number, b: number) => void) | null = null;

  readonly texts: MapText[] = [];
  private marks: Record<Layer, StrokesMark[]> = { drawing: [], markup: [] };
  private done: Record<Layer, Entry[]> = { drawing: [], markup: [] };
  private undone: Record<Layer, Entry[]> = { drawing: [], markup: [] };
  private canvas: Record<Layer, [HTMLCanvasElement, CanvasRenderingContext2D]>;
  private current: { id: number; mark: Extract<StrokesMark, { kind: "pen" | "eraser" }> } | null = null;
  /** Fingers down for a pinch: id -> last point. */
  private touches = new Map<number, { x: number; y: number }>();
  private pinch: { d: number; mx: number; my: number } | null = null;
  private pan: { id: number; x: number; y: number } | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(public rect: { x: number; y: number; w: number; h: number }) {
    this.canvas = { drawing: surface(W, H), markup: surface(W, H) };
    this.repaint("drawing");
  }

  /** The page becomes `next`: both layers are made again at its size, keeping what was painted where it was. */
  private resize(next: Page): void {
    const before = this.page, old = this.canvas;
    this.page = next;
    this.canvas = { drawing: surface(next.w, next.h), markup: surface(next.w, next.h) };
    const g = this.canvas.drawing[1];
    g.fillStyle = PAPER; g.fillRect(0, 0, next.w, next.h);
    for (const layer of ["drawing", "markup"] as const) this.canvas[layer][1].drawImage(old[layer][0], before.x - next.x, before.y - next.y);
    this.revision++;
  }

  /** Starts from a map's strokes (a copy to edit): both layers and the notes' text, nothing to undo yet. */
  load(s: MapStrokes): void {
    this.marks = { drawing: [...s.layers.drawing], markup: [...s.layers.markup] };
    this.texts.splice(0, this.texts.length, ...s.texts.map((t) => ({ ...t })));
    this.done = { drawing: [], markup: [] };
    this.undone = { drawing: [], markup: [] };
    const page = { x: 0, y: 0, w: s.size[0], h: s.size[1] };
    for (const m of [...this.marks.drawing, ...this.marks.markup]) if (m.kind === "fill") fillPage.set(m, page);
    this.page = page;
    this.canvas = { drawing: surface(page.w, page.h), markup: surface(page.w, page.h) };
    this.repaint("drawing");
    this.repaint("markup");
    this.revision++;
    this.fit();
  }

  attach(): void { if (!this.unsubscribe) this.unsubscribe = onPointer((s) => this.pointer(s)); }
  detach(): void { this.unsubscribe?.(); this.unsubscribe = null; this.finish(); }

  get blank(): boolean { return !this.marks.drawing.some((m) => m.kind === "pen" || m.kind === "fill"); }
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
    if (x !== this.page.x || y !== this.page.y || w !== this.page.w || h !== this.page.h) this.resize({ x, y, w, h });
    this.keepInView();
  }

  undo(): void {
    const e = this.done[this.layer].pop();
    if (!e || this.locked) return;
    this.undone[this.layer].push(e);
    if (e.kind === "mark") { this.marks[this.layer].pop(); this.repaint(this.layer); }
    else this.swapText(e.at, e.after, e.before);
    this.revision++;
  }
  redo(): void {
    const e = this.undone[this.layer].pop();
    if (!e || this.locked) return;
    this.done[this.layer].push(e);
    if (e.kind === "mark") { this.marks[this.layer].push(e.mark); paint(this.canvas[this.layer][1], e.mark, this.layer, this.page); }
    else this.swapText(e.at, e.before, e.after);
    this.revision++;
  }
  clearLayer(): void { this.add({ kind: "clear" }); }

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
    const g = this.canvas.markup[1];
    for (let i = this.texts.length - 1; i >= 0; i--) {
      const t = this.texts[i];
      g.font = `700 ${t.size}px ${FONT}`;
      const w = g.measureText(t.text).width;
      if (px >= t.x - 8 && px <= t.x + w + 8 && py >= t.y - t.size && py <= t.y + t.size * 0.3) return i;
    }
    return null;
  }

  private push(layer: Layer, e: Entry): void {
    this.done[layer].push(e);
    this.undone[layer].length = 0;
    this.revision++;
  }
  private add(mark: StrokesMark): void {
    this.marks[this.layer].push(mark);
    paint(this.canvas[this.layer][1], mark, this.layer, this.page);
    this.push(this.layer, { kind: "mark", mark });
  }
  private repaint(layer: Layer): void {
    const g = this.canvas[layer][1];
    const p = this.page;
    if (layer === "drawing") { g.fillStyle = PAPER; g.fillRect(0, 0, p.w, p.h); } else g.clearRect(0, 0, p.w, p.h);
    for (const m of this.marks[layer]) paint(g, m, layer, p);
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
        const mark: StrokesMark = { kind: "fill", x: ix, y: iy, color: this.layer === "markup" ? this.noteColor : this.color };
        fillPage.set(mark, { ...pg });
        this.add(mark);
        return;
      }
      if (this.tool === "pick") {
        // the color as it shows: the notes' ink where there is some, the drawing under it otherwise
        const note = this.canvas.markup[1].getImageData(ix - pg.x, iy - pg.y, 1, 1).data;
        const [r, g, b] = note[3] > 128 ? note : this.canvas.drawing[1].getImageData(ix - pg.x, iy - pg.y, 1, 1).data;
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
    this.add(m);
  }

  draw(ctx: CanvasRenderingContext2D): void {
    const { x, y, w, h } = this.rect;
    ctx.save();
    ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    ctx.fillStyle = "#d9d3c4"; ctx.fillRect(x, y, w, h);
    const o = this.toView(0, 0), s = this.scale;
    ctx.translate(o.x, o.y); ctx.scale(s, s);
    // the layer being worked on is the one at full strength
    ctx.globalAlpha = this.layer === "markup" ? 0.45 : 1;
    ctx.drawImage(this.canvas.drawing[0], this.page.x, this.page.y);
    ctx.globalAlpha = this.layer === "markup" ? 1 : 0.55;
    ctx.drawImage(this.canvas.markup[0], this.page.x, this.page.y);
    this.drawTexts(ctx);
    ctx.globalAlpha = 1;
    if (this.current) {
      const m = this.current.mark;
      if (m.kind === "eraser") paint(ctx, { ...m, kind: "pen", color: this.layer === "drawing" ? PAPER : "#ffffff" }, this.layer, AS_IS);
      else paint(ctx, m, this.layer, AS_IS);
    }
    ctx.restore();
  }

  private drawTexts(ctx: CanvasRenderingContext2D): void {
    ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    for (const t of this.texts) { ctx.fillStyle = t.color; ctx.font = `700 ${t.size}px ${FONT}`; ctx.fillText(t.text, t.x, t.y); }
  }

  /** The Drawing layer alone, on paper, as a PNG. */
  drawingPng(): string { return this.canvas.drawing[0].toDataURL("image/png"); }

  /** The notes (strokes and text) over the drawing at 35%, as a PNG: what the judges and the builder look at. */
  markupPng(): string {
    const p = this.page, [c, g] = surface(p.w, p.h);
    g.fillStyle = PAPER; g.fillRect(0, 0, p.w, p.h);
    g.globalAlpha = 0.35; g.drawImage(this.canvas.drawing[0], 0, 0); g.globalAlpha = 1;
    g.drawImage(this.canvas.markup[0], 0, 0);
    g.translate(-p.x, -p.y);
    this.drawTexts(g);
    return c.toDataURL("image/png");
  }

  strokes(): MapStrokes {
    this.finish();
    // from the page's corner
    const { x, y, w, h } = this.page, r = (v: number) => Math.round(v * 10) / 10;
    const shift = (m: StrokesMark): StrokesMark =>
      m.kind === "pen" || m.kind === "eraser" ? { ...m, points: m.points.map((v, i) => r(v - (i % 2 ? y : x))) }
      : m.kind === "fill" ? { ...m, x: m.x - x, y: m.y - y } : m;
    return {
      version: MAP_STROKES_VERSION, size: [w, h],
      layers: { drawing: this.marks.drawing.map(shift), markup: this.marks.markup.map(shift) },
      texts: this.texts.map((t) => ({ ...t, x: t.x - x, y: t.y - y })),
    };
  }
}

import { canvasEpoch } from "../render/canvasloss";
import type { StrokesMark } from "../../../shared/strokes";
import type { Pixels } from "../screens/png";
import { flood, type Cell, type FillResult } from "./flood";
import { pathOf, pathTouches, rasterTile, type Path } from "./stroke";
import { T, TT, blendPx, hexRgba, intersect, keyOf, pack, tilesIn, unpack, type Rect, type Rgba } from "./tile";

type LineMark = Extract<StrokesMark, { kind: "pen" | "eraser" }>;
type FillMark = Extract<StrokesMark, { kind: "fill" }>;
type PictureMark = Extract<StrokesMark, { kind: "picture" }>;

/** A mark made ready to paint, with what it paints kept (a fill's pixels, a line's path) so painting it again is exact and cheap. */
export type Op =
  | { kind: "line"; mark: LineMark; path: Path; color: Rgba; tiles: number[] }
  | { kind: "fill"; mark: FillMark; results: Map<number, FillResult>; tiles: number[] }
  | { kind: "picture"; mark: PictureMark; image: Pixels; tiles: number[] }
  | { kind: "clear"; mark: { kind: "clear" }; tiles: [] };

interface Tile {
  key: number; tx: number; ty: number;
  /** RGBA bytes, or null when the tile is `solid` throughout. */
  data: Uint8ClampedArray | null;
  /**
   * A checkpoint: the pixels as they were after the first `snapAt` of `ops`, squeezed into runs ([count, RGBA word]
   * pairs; drawings are mostly flat colour). Rebuilding starts from it rather than from blank paper.
   */
  snap: Uint32Array | null;
  snapAt: number;
  solid: number;
  /** False when what's held is out of date (undone under it, or dropped for memory): rebuilt from `ops` before use. */
  valid: boolean;
  /** The marks that paint on it, in order (level 0 only). */
  ops: number[];
  version: number;
  used: number;
  /** The tile at `thumbLevel`, kept through eviction so a picture of the page needn't rebuild it; null when out of date. */
  thumb: Uint8ClampedArray | null;
}

interface Shown { c: HTMLCanvasElement; g: CanvasRenderingContext2D; version: number; used: number }

/** Levels above 0 each halve the one below: zoomed out, a screen's worth of tiles stays a screen's worth. */
const LEVELS = 9;
/** Canvases kept for tiles on screen, per surface. */
const SHOWN_MAX = 320;
const BYTES = TT * 4;

let versions = 0;
const buffers: Uint8ClampedArray[] = [];
const spareCanvases: Shown[] = [];

/**
 * A drawing's pixels, kept in plain bytes rather than read back from a canvas (what's shown, what a fill floods and
 * what gets sent are the same bytes in every browser), as tiles made only where something was painted. Every mark is
 * kept: undoing one marks the tiles it painted out of date, and they are rebuilt from their marks when next needed,
 * so undo costs nothing up front however big the page or long the history. Tiles not on screen are dropped past a
 * memory budget and rebuilt the same way.
 */
export class Surface {
  readonly ops: Op[] = [];
  /** Goes up whenever a pixel may have changed. */
  revision = 0;
  private thumbAt = 0;
  /** Tiles whose thumbnail is out of date: brought up to date in frames' spare time. */
  private unsettled = new Set<Tile>();
  private clears: number[] = [];
  private levels: Map<number, Tile>[] = Array.from({ length: LEVELS }, () => new Map());
  private extent = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  private bytes = 0;
  private packedBytes = 0;
  /** Goes up every frame and every mark: a tile last used before now may be dropped. */
  private frame = 0;
  private shown = new Map<number, Shown>();
  private epoch = canvasEpoch();
  private readonly basePacked: number;
  private readonly baseCss: string;

  /**
   * `base`: the colour of untouched pixels (paper, or clear for a layer over one); an eraser paints it. `paper`: what
   * a fill sees under see-through pixels. `clip`: pixels outside it are never painted.
   */
  constructor(readonly base: Rgba, readonly paper: Rgba, readonly clip: Rect | null = null, private budget = 256 * 2 ** 20) {
    this.basePacked = pack(...base);
    this.baseCss = css(base);
  }

  /** The level pictures of the page are read at (see `read`): each tile keeps a thumbnail at it. */
  get thumbLevel(): number { return this.thumbAt; }
  set thumbLevel(level: number) {
    if (level === this.thumbAt) return;
    this.thumbAt = level;
    for (const t of this.levels[0].values()) this.stale(t);
  }

  get dataBytes(): number { return this.bytes; }
  get checkpointBytes(): number { return this.packedBytes; }

  line(mark: LineMark): Op | null {
    const path = pathOf(mark.points, mark.width);
    const area = this.clip ? intersect(path.box, this.clip) : path.box;
    const tiles: number[] = [];
    for (const [tx, ty] of tilesIn(area)) {
      const r = intersect({ x: tx * T, y: ty * T, w: T, h: T }, area);
      if (pathTouches(path, r)) tiles.push(keyOf(tx, ty));
    }
    return tiles.length ? { kind: "line", mark, path, color: mark.kind === "eraser" ? this.base : hexRgba(mark.color), tiles } : null;
  }

  /**
   * A fill tapped just now, at the mark's seed within `bounds` (and the clip): "leaks" if its region reaches the
   * bounds' edge (it would flood the background or the whole page), null if it would do nothing.
   */
  tapFill(mark: FillMark, bounds: Rect): Op | "leaks" | null { return this.flood(mark, bounds, false); }

  /**
   * A kept fill put back (undo history, a draft, a copied map): it floods what it flooded when tapped, edge or not.
   * Maps from before taps were refused at the edge hold fills that run off the page. Null if it would do nothing.
   */
  fill(mark: FillMark, bounds: Rect): Op | null {
    const op = this.flood(mark, bounds, true);
    if (op === "leaks") throw new Error("a fill to the edge leaked");
    return op;
  }

  private flood(mark: FillMark, bounds: Rect, toEdge: boolean): Op | "leaks" | null {
    this.frame++;
    const b = this.clip ? intersect(bounds, this.clip) : bounds;
    // each tile asked for is the newest, so the budget may take back the ones before it (the fill doesn't keep them)
    const cell = (tx: number, ty: number) => { this.frame++; return this.cell(tx, ty); };
    const results = flood(cell, mark.x, mark.y, hexRgba(mark.color), b, toEdge, this.paper, this.base[3] === 255);
    return results && results !== "leaks" ? { kind: "fill", mark, results, tiles: [...results.keys()] } : results;
  }

  /** A picture over the surface from (0, 0), blended by its alpha. */
  picture(mark: PictureMark, image: Pixels): Op {
    const area = intersect({ x: 0, y: 0, w: image.w, h: image.h }, this.clip ?? { x: 0, y: 0, w: image.w, h: image.h });
    return { kind: "picture", mark, image, tiles: [...tilesIn(area)].map(([tx, ty]) => keyOf(tx, ty)) };
  }

  clear(): Op { return { kind: "clear", mark: { kind: "clear" }, tiles: [] }; }

  /**
   * Puts `op` on top of everything (a new mark, or a redo of the last one undone). Unless `paint`, its tiles are only
   * marked out of date, as an undo does (loading a whole drawing paints each tile once, when it's looked at or settled).
   */
  push(op: Op, paint = true): void {
    this.frame++;
    const idx = this.ops.length;
    this.ops.push(op);
    this.revision++;
    if (op.kind === "clear") {
      this.clears.push(idx);
      for (const t of this.levels[0].values()) { this.setSolid(t, this.basePacked); this.dropSnap(t); t.thumb = null; t.valid = true; t.version = ++versions; }
      this.dropMips();
      return;
    }
    for (const key of op.tiles) {
      const t = this.tile(key);
      t.ops.push(idx);
      this.stale(t);
      if (t.valid && paint) { this.apply(t, op); t.version = ++versions; }
      else t.valid = false;
      this.changed(t);
    }
  }

  /** Takes the top mark off. Its tiles are only marked out of date: nothing is repainted until it's looked at. */
  pop(): Op | undefined {
    const op = this.ops.pop();
    if (!op) return undefined;
    const idx = this.ops.length;
    this.revision++;
    if (op.kind === "clear") {
      this.clears.pop();
      for (const t of this.levels[0].values()) { this.dropSnap(t); this.stale(t); t.valid = false; t.version = ++versions; }
      this.dropMips();
      return op;
    }
    for (const key of op.tiles) {
      const t = this.levels[0].get(key)!;
      if (t.ops.pop() !== idx) throw new Error(`surface: tile ${key} lost track of mark ${idx}`);
      if (t.snapAt > t.ops.length) this.dropSnap(t);
      this.stale(t);
      t.valid = false;
      this.changed(t);
    }
    return op;
  }

  /** The pixel at (x, y): RGBA. */
  pixel(x: number, y: number): [number, number, number, number] {
    const tx = Math.floor(x / T), ty = Math.floor(y / T), c = this.cell(tx, ty);
    if (!c.data) return unpack(c.solid);
    const k = ((y - ty * T) * T + (x - tx * T)) * 4;
    return [c.data[k], c.data[k + 1], c.data[k + 2], c.data[k + 3]];
  }

  /**
   * The pixels of `r`, at level `level`: each pixel the average of a 2^level square of surface pixels (r is in those).
   * Above level 0 it's read from each tile's thumbnail, so tiles evicted since their last change aren't rebuilt.
   */
  read(r: Rect, level = 0): Pixels {
    const out = new Uint8ClampedArray(r.w * r.h * 4), words = new Uint32Array(out.buffer), S = T >> level;
    words.fill(nativeWord(this.basePacked));
    const k = 2 ** level, under = { x: r.x * k, y: r.y * k, w: r.w * k, h: r.h * k };
    for (const [tx, ty] of tilesIn(under)) {
      const t = this.levels[0].get(keyOf(tx, ty));
      if (!t) continue;
      // each tile read is the newest, so the budget may take back the ones before it
      this.frame++;
      const px = this.small(t, level);
      const o = intersect(r, { x: tx * S, y: ty * S, w: S, h: S });
      for (let y = o.y; y < o.y + o.h; y++) {
        const to = (y - r.y) * r.w + (o.x - r.x);
        if (typeof px === "number") words.fill(px, to, to + o.w);
        else { const from = ((y - ty * S) * S + (o.x - tx * S)) * 4; out.set(px.subarray(from, from + o.w * 4), to * 4); }
      }
    }
    return { w: r.w, h: r.h, data: out };
  }

  private stale(t: Tile): void {
    t.thumb = null;
    if (this.thumbAt) this.unsettled.add(t);
  }

  /** Brings thumbnails up to date until the deadline. */
  private settle(deadline: number): void {
    for (const t of this.unsettled) {
      if (performance.now() > deadline) return;
      this.unsettled.delete(t);
      if (t.thumb || (t.valid && !t.data)) continue;
      this.frame++;
      this.small(t, this.thumbAt);
    }
  }

  /** A level-0 tile at `level`: its pixels, or the word of its one colour. */
  private small(t: Tile, level: number): Uint8ClampedArray | number {
    if (!t.valid && !(level === this.thumbAt && t.thumb)) this.rebuild(t);
    t.used = this.frame;
    if (t.valid && !t.data) return nativeWord(t.solid);
    if (level === 0) return t.data!;
    if (level !== this.thumbAt) return shrinkTile(t.data!, level);
    return (t.thumb ??= shrinkTile(t.data!, level));
  }

  /**
   * Draws the surface onto ctx, whose transform maps surface pixels to the screen (scaled and moved, not turned):
   * the tiles of `area` that `view` shows, at the level that suits the scale. Tiles out of date are rebuilt for up to
   * `budgetMs`; past that they show as they were and catch up on later frames.
   */
  draw(ctx: CanvasRenderingContext2D, view: Rect, area: Rect, budgetMs = 8): void {
    if (this.epoch !== canvasEpoch()) { this.shown.clear(); this.epoch = canvasEpoch(); }
    this.frame++;
    const m = ctx.getTransform(), deadline = performance.now() + budgetMs;
    const level = Math.max(0, Math.min(LEVELS - 1, Math.floor(Math.log2(1 / m.a))));
    const size = T * 2 ** level, vis = intersect(view, area);
    if (vis.w <= 0 || vis.h <= 0) return;
    ctx.save();
    ctx.beginPath(); ctx.rect(area.x, area.y, area.w, area.h); ctx.clip();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const tx1 = Math.floor((vis.x + vis.w - 1) / size), ty1 = Math.floor((vis.y + vis.h - 1) / size);
    for (let ty = Math.floor(vis.y / size); ty <= ty1; ty++) {
      const y0 = Math.round(m.d * ty * size + m.f), y1 = Math.round(m.d * (ty + 1) * size + m.f);
      for (let tx = Math.floor(vis.x / size); tx <= tx1; tx++) {
        const x0 = Math.round(m.a * tx * size + m.e), x1 = Math.round(m.a * (tx + 1) * size + m.e);
        const t = this.at(level, tx, ty, deadline), id = level * 2 ** 32 + keyOf(tx, ty);
        if (!t || !t.valid) {
          const s = this.shown.get(id);
          if (s) { s.used = this.frame; ctx.drawImage(s.c, x0, y0, x1 - x0, y1 - y0); }
          continue;
        }
        if (!t.data) {
          if (t.solid % 256 === 0) continue;
          ctx.fillStyle = t.solid === this.basePacked ? this.baseCss : css(unpack(t.solid));
          ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
          continue;
        }
        let s = this.shown.get(id);
        if (!s) {
          s = spareCanvases.pop() ?? newShown();
          s.version = -1;
          this.shown.set(id, s);
        }
        if (s.version !== t.version) { s.g.putImageData(new ImageData(t.data as Uint8ClampedArray<ArrayBuffer>, T, T), 0, 0); s.version = t.version; }
        s.used = this.frame;
        ctx.drawImage(s.c, x0, y0, x1 - x0, y1 - y0);
      }
    }
    ctx.restore();
    this.settle(deadline);
    this.trim();
  }

  /** Frees everything held for showing (the pad is going away). */
  release(): void {
    for (const s of this.shown.values()) if (spareCanvases.length < 64) spareCanvases.push(s);
    this.shown.clear();
  }

  private cell(tx: number, ty: number): Cell {
    const t = this.levels[0].get(keyOf(tx, ty));
    if (!t) return { data: null, solid: this.basePacked };
    if (!t.valid) this.rebuild(t);
    t.used = this.frame;
    return t;
  }

  /** The tile at a level, brought up to date unless the deadline has passed (then as it is, or null if there's none). */
  private at(level: number, tx: number, ty: number, deadline: number): Tile | null {
    const key = keyOf(tx, ty), t = this.levels[level].get(key);
    if (t?.valid) { t.used = this.frame; return t; }
    if (level === 0) {
      if (!t) return this.empty(tx, ty);
      if (performance.now() > deadline) return t;
      this.rebuild(t);
      t.used = this.frame;
      return t;
    }
    const span = 2 ** level, e = this.extent;
    if (tx * span > e.x1 || (tx + 1) * span <= e.x0 || ty * span > e.y1 || (ty + 1) * span <= e.y0) return this.empty(tx, ty);
    // made from the four below it, each brought up to date in turn: past the deadline it stops, keeping what's done
    const kids: Tile[] = [];
    for (let i = 0; i < 4; i++) {
      const k = this.at(level - 1, tx * 2 + (i & 1), ty * 2 + (i >> 1), deadline);
      if (!k?.valid) return t ?? null;
      kids.push(k);
    }
    return this.shrink(level, tx, ty, kids);
  }

  private empty(tx: number, ty: number): Tile {
    return { key: keyOf(tx, ty), tx, ty, data: null, snap: null, snapAt: 0, solid: this.basePacked, valid: true, ops: [], version: 0, used: 0, thumb: null };
  }

  /** A tile above level 0 made from the four below it, each pixel the average of the four it covers. */
  private shrink(level: number, tx: number, ty: number, kids: Tile[]): Tile {
    const key = keyOf(tx, ty);
    let t = this.levels[level].get(key);
    if (!t) { t = { key, tx, ty, data: null, snap: null, snapAt: 0, solid: this.basePacked, valid: true, ops: [], version: 0, used: 0, thumb: null }; this.levels[level].set(key, t); }
    t.valid = true; t.version = ++versions; t.used = this.frame;
    if (kids.every((k) => !k.data && k.solid === kids[0].solid)) { this.setSolid(t, kids[0].solid); return t; }
    const d = this.materialize(t), words = new Uint32Array(d.buffer, d.byteOffset, TT), H = T / 2;
    kids.forEach((k, i) => {
      const qx = (i & 1) * H, qy = (i >> 1) * H;
      if (k.data) { halve(k.data, d, qx, qy); return; }
      const word = nativeWord(k.solid);
      for (let y = qy; y < qy + H; y++) words.fill(word, y * T + qx, y * T + qx + H);
    });
    return t;
  }

  private tile(key: number): Tile {
    let t = this.levels[0].get(key);
    if (t) return t;
    const tx = Math.floor(key / 0x10000) - 0x8000, ty = (key % 0x10000) - 0x8000;
    t = { key, tx, ty, data: null, snap: null, snapAt: 0, solid: this.basePacked, valid: true, ops: [], version: ++versions, used: this.frame, thumb: null };
    this.levels[0].set(key, t);
    const e = this.extent;
    e.x0 = Math.min(e.x0, tx); e.y0 = Math.min(e.y0, ty); e.x1 = Math.max(e.x1, tx); e.y1 = Math.max(e.y1, ty);
    return t;
  }

  /** Brings a tile up to date: from its checkpoint, or blank since the last clear, painting the marks since. */
  private rebuild(t: Tile): void {
    t.used = this.frame;
    let i: number;
    if (t.snap) {
      const p = t.snap, d = t.data ?? this.take(t), w = new Uint32Array(d.buffer, d.byteOffset, TT);
      for (let k = 0, at = 0; k < p.length; k += 2) { w.fill(p[k + 1], at, at + p[k]); at += p[k]; }
      i = t.snapAt;
      this.overBudget();
    } else {
      const last = this.clears.length ? this.clears[this.clears.length - 1] : -1;
      i = t.ops.length;
      while (i > 0 && t.ops[i - 1] > last) i--;
      this.setSolid(t, this.basePacked);
    }
    for (; i < t.ops.length; i++) this.apply(t, this.ops[t.ops[i]]);
    t.valid = true;
    t.version = ++versions;
  }

  private apply(t: Tile, op: Op): void {
    if (op.kind === "line") {
      const d = this.materialize(t), c = op.color;
      rasterTile(op.path, t.tx * T, t.ty * T, this.clip, (k, cov) => blendPx(d, k * 4, c, cov));
    } else if (op.kind === "fill") {
      const r = op.results.get(t.key)!;
      if (typeof r === "number") { this.setSolid(t, r); return; }
      const d = this.materialize(t);
      for (let j = 0; j < r.length; j += 3) {
        const c = unpack(r[j + 2]);
        for (let k = r[j] * 4, end = (r[j] + r[j + 1]) * 4; k < end; k += 4) { d[k] = c[0]; d[k + 1] = c[1]; d[k + 2] = c[2]; d[k + 3] = c[3]; }
      }
    } else if (op.kind === "picture") {
      const d = this.materialize(t), img = op.image, ox = t.tx * T, oy = t.ty * T;
      const o = intersect({ x: ox, y: oy, w: T, h: T }, intersect({ x: 0, y: 0, w: img.w, h: img.h }, this.clip ?? { x: 0, y: 0, w: img.w, h: img.h }));
      const c: [number, number, number, number] = [0, 0, 0, 255];
      for (let y = o.y; y < o.y + o.h; y++) for (let x = o.x; x < o.x + o.w; x++) {
        const s = (y * img.w + x) * 4, a = img.data[s + 3];
        if (!a) continue;
        c[0] = img.data[s]; c[1] = img.data[s + 1]; c[2] = img.data[s + 2];
        blendPx(d, ((y - oy) * T + (x - ox)) * 4, c, a / 255);
      }
    }
  }

  /** A level-0 tile changed: the levels above it are out of date. */
  private changed(t: Tile): void {
    for (let level = 1; level < LEVELS; level++) {
      const span = 2 ** level, m = this.levels[level].get(keyOf(Math.floor(t.tx / span), Math.floor(t.ty / span)));
      if (!m) continue;
      // above an out-of-date tile everything is already out of date
      if (!m.valid) break;
      m.valid = false;
    }
  }

  private take(t: Tile): Uint8ClampedArray {
    const d = buffers.pop() ?? new Uint8ClampedArray(BYTES);
    t.data = d;
    this.bytes += BYTES;
    return d;
  }

  private materialize(t: Tile): Uint8ClampedArray {
    // in use now, so the budget can't take it back
    t.used = this.frame;
    if (t.data) return t.data;
    const d = this.take(t), c = unpack(t.solid);
    if (c[0] === c[1] && c[1] === c[2] && c[2] === c[3]) d.fill(c[0]);
    else { d.set(c, 0); for (let n = 4; n < BYTES; n *= 2) d.copyWithin(n, 0, Math.min(n, BYTES - n)); }
    this.overBudget();
    return d;
  }

  /** A fill or a rebuild may hold this frame's tiles, so only older ones go, and their bytes aren't handed out again. */
  private overBudget(): void { if (this.bytes > this.budget) this.trim(false); }

  /** The tile becomes one colour throughout; what it held is let go (a checkpoint too: this is a clear or a fill's). */
  private setSolid(t: Tile, color: number): void {
    if (t.data) { if (buffers.length < 64) buffers.push(t.data); t.data = null; this.bytes -= BYTES; }
    t.solid = color;
  }

  private dropSnap(t: Tile): void {
    if (!t.snap) return;
    this.packedBytes -= t.snap.byteLength;
    t.snap = null; t.snapAt = 0;
  }

  private dropMips(): void {
    for (let level = 1; level < LEVELS; level++) {
      for (const t of this.levels[level].values()) this.setSolid(t, t.solid);
      this.levels[level].clear();
    }
  }

  /**
   * Past the budget, the tiles least recently used give up their bytes: a level-0 tile keeps a checkpoint of them and
   * is rebuilt from it when next needed; a tile above level 0 is dropped. Past twice the budget in checkpoints, the
   * oldest go (those tiles rebuild from blank). Past SHOWN_MAX, the canvases showing tiles go too.
   */
  private trim(recycle = true): void {
    if (this.bytes > this.budget) {
      const held: [Tile, number][] = [];
      this.levels.forEach((tiles, level) => { for (const t of tiles.values()) if (t.data && t.used < this.frame) held.push([t, level]); });
      held.sort((a, b) => a[0].used - b[0].used);
      for (const [t, level] of held) {
        if (this.bytes <= this.budget * 0.75) break;
        const d = t.data!;
        if (level === 0 && t.valid && this.thumbAt && !t.thumb) t.thumb = shrinkTile(d, this.thumbAt);
        if (level === 0 && t.valid && !(t.snap && t.snapAt === t.ops.length)) {
          const snap = runsOf(d);
          if (snap) { this.dropSnap(t); t.snap = snap; t.snapAt = t.ops.length; this.packedBytes += snap.byteLength; }
        }
        t.data = null; this.bytes -= BYTES;
        if (recycle && buffers.length < 64) buffers.push(d);
        if (level === 0) t.valid = false; else this.levels[level].delete(t.key);
      }
    }
    if (this.packedBytes > this.budget * 2) {
      const cold = [...this.levels[0].values()].filter((t) => t.snap).sort((a, b) => a.used - b.used);
      for (const t of cold) {
        if (this.packedBytes <= this.budget * 1.5) break;
        this.dropSnap(t);
      }
    }
    if (this.shown.size > SHOWN_MAX) {
      const old = [...this.shown.entries()].filter(([, s]) => s.used < this.frame).sort((a, b) => a[1].used - b[1].used);
      for (const [id, s] of old.slice(0, this.shown.size - SHOWN_MAX * 0.75)) {
        this.shown.delete(id);
        if (spareCanvases.length < 64) spareCanvases.push(s);
      }
    }
  }
}

/** `s` at half size into the H×H quarter of `d` at (qx, qy): each pixel the average of the four it covers, by their alpha. */
function halve(s: Uint8ClampedArray, d: Uint8ClampedArray, qx: number, qy: number): void {
  const H = T / 2;
  for (let y = 0; y < H; y++) {
    let a = y * 2 * T * 4, o = ((qy + y) * T + qx) * 4;
    for (let x = 0; x < H; x++, a += 8, o += 4) {
      const b = a + 4, c = a + T * 4, e = c + 4, wa = s[a + 3], wb = s[b + 3], wc = s[c + 3], we = s[e + 3];
      if ((wa & wb & wc & we) === 255) {
        d[o] = (s[a] + s[b] + s[c] + s[e] + 2) >> 2;
        d[o + 1] = (s[a + 1] + s[b + 1] + s[c + 1] + s[e + 1] + 2) >> 2;
        d[o + 2] = (s[a + 2] + s[b + 2] + s[c + 2] + s[e + 2] + 2) >> 2;
        d[o + 3] = 255;
        continue;
      }
      const w = wa + wb + wc + we;
      if (!w) { d[o] = d[o + 1] = d[o + 2] = d[o + 3] = 0; continue; }
      d[o] = (s[a] * wa + s[b] * wb + s[c] * wc + s[e] * we) / w;
      d[o + 1] = (s[a + 1] * wa + s[b + 1] * wb + s[c + 1] * wc + s[e + 1] * we) / w;
      d[o + 2] = (s[a + 2] * wa + s[b + 2] * wb + s[c + 2] * wc + s[e + 2] * we) / w;
      d[o + 3] = w / 4;
    }
  }
}

/** A tile's pixels at `level`: each the average of the 2^level square it covers, by their alpha. */
function shrinkTile(s: Uint8ClampedArray, level: number): Uint8ClampedArray {
  const S = T >> level, k = 2 ** level, out = new Uint8ClampedArray(S * S * 4);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let r = 0, g = 0, b = 0, w = 0;
    for (let yy = y * k; yy < (y + 1) * k; yy++) for (let i = (yy * T + x * k) * 4, end = i + k * 4; i < end; i += 4) {
      const a = s[i + 3];
      r += s[i] * a; g += s[i + 1] * a; b += s[i + 2] * a; w += a;
    }
    const o = (y * S + x) * 4;
    if (w) { out[o] = r / w; out[o + 1] = g / w; out[o + 2] = b / w; out[o + 3] = w / (k * k); }
  }
  return out;
}

/** A packed colour as the word a Uint32Array over RGBA bytes holds for it. */
function nativeWord(v: number): number {
  const [r, g, b, a] = unpack(v);
  return new Uint32Array(new Uint8ClampedArray([r, g, b, a]).buffer)[0];
}

/** A tile's pixels as runs of equal RGBA words, or null if that saves less than half. */
function runsOf(d: Uint8ClampedArray): Uint32Array | null {
  const w = new Uint32Array(d.buffer, d.byteOffset, TT), out: number[] = [];
  for (let i = 0; i < TT;) {
    const v = w[i];
    let j = i + 1;
    while (j < TT && w[j] === v) j++;
    out.push(j - i, v);
    if (out.length > TT / 2) return null;
    i = j;
  }
  return Uint32Array.from(out);
}

function newShown(): Shown {
  const c = document.createElement("canvas");
  c.width = c.height = T;
  const g = c.getContext("2d");
  if (!g) throw new Error("drawing needs Canvas 2D");
  return { c, g, version: -1, used: 0 };
}

function css(c: readonly number[]): string { return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${c[3] / 255})`; }

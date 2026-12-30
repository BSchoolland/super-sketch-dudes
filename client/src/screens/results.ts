import type { Fighter, State } from "../../../shared/types";
import { roster } from "../../../shared/fighters/index";
import { VIEW_W } from "../render/camera";
import { FONT, INK, PENCIL, inkLine, noise, paperCard } from "../render/paper";
import { cellImages, type CellImages } from "../render/sprite";
import { reducedMotion, winDrawings } from "../render/celebration";
import { grow, label, title } from "./ui";
import { placings, type Placing } from "./placings";

type Rect = { x: number; y: number; w: number; h: number };
/** A player's column: `hero` for a winner's, drawn big with the fighter in its win pose. */
export interface ResultColumn extends Rect, Placing { hero: boolean }

/** What the result screen shows. */
export interface ResultsView {
  state: Pick<State, "winner" | "rules" | "fighters">;
  names: string[];
  colors: string[];
  /** Seconds it has been up. */
  t: number;
  /** Where the columns end. */
  bottom: number;
}

const MARGIN = 60, GAP = 28, TOP = 40;
const HERO = { weight: 2.4, max: 760 };
const REST_MAX = 440;
/** The tallest a loser's drawing stands, well under a winner's. */
const REST_FIGHTER_H = 230;
/** A podium: how far below the winner's top second place starts, and each place after it a little lower. */
const PODIUM = { second: 110, per: 45 };
/** The room a loser's drawing gets before the podium steps give way, and the least it's drawn in. */
const REST_DRAWING = { wanted: 130, least: 40 };

const clamp = (x: number): number => Math.min(1, Math.max(0, x));
const ease = (x: number): number => 1 - Math.pow(1 - clamp(x), 3);
const ordinal = (n: number): string => (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th");

/** The columns left to right in placing order, the winners' wider, the rest stepping down like a podium, less where their text needs the height. */
export function resultColumns(order: Placing[], heroes: boolean, bottom: number): ResultColumn[] {
  const isHero = (p: Placing): boolean => heroes && p.place === 1;
  const nHero = order.filter(isHero).length, nRest = order.length - nHero;
  const avail = VIEW_W - 2 * MARGIN - GAP * (order.length - 1);
  const heroW = Math.min(HERO.max, (avail / (nHero * HERO.weight + nRest)) * HERO.weight);
  const restW = nRest ? Math.min(REST_MAX, (avail - nHero * heroW) / nRest) : 0;
  const lowest = Math.max(TOP, bottom - restTextHeight() - REST_DRAWING.wanted);
  let x = (VIEW_W - (nHero * heroW + nRest * restW + GAP * (order.length - 1))) / 2;
  return order.map((p) => {
    const hero = isHero(p), w = hero ? heroW : restW;
    const y = hero ? TOP : Math.min(lowest, TOP + PODIUM.second + PODIUM.per * Math.max(0, p.place - 2));
    const col = { ...p, hero, x, y, w, h: bottom - y };
    x += w + GAP;
    return col;
  });
}

/** The result screen: every player's column, best first, sliding in one after another. */
export function drawResults(ctx: CanvasRenderingContext2D, v: ResultsView): void {
  const heroes = v.state.winner >= 0, calm = reducedMotion();
  const cols = resultColumns(placings(v.state), heroes, v.bottom);
  if (!heroes) title(ctx, "DRAW", VIEW_W / 2, TOP + 92, 110, INK);
  cols.forEach((c, i) => {
    const t = v.t - i * 0.1;
    if (t <= 0) return;
    const k = ease(t / 0.35);
    ctx.save();
    ctx.globalAlpha *= k;
    if (!calm) ctx.translate(0, (1 - k) * 60);
    if (c.hero) drawHero(ctx, c, v, t, calm);
    else drawRest(ctx, c, v, t, calm);
    ctx.restore();
  });
}

function drawHero(ctx: CanvasRenderingContext2D, c: ResultColumn, v: ResultsView, t: number, calm: boolean): void {
  const f = v.state.fighters[c.slot], def = roster[f.id], colour = v.colors[c.slot];
  paperCard(ctx, c.x, c.y, c.w, c.h, true);
  const pad = 34, num = 200, boil = calm ? 0 : Math.floor(t * 8);
  const nw = placeMark(ctx, c.place, c.x + pad, c.y + 26 + num * 0.72, num, colour, "left", t, calm);
  const tx = c.x + pad + nw + 28, room = c.x + c.w - pad - tx;
  const name = grow(68, 24), sub = grow(34, 14);
  const subY = c.y + 62 + name * 0.72 + sub + 16;
  title(ctx, v.names[c.slot], tx, c.y + 62 + name * 0.72, name, colour, "left", room);
  label(ctx, def.name, tx, subY, sub, PENCIL, "left", 800, room);
  const statsTop = c.y + c.h - grow(120, 56);
  const top = Math.max(c.y + 26 + num * 0.72, subY) + 18, box = { x: c.x + 8, y: top, w: c.w - 16, h: statsTop - 14 - top };
  const ry = box.h * 0.4, ring = { rx: Math.min(box.w / 2 - 40, ry * 1.5), ry, cx: box.x + box.w / 2, cy: box.y + box.h * 0.56 };
  speedLines(ctx, box, ring, boil);
  marker(ctx, ring, colour, boil);
  // it stands on the ring's bottom and breaks out of its top
  const floor = ring.cy + ring.ry * 0.9, fh = floor - box.y - 6, fw = box.w * 0.8;
  shadow(ctx, ring.cx, floor, Math.min(fw, fh) * 0.32, 0.18);
  const d = winDrawings(def), drawn = fitted(cellImages(d.pose ?? d.idle), { x: ring.cx - fw / 2, y: floor - fh, w: fw, h: fh });
  if (drawn) drawFitted(ctx, drawn, calm ? null : t);
  drawStatCells(ctx, f, { x: c.x + pad, y: statsTop, w: c.w - pad * 2, h: c.y + c.h - 16 - statsTop });
}

const REST = { pad: 22, num: 120 };
/** Where a loser's card puts its name, stats and drawing. */
export function restLayout(c: Rect): { name: number; sub: number; nameY: number; stats: StatsBox; drawing: Rect } {
  const name = grow(42, 16), sub = grow(24, 11), nameY = c.y + 20 + REST.num * 0.72 + 22 + name * 0.72;
  const stats = statsBox(c, 52, grow(24, 11), grow(36, 15)), top = nameY + sub + 34;
  return { name, sub, nameY, stats, drawing: { x: c.x + REST.pad + 10, y: top, w: c.w - REST.pad * 2 - 20, h: stats.y - 22 - top } };
}
/** The height a loser's card takes with no drawing in it. */
const restTextHeight = (): number => -restLayout({ x: 0, y: 0, w: 0, h: 0 }).drawing.h;

function drawRest(ctx: CanvasRenderingContext2D, c: ResultColumn, v: ResultsView, t: number, calm: boolean): void {
  const f = v.state.fighters[c.slot], def = roster[f.id], colour = v.colors[c.slot];
  paperCard(ctx, c.x, c.y, c.w, c.h, false);
  const cx = c.x + c.w / 2, room = c.w - REST.pad * 2, { name, sub, nameY, stats, drawing: box } = restLayout(c);
  placeMark(ctx, c.place, cx, c.y + 20 + REST.num * 0.72, REST.num, colour, "center", t, calm);
  title(ctx, v.names[c.slot], cx, nameY, name, colour, "center", room);
  label(ctx, def.name, cx, nameY + sub + 10, sub, PENCIL, "center", 800, room);
  if (box.h >= REST_DRAWING.least) {
    shadow(ctx, cx, box.y + box.h, Math.min(box.w, box.h) * 0.3, 0.12);
    const h = Math.min(box.h, box.w * 1.1, REST_FIGHTER_H);
    const drawn = fitted(cellImages(winDrawings(def).idle), { ...box, y: box.y + box.h - h, h });
    if (drawn) drawFitted(ctx, drawn, calm ? null : t + c.slot * 0.7, true);
  }
  drawStats(ctx, f, stats);
}

/** The place, big in the player's colour on an ink shadow, its "st"/"nd" small after it; stamps down as it arrives. Returns its width. */
function placeMark(ctx: CanvasRenderingContext2D, place: number, x: number, y: number, size: number, colour: string, align: "left" | "center", t: number, calm: boolean): number {
  const n = String(place), suf = ordinal(place), small = size * 0.3;
  ctx.save();
  ctx.font = `900 ${size}px ${FONT}`;
  const nw = ctx.measureText(n).width;
  ctx.font = `900 ${small}px ${FONT}`;
  const sw = ctx.measureText(suf).width + size * 0.04;
  const w = nw + sw, left = align === "left" ? x : x - w / 2;
  const q = calm ? 1 : t < 0.22 ? 1.7 - 0.7 * ease(t / 0.22) : 1;
  ctx.translate(left + nw / 2, y - size * 0.35);
  ctx.rotate(-0.05);
  ctx.scale(q, q);
  ctx.translate(-nw / 2, size * 0.35);
  ctx.textAlign = "left";
  ctx.lineJoin = "round";
  ctx.font = `900 ${size}px ${FONT}`;
  ctx.fillStyle = INK;
  ctx.fillText(n, size * 0.04, size * 0.035);
  ctx.fillStyle = colour;
  ctx.fillText(n, 0, 0);
  ctx.lineWidth = Math.max(1, size * 0.012); ctx.strokeStyle = INK;
  ctx.strokeText(n, 0, 0);
  ctx.restore();
  label(ctx, suf, left + nw + size * 0.04, y - size * 0.42, small, INK, "left", 900);
  return w;
}

const stats = (f: Fighter): [string, string][] => [["KOs", `${f.kos}`], ["FALLS", `${f.falls}`], ["DAMAGE", `${Math.round(f.dealt)}%`]];

/** The stats' rows at the bottom of a column. */
interface StatsBox { x: number; y: number; w: number; row: number; key: number; value: number }
function statsBox(c: Rect, row: number, key: number, value: number): StatsBox {
  const r = Math.max(row, value * 1.3), pad = c.w > 500 ? 40 : 22;
  return { x: c.x + pad, y: c.y + c.h - 18 - r * 3, w: c.w - pad * 2, row: r, key, value };
}

function drawStats(ctx: CanvasRenderingContext2D, f: Fighter, b: StatsBox): void {
  stats(f).forEach(([k, value], i) => {
    const y = b.y + i * b.row, mid = y + b.row / 2;
    inkLine(ctx, b.x, y, b.x + b.w, y + (noise(i + f.slot * 7) - 0.5) * 3, "rgba(41,39,34,0.35)", 1.3, i * 31 + f.slot);
    label(ctx, k, b.x, mid + b.key * 0.36, b.key, PENCIL, "left", 800);
    title(ctx, value, b.x + b.w, mid + b.value * 0.36, b.value, INK, "right");
  });
}

/** The winner's stats side by side, each its number over its name. */
function drawStatCells(ctx: CanvasRenderingContext2D, f: Fighter, b: Rect): void {
  const cells = stats(f), w = b.w / cells.length, value = grow(60, 24), key = grow(26, 12);
  inkLine(ctx, b.x, b.y, b.x + b.w, b.y + 2, "rgba(41,39,34,0.35)", 1.3, f.slot);
  cells.forEach(([k, v], i) => {
    const cx = b.x + w * (i + 0.5);
    if (i) inkLine(ctx, b.x + w * i, b.y + 18, b.x + w * i + 1, b.y + b.h - 6, "rgba(41,39,34,0.3)", 1.3, i * 13 + f.slot);
    title(ctx, v, cx, b.y + b.h * 0.42 + value * 0.36, value, INK, "center", w - 20);
    label(ctx, k, cx, b.y + b.h - 10, key, PENCIL, "center", 800, w - 20);
  });
}

/** The ellipse a winner stands in. */
interface Ring { cx: number; cy: number; rx: number; ry: number }

/** A marker ring in the winner's colour, scribbled twice round; `boil` re-jitters it. */
function marker(ctx: CanvasRenderingContext2D, r: Ring, colour: string, boil: number): void {
  ctx.save();
  ctx.strokeStyle = colour; ctx.globalAlpha *= 0.75; ctx.lineCap = "round"; ctx.lineJoin = "round";
  for (let k = 0; k < 2; k++) {
    ctx.beginPath();
    const steps = 64;
    for (let i = 0; i <= steps; i++) {
      const a = -Math.PI * 0.6 + (i / steps) * Math.PI * 2.08 + k * 0.5;
      const j = (noise(boil * 131 + i * 7 + k * 977) - 0.5) * 10;
      const x = r.cx + Math.cos(a) * (r.rx - k * 12 + j), y = r.cy + Math.sin(a) * (r.ry - k * 10 + j);
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    ctx.lineWidth = 26 - k * 12;
    ctx.stroke();
  }
  ctx.restore();
}

/** A drawing fitted to a box, feet on its bottom: where its ink lands. */
interface Fitted extends Rect { img: HTMLImageElement; bounds: [number, number, number, number]; scale: number }
function fitted(e: CellImages, b: Rect): Fitted | null {
  if (!e.src || !e.bounds) return null;
  const [x0, y0, x1, y1] = e.bounds;
  const scale = Math.min(b.h / (y1 - y0), b.w / (x1 - x0)), w = (x1 - x0) * scale, h = (y1 - y0) * scale;
  return { img: e.src, bounds: e.bounds, scale, x: b.x + (b.w - w) / 2, y: b.y + b.h - h, w, h };
}

/** Draws it swaying (the winner) or breathing, `t` seconds in; still for null. */
function drawFitted(ctx: CanvasRenderingContext2D, d: Fitted, t: number | null, breathe = false): void {
  const [x0, , x1, y1] = d.bounds;
  ctx.save();
  ctx.translate(d.x + d.w / 2, d.y + d.h);
  if (t !== null && breathe) { const b = 0.5 - 0.5 * Math.cos(t * Math.PI * 1.6); ctx.scale(1 + b * 0.012, 1 - b * 0.03); }
  else if (t !== null) { ctx.rotate(Math.sin(t * 1.8) * 0.025); ctx.scale(1 + Math.sin(t * 3.6) * 0.012, 1 - Math.sin(t * 3.6) * 0.012); }
  ctx.scale(d.scale, d.scale);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(d.img, -(x0 + x1) / 2, -y1);
  ctx.restore();
}

function shadow(ctx: CanvasRenderingContext2D, cx: number, y: number, rx: number, alpha: number): void {
  ctx.save();
  ctx.fillStyle = `rgba(41,39,34,${alpha})`;
  ctx.beginPath(); ctx.ellipse(cx, y, rx, 12, 0, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

/** Pencil speed lines racing out from the ring to the edges of its box. */
function speedLines(ctx: CanvasRenderingContext2D, box: Rect, r: Ring, boil: number): void {
  ctx.save();
  ctx.beginPath(); ctx.rect(box.x, box.y, box.w, box.h); ctx.clip();
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI * 2 + noise(i) * 0.08, out = 1.12 + noise(i + 50) * 0.12, len = 0.3 + noise(i + 99) * 0.6;
    const cos = Math.cos(a), sin = Math.sin(a);
    inkLine(ctx, r.cx + cos * r.rx * out, r.cy + sin * r.ry * out, r.cx + cos * r.rx * (out + len), r.cy + sin * r.ry * (out + len), "rgba(41,39,34,0.16)", 2 + noise(i + boil * 7) * 3, i * 17 + boil * 101);
  }
  ctx.restore();
}

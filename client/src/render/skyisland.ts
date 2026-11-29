import type { Stage, State } from "../../../shared/types";
import { FANS, PLANE_I, ROOTS, TREE, bendTree, landingAt, lurch, treePose, type Trig } from "../../../shared/stages/skyisland";
import { topAt } from "../../../shared/ground";
import { noise, PAPER } from "./paper";
import { topNow } from "./stageobjects";
import { VIEW_H, VIEW_W, type Camera } from "./camera";

/**
 * Sky Island, drawn live from Ben's strokes: `public/stages/skyisland/vector.json` is his drawing traced into marker
 * paths (color, width, points) and the areas they close off. Paths are redrawn every frame, so they stay crisp at any
 * zoom, boil a little like the fighters' lines, and bend: the trunk curves as it falls and the canopy squashes onto
 * the grass; the propellers' own spokes spin. The areas are colored in with a lighter marker of the color around them.
 * Behind it all, a sky and far-off islands drawn in his style (image generation from his drawing).
 */
type Pt = [number, number];
interface VStroke { c: Pen; w: number; p: Pt[] }
interface VFill { tags: Partial<Record<Pen, number>>; cy: number; p: Pt[] }
interface VPiece { rect: [number, number, number, number]; strokes: VStroke[]; fills: VFill[] }
type Pen = "green" | "brown" | "tan" | "black" | "blue" | "red";
type Name = "island" | "tree" | "fan0" | "fan1" | "tip0" | "tip1" | "plane";

/** His pens (the drawing pad's colors), and the lighter marker each colors its areas in with. */
const PEN: Record<Pen, string> = { green: "#329854", brown: "#8b5a2b", tan: "#94745a", black: "#292722", blue: "#287ad4", red: "#e4483f" };
const WASH: Record<Pen, string> = { green: "#cde7b2", brown: "#ecd2ab", tan: "#efdfc6", black: "#e9e7e1", blue: "#d3e6f7", red: "#f7d0c8" };
const ORANGE = "#e98a2d";

interface Art { vec: Record<Name, VPiece>; sky: HTMLImageElement; far: HTMLImageElement; hatch: Map<Pen, CanvasPattern> }
let art: Art | null = null;
let loading: Promise<void> | null = null;

function image(url: string): Promise<HTMLImageElement> {
  return new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => fail(new Error(`sky island art: ${url} failed to load`));
    img.src = url;
  });
}

function load(ctx: CanvasRenderingContext2D): void {
  if (loading) return;
  const dir = `${import.meta.env.BASE_URL}stages/skyisland/`;
  loading = (async () => {
    const res = await fetch(`${dir}vector.json`);
    if (!res.ok) throw new Error(`sky island art: ${dir}vector.json is HTTP ${res.status}`);
    const vec = await res.json() as Record<Name, VPiece>;
    const [sky, far] = await Promise.all([image(`${dir}sky.webp`), image(`${dir}far.webp`)]);
    art = { vec, sky, far, hatch: hatches(ctx) };
  })();
  loading.catch((err) => console.error(err));
}

/** Marker coloring-in: diagonal strokes of each pen, faint, laid over its wash. */
function hatches(ctx: CanvasRenderingContext2D): Map<Pen, CanvasPattern> {
  const out = new Map<Pen, CanvasPattern>();
  for (const pen of Object.keys(PEN) as Pen[]) {
    const c = document.createElement("canvas");
    c.width = c.height = 96;
    const g = c.getContext("2d");
    if (!g) throw new Error("Canvas 2D is required for the sky island");
    g.strokeStyle = PEN[pen]; g.globalAlpha = 0.11; g.lineCap = "round"; g.lineWidth = 9;
    for (let i = -2; i < 5; i++) { g.beginPath(); g.moveTo(i * 30 - 10, 106); g.lineTo(i * 30 + 70, -10); g.stroke(); }
    const pat = ctx.createPattern(c, "repeat");
    if (!pat) throw new Error("sky island: no hatch pattern");
    out.set(pen, pat);
  }
  return out;
}

/** A marker stroke through `p` (smoothed), boiling a touch every few frames like the fighters' lines. */
function marker(ctx: CanvasRenderingContext2D, p: Pt[], w: number, color: string, seed: number, tick: number): void {
  if (p.length < 2) return;
  const j = (i: number): Pt => {
    const a = (noise(seed * 131 + i * 17 + tick * 7919) - 0.5) * Math.min(2.2, w * 0.22);
    const b = (noise(seed * 151 + i * 29 + tick * 6007) - 0.5) * Math.min(2.2, w * 0.22);
    return [p[i][0] + a, p[i][1] + b];
  };
  ctx.strokeStyle = color; ctx.lineWidth = w; ctx.lineCap = "round"; ctx.lineJoin = "round";
  ctx.beginPath();
  const q0 = j(0);
  ctx.moveTo(q0[0], q0[1]);
  for (let i = 1; i < p.length - 1; i++) {
    const a = j(i), b = j(i + 1);
    ctx.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  }
  const last = j(p.length - 1);
  ctx.lineTo(last[0], last[1]);
  ctx.stroke();
}

function majority(tags: VFill["tags"]): Pen {
  let best: Pen = "black", n = -1;
  for (const [k, v] of Object.entries(tags) as [Pen, number][]) if (v > n) { best = k; n = v; }
  return best;
}

/** A piece: its areas colored in, then (`between`) anything that goes under its lines, then its strokes, every point through `at`. */
function piece(ctx: CanvasRenderingContext2D, a: Art, name: Name, at: (p: Pt) => Pt, tick: number, washOf?: (f: VFill) => Pen, between?: () => void): void {
  const v = a.vec[name];
  for (const f of v.fills) {
    const pen = washOf ? washOf(f) : majority(f.tags);
    const pts = f.p.map(at);
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = WASH[pen]; ctx.fill();
    ctx.fillStyle = a.hatch.get(pen)!; ctx.fill();
  }
  between?.();
  v.strokes.forEach((s, i) => marker(ctx, s.p.map(at), s.w, PEN[s.c], i + name.length * 1000, tick));
}

const shift = (dx: number, dy: number) => (p: Pt): Pt => [p[0] + dx, p[1] + dy];

/** The sky and the far islands, behind the camera's view of the stage (screen space, a little parallax). */
export function drawSkyBackdrop(ctx: CanvasRenderingContext2D, cam: Camera): void {
  if (!art) return;
  const seen = cam.seen(), w = seen.x2 - seen.x1, h = seen.y2 - seen.y1;
  ctx.fillStyle = PAPER; ctx.fillRect(seen.x1, seen.y1, w, h);
  // the sky a little bigger than the view, drifting the least
  const sw = Math.max(w, h * (16 / 9)) * 1.05, sh = sw * (9 / 16);
  ctx.drawImage(art.sky, seen.x1 + (w - sw) / 2 - cam.x * 0.03 * cam.zoom, seen.y1 + (h - sh) / 2 - cam.y * 0.02 * cam.zoom, sw, sh);
  // the far islands, small and pale, a band across the lower middle of the view
  const fw = VIEW_W * 1.15, fh = fw * (9 / 16);
  ctx.save(); ctx.globalAlpha = 0.6;
  ctx.drawImage(art.far, VIEW_W / 2 - fw / 2 - cam.x * 0.12 * cam.zoom, VIEW_H * 0.66 - fh / 2 - cam.y * 0.06 * cam.zoom, fw, fh);
  ctx.restore();
}

const GROUND = 0;
const BRANCHES = [5, 6, 7];
/** Smooth trig for drawing (the sim's own uses whole degrees). */
const MATH_TRIG: Trig = { sin: (d) => Math.sin((d * Math.PI) / 180), cos: (d) => Math.cos((d * Math.PI) / 180) };

export function drawSkyIsland(ctx: CanvasRenderingContext2D, state: Pick<State, "frame" | "platOffsets" | "stageVars">, stage: Stage): void {
  load(ctx);
  if (!art) return;
  const a = art, v = state.stageVars, now = state.frame, tick = Math.floor(now / 7);
  const jolt = lurch(now - (v.lurchT ?? -100));
  const ground = stage.platforms[GROUND];

  // the plane, and marker speed lines behind it
  const plane = state.platOffsets[PLANE_I];
  if (plane && !plane.off) {
    piece(ctx, a, "plane", shift(plane.dx, plane.dy), tick);
    const [x1, y1, , y2] = a.vec.plane.rect;
    for (let k = 0; k < 3; k++) {
      const y = y1 + plane.dy + (y2 - y1) * (0.4 + k * 0.14), x = x1 + plane.dx - 30 - k * 22;
      marker(ctx, [[x, y], [x - 90 - k * 25, y]], 4, PEN.black, 900 + k, tick);
    }
  }

  // the tree: bends from its base, more the higher up, and squashes onto the grass rather than through it
  const pose = treePose(v, now);
  let wedge: (() => void) | null = null;
  if (pose.fade > 0) {
    const [bx, by] = TREE.base;
    const hurt = v.tree === 0 ? 1 - (v.treeHp ?? TREE.hp) / TREE.hp : 0;
    const struck = now - (v.treeStruck ?? -100);
    const shake = v.tree === 0 && struck < 14 ? Math.sin(struck * 2.4) * (14 - struck) * 0.3 : 0;
    const sway = Math.sin(now * 0.025) * (1 + hurt * 4);
    const down = v.tree !== 0;
    const lean = down ? pose.lean : shake + sway;
    const at = (p: Pt): Pt => { const [x, y] = bendTree(p[0], p[1], lean, pose.scale, down, MATH_TRIG); return [x, y + jolt]; };
    ctx.save();
    ctx.globalAlpha = pose.fade;
    piece(ctx, a, "tree", at, tick);
    ctx.restore();
    wedge = v.tree <= 1 && (hurt > 0 || v.tree === 1) ? () => drawWedge(ctx, at, v.tree === 1 ? 1 : hurt, v.treeCut ?? -1, ground, jolt, tick) : null;
    if (v.tree === 2 && now - v.treeT < 40) drawImpact(ctx, landingAt(v.treeDir), now - v.treeT, v.treeDir, jolt, tick);
    if (hurt > 0.35) drawFallingLeaves(ctx, now, hurt);
    if (v.tree === 0 && struck < 18) drawChips(ctx, struck, jolt);
  }

  // the island: soil colored brown, with the grass's green running along under the grass line
  piece(ctx, a, "island", shift(0, jolt), tick, (f) => (f.tags.green ? "brown" : majority(f.tags)), () => drawGrassWash(ctx, a, jolt));
  wedge?.();

  // the branches you can stand on (a felled tree's log and canopy are its own drawn lines)
  for (const i of BRANCHES) { const t = topNow(state, stage, i); if (t) drawBranch(ctx, t, i, tick); }

  // cracks over a root that's been hit; the root tips, hanging or falling
  ROOTS.forEach((root, k) => {
    const hits = v[`root${k}`] === 0 ? v[`root${k}Hits`] ?? 0 : 0;
    const y = topAt(ground, root.x) + jolt;
    for (let c = 0; c < hits; c++) {
      const s = c % 2 ? 1 : -1, x = root.x + s * (6 + c * 9);
      marker(ctx, [[x, y + 2], [x + s * 14, y + 22], [x + s * 6, y + 40 + c * 6]], 3.5, PEN.black, 700 + c, tick);
    }
    const name = `tip${k}` as Name;
    if (v[`root${k}`] === 0) piece(ctx, a, name, shift(0, jolt), tick);
    else if (v[`root${k}`] === 1) piece(ctx, a, name, shift(0, v[`root${k}Y`] - root.tip), tick);
  });

  // the propellers: their own spokes spin inside the drawn housing; flames above say "hot", wind below says "down"
  FANS.forEach((fan, k) => {
    const vp = a.vec[`fan${k}` as Name], hub = hubOf(vp), cy = fan.y + jolt;
    const spin = now * 0.33 * (k ? -1 : 1);
    vp.strokes.forEach((s, i) => {
      const pts = s.p.map(([x, y]): Pt => {
        if (!spinning(s, hub)) return [x, y + jolt];
        const u = (x - hub.x) / hub.rx, w = (y - hub.y) / hub.ry;
        return [hub.x + (u * Math.cos(spin) - w * Math.sin(spin)) * hub.rx, hub.y + jolt + (u * Math.sin(spin) + w * Math.cos(spin)) * hub.ry];
      });
      marker(ctx, pts, s.w, PEN[s.c], 500 + k * 50 + i, tick);
    });
    drawFlames(ctx, fan.x1 + 20, fan.x2 - 20, cy - 40, now, k);
    drawDraft(ctx, fan.x1 + 20, fan.x2 - 20, cy + 50, now, k);
  });
}

/**
 * A propeller as drawn: the hub is where its fattest short strokes are, and the housing is the band of its
 * thick strokes. The thin strokes inside the housing are its spokes.
 */
interface Hub { x: number; y: number; rx: number; ry: number; spoke: number }
const hubs = new WeakMap<VPiece, Hub>();
function hubOf(v: VPiece): Hub {
  let h = hubs.get(v);
  if (h) return h;
  const ws = v.strokes.map((s) => s.w).sort((p, q) => p - q), mid = ws[Math.floor(ws.length / 2)];
  const fat = v.strokes.filter((s) => s.w > mid * 1.3).flatMap((s) => s.p);
  const thick = v.strokes.filter((s) => s.w > mid * 0.75 && s.w <= mid * 1.3).flatMap((s) => s.p);
  const xs = thick.map((p) => p[0]), ys = thick.map((p) => p[1]);
  // the housing is the ring of thick strokes nearest the hub, not the arm reaching off to the island
  const cx = fat.reduce((t, p) => t + p[0], 0) / fat.length, cy = fat.reduce((t, p) => t + p[1], 0) / fat.length;
  const ring = thick.filter((p) => Math.abs(p[0] - cx) < (Math.max(...xs) - Math.min(...xs)) * 0.45);
  h = {
    x: cx, y: cy,
    rx: Math.max(...ring.map((p) => Math.abs(p[0] - cx))), ry: Math.max(...ring.map((p) => Math.abs(p[1] - cy))),
    spoke: mid * 0.75,
  };
  hubs.set(v, h);
  return h;
}
/** A spoke: thin, and inside the housing. */
function spinning(s: VStroke, hub: Hub): boolean {
  return s.w <= hub.spoke && s.p.every((p) => Math.hypot((p[0] - hub.x) / hub.rx, (p[1] - hub.y) / hub.ry) < 1.15);
}

/** The green of the grass, colored in along the top of the island under the grass line. */
function drawGrassWash(ctx: CanvasRenderingContext2D, a: Art, jolt: number): void {
  const area = (p: Pt[]) => Math.abs(p.reduce((t, q, i) => t + q[0] * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * q[1], 0)) / 2;
  const top = a.vec.island.fills.filter((f) => f.tags.green).sort((x, y) => area(y.p) - area(x.p))[0];
  if (!top) return;
  const ys = top.p.map((p) => p[1]), y0 = Math.min(...ys);
  ctx.save();
  ctx.beginPath();
  top.p.forEach(([x, y], i) => (i ? ctx.lineTo(x, y + jolt) : ctx.moveTo(x, y + jolt)));
  ctx.closePath(); ctx.clip();
  const g = ctx.createLinearGradient(0, y0 + jolt, 0, y0 + jolt + 70);
  g.addColorStop(0, WASH.green); g.addColorStop(0.75, WASH.green); g.addColorStop(1, "rgba(205,231,178,0)");
  ctx.fillStyle = g; ctx.fillRect(-2000, y0 + jolt - 10, 4000, 90);
  ctx.fillStyle = a.hatch.get("green")!; ctx.fillRect(-2000, y0 + jolt - 10, 4000, 60);
  ctx.restore();
}

/** Flickering marker flames along the top of a propeller: it's hot. */
function drawFlames(ctx: CanvasRenderingContext2D, x1: number, x2: number, y: number, now: number, seed: number): void {
  const n = 5;
  for (let i = 0; i < n; i++) {
    const x = x1 + ((x2 - x1) * (i + 0.5)) / n, h = 26 + Math.sin(now * 0.3 + i * 1.7 + seed) * 9 + (i % 2) * 8;
    const pts: Pt[] = [[x - 12, y + 6], [x - 4, y - h * 0.55], [x - 7, y - h * 0.35], [x + 1, y - h], [x + 6, y - h * 0.4], [x + 3, y - h * 0.55], [x + 12, y + 6]];
    marker(ctx, pts, 4.5, i % 2 ? ORANGE : PEN.red, 300 + i + seed * 10, Math.floor(now / 4));
  }
}

/** Wind scribbles streaming down under a propeller. */
function drawDraft(ctx: CanvasRenderingContext2D, x1: number, x2: number, y: number, now: number, seed: number): void {
  ctx.save();
  for (let i = 0; i < 4; i++) {
    const t = ((now * 1.6 + i * 37 + seed * 19) % 150) / 150;
    const x = x1 + ((x2 - x1) * (i + 0.5)) / 4, yy = y + t * 260;
    ctx.globalAlpha = 0.55 * (1 - t);
    marker(ctx, [[x, yy], [x + 8, yy + 18], [x - 6, yy + 36], [x + 4, yy + 56]], 3.5, "#7fb0e0", 400 + i, Math.floor(now / 6));
  }
  ctx.restore();
}

/** A branch along a standable top: a brown limb with a few leaves on it. */
function drawBranch(ctx: CanvasRenderingContext2D, top: Pt[], seed: number, tick: number): void {
  marker(ctx, top, 9, PEN.brown, seed, tick);
  const [x1, y1] = top[0], [x2, y2] = top[top.length - 1];
  for (let k = 1; k < 5; k++) {
    const x = x1 + ((x2 - x1) * k) / 5, y = y1 + ((y2 - y1) * k) / 5;
    marker(ctx, [[x, y - 4], [x + (k % 2 ? 9 : -9), y - 17]], 4.5, PEN.green, seed * 10 + k, tick);
  }
}

/**
 * The chop cut: a wedge bitten into the trunk at the top of the stump, on the side the blows come from (`side`),
 * deeper and taller with `k` (0–1) of the tree's damage, its pale inside showing. The upper lip moves with the tree,
 * the lower stays on the stump, so it gapes open as the tree goes over.
 */
function drawWedge(ctx: CanvasRenderingContext2D, at: (p: Pt) => Pt, k: number, side: number, ground: Stage["platforms"][number], jolt: number, tick: number): void {
  const edge = TREE.edges[side > 0 ? 1 : 0], width = TREE.edges[1] - TREE.edges[0];
  const y = TREE.cut, depth = width * (0.18 + 0.62 * k), half = 12 + k * 30;
  const apex: Pt = [edge - side * depth, y];
  const upper = ([[edge + side * 3, y - half], apex] as Pt[]).map(at);
  const lower: Pt[] = [[apex[0], apex[1] + jolt], [edge + side * 3, y + half * 0.8 + jolt]];
  const mouth: Pt[] = [...upper, ...lower];
  ctx.save();
  ctx.beginPath(); mouth.forEach(([x, wy], i) => (i ? ctx.lineTo(x, wy) : ctx.moveTo(x, wy))); ctx.closePath();
  ctx.fillStyle = "#f6e3bf"; ctx.fill();
  // growth rings in the cut face
  ctx.clip();
  const c = at([edge - side * depth * 0.55, y]);
  for (let r = 6; r < depth + half; r += 9) marker(ctx, [[c[0] - r, c[1] - 2], [c[0], c[1] - r * 0.35], [c[0] + r, c[1] - 2]], 2, "#d7b27c", 60 + r, tick);
  ctx.restore();
  marker(ctx, upper, 7, PEN.brown, 51, tick);
  marker(ctx, lower, 7, PEN.brown, 52, tick);
  // the chips that came out of it, in a heap at the foot of the stump
  const heap = Math.round(k * 9);
  for (let i = 0; i < heap; i++) {
    const x = edge + side * (14 + (i % 5) * 13 + (i > 4 ? 6 : 0)), cy = topAt(ground, x) + jolt - 4 - (i > 4 ? 8 : 0);
    ctx.save(); ctx.translate(x, cy); ctx.rotate(noise(i * 7) * 3);
    ctx.fillStyle = "#f6e3bf"; ctx.fillRect(-6, -3, 12, 6);
    ctx.strokeStyle = PEN.brown; ctx.lineWidth = 2.5; ctx.strokeRect(-6, -3, 12, 6);
    ctx.restore();
  }
}

/** The felled canopy hitting the grass: dust rolling out both ways, leaves bursting off it, impact lines, over `t` frames. */
function drawImpact(ctx: CanvasRenderingContext2D, at: { x: number; y: number }, t: number, dir: number, jolt: number, tick: number): void {
  const k = t / 40, y = at.y + jolt, ease = 1 - (1 - k) * (1 - k);
  ctx.save();
  // dust: two rolling banks of marker clouds
  for (let i = 0; i < 10; i++) {
    const side = i % 2 ? 1 : -1, n = Math.floor(i / 2);
    const x = at.x + side * (40 + n * 55 + ease * (120 + n * 50)), r = 34 + ease * 46 - n * 4, cy = y - 14 - ease * 26 - (n % 2) * 14;
    ctx.globalAlpha = Math.min(1, 1.4 * (1 - k));
    ctx.fillStyle = "#f1e7d4";
    ctx.beginPath(); ctx.ellipse(x, cy, r, r * 0.75, 0, 0, Math.PI * 2); ctx.fill();
    const loop: Pt[] = [];
    for (let a = 0; a <= 14; a++) loop.push([x + Math.cos((a / 14) * Math.PI * 2) * r * (a % 2 ? 0.9 : 1.02), cy + Math.sin((a / 14) * Math.PI * 2) * r * 0.72]);
    marker(ctx, loop, 4, "#a8977d", 80 + i, tick);
  }
  // leaves knocked off the canopy
  ctx.globalAlpha = Math.max(0, 1 - k);
  ctx.strokeStyle = PEN.green; ctx.lineWidth = 3.5; ctx.fillStyle = WASH.green;
  for (let i = 0; i < 12; i++) {
    const a = Math.PI * (1.08 + (i / 11) * 0.84), sp = 7 + (i % 4) * 2.5;
    const x = at.x + Math.cos(a) * sp * t * 1.4, ly = y - 60 + Math.sin(a) * sp * t + 0.22 * t * t;
    ctx.beginPath(); ctx.ellipse(x, ly, 10, 5, t * 0.3 + i, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  // impact lines fanning up off the ground
  ctx.globalAlpha = Math.max(0, 1 - k * 1.8);
  for (let i = 0; i < 7; i++) {
    const a = Math.PI + (i + 0.5) * (Math.PI / 7), r1 = 120 + ease * 90, r2 = r1 + 70;
    marker(ctx, [[at.x + Math.cos(a) * r1, y + Math.sin(a) * r1 * 0.7], [at.x + Math.cos(a) * r2, y + Math.sin(a) * r2 * 0.7]], 7, PEN.black, 90 + i, tick);
  }
  ctx.restore();
}

/** Leaves drifting off a tree that's close to coming down (more the closer it is). */
function drawFallingLeaves(ctx: CanvasRenderingContext2D, now: number, k: number): void {
  const [bx, by] = TREE.base;
  const n = Math.round((k - 0.35) * 14);
  ctx.save(); ctx.strokeStyle = PEN.green; ctx.lineWidth = 4; ctx.lineCap = "round";
  for (let i = 0; i < n; i++) {
    const period = 150 + i * 23, t = ((now + i * 61) % period) / period;
    const x = bx - 220 + ((i * 97) % 440) + Math.sin(t * 9 + i) * 18, y = by - 420 + t * 420;
    ctx.globalAlpha = 1 - t;
    ctx.fillStyle = WASH.green;
    ctx.beginPath(); ctx.ellipse(x, y, 8, 4, t * 6 + i, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}

/** Wood chips flying out of the notch, `since` frames after a hit. */
function drawChips(ctx: CanvasRenderingContext2D, since: number, jolt: number): void {
  const [bx, by] = TREE.base;
  const x0 = bx - 56, y0 = by - 70 + jolt;
  ctx.save(); ctx.fillStyle = "#f1dcb7"; ctx.strokeStyle = PEN.brown; ctx.lineWidth = 2.5;
  for (let i = 0; i < 6; i++) {
    const vx = -3 - (i % 3) * 2.2, vy = -6 + i * 1.3;
    const x = x0 + vx * since, y = y0 + vy * since + 0.35 * since * since;
    ctx.globalAlpha = 1 - since / 18;
    ctx.save(); ctx.translate(x, y); ctx.rotate(since * 0.4 + i);
    ctx.fillRect(-6, -3, 12, 6); ctx.strokeRect(-6, -3, 12, 6);
    ctx.restore();
  }
  ctx.restore();
}

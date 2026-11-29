import type { Stage, State } from "../../../shared/types";
import { CRASHING, DRIVING, KINDS, KIND_ART, WRECK, vehicles } from "../../../shared/stages/overpass";
import { gradeAt, topAt } from "../../../shared/ground";
import { INK, inkLine, inkPath } from "./paper";
import { topNow } from "./stageobjects";

/**
 * Overpass drawn from the pieces of Ben's drawing (`public/stages/overpass/`): the roads inked along the same lines
 * the sim stands on, his pillars and ground scribble (repeated past the edges of his page), and the traffic, cut
 * from his car and truck. A vehicle shows its damage as smoke from under the hood, then fire; a crash spins it out
 * and it goes up in a burst.
 */
const ART = ["car0", "car1", "car2", "car3", "car4", "truck0", "truck1", "truck2", "cab0", "cab1", "pillars", "ground"] as const;
type Name = (typeof ART)[number];
interface Piece { img: HTMLImageElement; rect: [number, number, number, number] }

let pieces: Record<Name, Piece> | null = null;
let loading: Promise<void> | null = null;

function load(): void {
  if (loading) return;
  const dir = `${import.meta.env.BASE_URL}stages/overpass/`;
  loading = (async () => {
    const res = await fetch(`${dir}pieces.json`);
    if (!res.ok) throw new Error(`overpass art: ${dir}pieces.json is HTTP ${res.status}`);
    const rects = (await res.json() as { pieces: Record<Name, Piece["rect"]> }).pieces;
    const out = {} as Record<Name, Piece>;
    await Promise.all(ART.map((n) => new Promise<void>((ok, fail) => {
      const img = new Image();
      img.onload = () => { out[n] = { img, rect: rects[n] }; ok(); };
      img.onerror = () => fail(new Error(`overpass art: ${n}.webp failed to load`));
      img.src = `${dir}${n}.webp`;
    })));
    pieces = out;
  })();
  loading.catch((err) => console.error(err));
}

function put(ctx: CanvasRenderingContext2D, p: Piece, dx = 0, flip = false): void {
  const [x1, y1, x2, y2] = p.rect;
  ctx.save();
  ctx.translate(dx, 0);
  if (flip) ctx.scale(-1, 1);
  ctx.drawImage(p.img, x1, y1, x2 - x1, y2 - y1);
  ctx.restore();
}

/** Pillar pairs past the edges of the drawing, where his road carries on. */
const MORE_PILLARS = [-1230, -1170, -900, -850, 1120, 1180];

export function drawOverpass(ctx: CanvasRenderingContext2D, state: Pick<State, "frame" | "platOffsets" | "stageVars">, stage: Stage): void {
  load();
  if (!pieces) return;
  const now = state.frame;
  const deck = stage.platforms[1], road = stage.platforms[0];

  // the ground scribble, mirrored copies either side of the drawn one
  const g = pieces.ground, gw = g.rect[2] - g.rect[0];
  for (const k of [-2, -1, 0, 1, 2]) put(ctx, g, k * gw, k % 2 !== 0);
  put(ctx, pieces.pillars);
  for (const x of MORE_PILLARS) {
    ctx.save(); ctx.globalAlpha = 0.8;
    inkLine(ctx, x, topAt(deck, x) + 12, x + 2, topAt(road, x) - 4, "#9a9a9a", 4, x);
    ctx.restore();
  }

  // the two roads: Ben's thick black lines, where the floor is
  for (const i of [0, 1]) {
    const t = topNow(state, stage, i);
    if (!t) continue;
    ctx.save(); ctx.strokeStyle = INK; ctx.lineWidth = 16; ctx.lineCap = "round"; ctx.lineJoin = "round";
    inkPath(ctx, t.map(([x, y]) => [x, y + 8]), false, i); ctx.stroke();
    ctx.restore();
  }

  for (const veh of vehicles(state.stageVars)) {
    const k = KINDS[veh.kind];
    const art = pieces[`${KIND_ART[veh.kind]}${veh.color}` as Name];
    const since = now - veh.t;
    if (veh.state === WRECK) { drawBlast(ctx, veh.x, veh.y - k.height / 2, since, k.half); continue; }
    const hurt = veh.state === CRASHING ? 1 : 1 - state.stageVars[`v${veh.slot}hp`] / k.hp;
    const hit = now - veh.flash;
    const tilt = Math.atan(gradeAt(veh.dir < 0 ? road : deck, veh.x));
    const spin = veh.state === CRASHING ? veh.dir * Math.min(since, 30) * 0.035 + Math.sin(since * 0.9) * 0.05 : 0;
    const jolt = hit < 10 ? Math.sin(hit * 2.7) * (10 - hit) * 0.8 : 0;
    if (veh.state === DRIVING) drawHeadlights(ctx, veh.x + veh.dir * k.half, veh.y - k.height * 0.3, veh.dir, tilt);
    ctx.save();
    ctx.translate(veh.x + jolt, veh.y);
    ctx.rotate(tilt + spin);
    put(ctx, art, 0, k.drawn !== veh.dir);
    ctx.restore();
    if (hurt > 0) drawSmoke(ctx, veh.x + veh.dir * k.half * 0.6, veh.y - k.height * 0.55, now + veh.slot * 37, hurt);
  }
}

/** A beam reaching well ahead of a vehicle, so you see it coming before it's on screen. */
function drawHeadlights(ctx: CanvasRenderingContext2D, x: number, y: number, dir: 1 | -1, tilt: number): void {
  ctx.save();
  ctx.translate(x, y); ctx.rotate(tilt);
  const g = ctx.createLinearGradient(0, 0, dir * 560, 0);
  g.addColorStop(0, "rgba(255,226,120,0.55)"); g.addColorStop(1, "rgba(255,226,120,0)");
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.moveTo(0, -10); ctx.lineTo(dir * 560, -70); ctx.lineTo(dir * 560, 50); ctx.lineTo(0, 12); ctx.closePath(); ctx.fill();
  ctx.restore();
}

/** Smoke from a hurt vehicle: a wisp at first, a thick dark plume with flames when it's about to go. */
function drawSmoke(ctx: CanvasRenderingContext2D, x: number, y: number, now: number, hurt: number): void {
  const puffs = 1 + Math.round(hurt * 5);
  ctx.save();
  for (let i = 0; i < puffs; i++) {
    const t = ((now + i * 13) % 40) / 40;
    const shade = Math.round(150 - hurt * 90);
    ctx.globalAlpha = (1 - t) * (0.35 + hurt * 0.4);
    ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
    ctx.beginPath(); ctx.arc(x + Math.sin(t * 5 + i) * 10 - t * 20, y - t * (50 + hurt * 60), 8 + t * (10 + hurt * 14), 0, Math.PI * 2); ctx.fill();
  }
  if (hurt > 0.65) {
    ctx.globalAlpha = 0.9;
    for (let f = 0; f < 3; f++) {
      const h = 18 + Math.sin(now * 0.7 + f * 2) * 8;
      ctx.fillStyle = f % 2 ? "#f6b33c" : "#e5532d";
      ctx.beginPath(); ctx.moveTo(x - 14 + f * 12, y + 4); ctx.lineTo(x - 8 + f * 12, y - h); ctx.lineTo(x - 2 + f * 12, y + 4); ctx.closePath(); ctx.fill();
    }
  }
  ctx.restore();
}

/** The explosion: an inked starburst that swells and fades into smoke. */
function drawBlast(ctx: CanvasRenderingContext2D, x: number, y: number, since: number, size: number): void {
  const t = Math.min(1, since / 26);
  const r = 60 + size * 0.9 * Math.sqrt(t) + 80 * t;
  ctx.save();
  ctx.globalAlpha = 1 - t * 0.85;
  for (const [scale, color] of [[1, "#e5532d"], [0.68, "#f6b33c"], [0.36, "#fff2b0"]] as const) {
    const pts: [number, number][] = [];
    for (let k = 0; k < 18; k++) {
      const a = (k / 18) * Math.PI * 2 + since * 0.02, rr = r * scale * (k % 2 ? 0.62 : 1);
      pts.push([x + Math.cos(a) * rr, y + Math.sin(a) * rr * 0.85]);
    }
    ctx.fillStyle = color;
    ctx.beginPath(); pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py))); ctx.closePath(); ctx.fill();
    if (scale === 1) { ctx.strokeStyle = INK; ctx.lineWidth = 3; inkPath(ctx, pts, true, since); ctx.stroke(); }
  }
  ctx.restore();
  if (since > 14) {
    ctx.save();
    for (let i = 0; i < 6; i++) {
      const s = (since - 14) / 36;
      ctx.globalAlpha = Math.max(0, 0.45 * (1 - s));
      ctx.fillStyle = "#6b6b6b";
      ctx.beginPath(); ctx.arc(x + (i - 2.5) * 34, y - 30 - s * 120 - (i % 2) * 20, 26 + s * 40, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }
}

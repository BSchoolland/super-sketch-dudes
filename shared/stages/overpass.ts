import type { Fighter, Platform, Stage, State } from "../types";
import type { StageScript, StageTarget } from "../stage-script";
import { topAt } from "../ground";
import { stageHit } from "../hits";
import { defOf } from "../fighter";

/**
 * Overpass, from Ben's drawing: a highway deck over a road, both running off both sides of the screen. Traffic comes
 * in from the sides (rightward on the deck, leftward underneath): cars, trucks and bare cabs in a few colours, cut
 * from the two he drew. A moving vehicle runs over whoever is in its way; you can ride on top. Hit one enough and it
 * crashes, skids and explodes, setting off anything close by; a vehicle that drives into a wreck crashes too.
 */
const S = 1.1, CX = 733, CY = 1210;
const w = (px: number, py: number): [number, number] => [(px - CX) * S, (py - CY) * S];
const EDGE = 1450;
const extend = (pts: [number, number][]): [number, number][] => [[-EDGE, pts[0][1]], ...pts, [EDGE, pts[pts.length - 1][1]]];
const highest = (t: [number, number][]) => Math.min(...t.map((v) => v[1]));

const DECK = extend(([[10, 870], [130, 874], [250, 883], [310, 884], [370, 880], [610, 880], [670, 884], [730, 890], [850, 898], [970, 911], [1090, 918], [1270, 918], [1330, 920], [1455, 924]] as const).map(([x, y]) => w(x, y)));
const ROAD = extend(([[10, 1210], [520, 1210], [610, 1219], [730, 1232], [850, 1243], [970, 1254], [1090, 1262], [1300, 1268], [1455, 1252]] as const).map(([x, y]) => w(x, y)));

/** A vehicle as drawn: its roof line (local to the middle of its wheels' bottom), its body and how it drives. */
interface Kind { roof: [number, number][]; half: number; height: number; drawn: 1 | -1; hp: number; speed: number; colors: number; hit: number }
const local = (ox: number, oy: number, pts: [number, number][]): [number, number][] => pts.map(([x, y]) => [(x - ox) * S, (y - oy) * S]);
export const KINDS: Kind[] = [
  { roof: local(187, 873, [[60, 790], [110, 712], [200, 712], [222, 776], [315, 780]]), half: 148, height: 186, drawn: 1, hp: 14, speed: 9, colors: 5, hit: 13 },
  { roof: local(1277, 1256, [[1100, 1140], [1165, 1074], [1207, 1074], [1222, 1082], [1460, 1074]]), half: 205, height: 213, drawn: -1, hp: 24, speed: 6, colors: 3, hit: 17 },
  { roof: local(1154, 1256, [[1100, 1140], [1165, 1074], [1207, 1074]]), half: 62, height: 213, drawn: -1, hp: 12, speed: 10, colors: 2, hit: 11 },
];
export const KIND_ART = ["car", "truck", "cab"];

/** The two lanes: the deck drives right, the road underneath left. Three vehicles at most in each. */
export const LANES = [{ dir: 1 as const, slots: [0, 1, 2], top: 1 }, { dir: -1 as const, slots: [3, 4, 5], top: 0 }];
const SLOTS = 6;
/** Vehicle states. */
export const EMPTY = 0, DRIVING = 1, CRASHING = 2, WRECK = 3;
const CRASH_FRAMES = 45, WRECK_FRAMES = 50, BLAST_R = 260;

const BLAST = { left: -EDGE - 50, right: EDGE + 50, top: -1300, bottom: 900 };
const ENTER = 280;

function roofFor(k: Kind, dir: 1 | -1): [number, number][] {
  return k.drawn === dir ? k.roof : k.roof.map(([x, y]): [number, number] => [-x, y]).reverse();
}
const platformIndex = (slot: number, kind: number) => 2 + slot * KINDS.length + kind;
const laneOf = (slot: number) => (slot < 3 ? LANES[0] : LANES[1]);

const platforms: Platform[] = [
  { x1: -EDGE, x2: EDGE, y: highest(ROAD), top: ROAD, solid: true, bottom: 700 },
  { x1: -EDGE, x2: EDGE, y: highest(DECK), top: DECK },
];
for (let slot = 0; slot < SLOTS; slot++) for (const k of KINDS) {
  const roof = roofFor(k, laneOf(slot).dir);
  platforms.push({ x1: roof[0][0], x2: roof[roof.length - 1][0], y: highest(roof), top: roof });
}

/** The height of a lane's road at x. */
export const laneY = (lane: (typeof LANES)[number], x: number): number => topAt(platforms[lane.top], x);

const rand = (v: Record<string, number>): number => {
  v.rng = (Math.imul(v.rng, 1664525) + 1013904223) >>> 0;
  return v.rng >>> 8;
};
const live = (f: Fighter) => f.action !== "dead" && f.action !== "respawn" && f.stocks > 0;

/** Every vehicle in the stage's memory, for the renderer and the CPU. */
export function vehicles(v: Record<string, number>): { slot: number; state: number; kind: number; color: number; x: number; t: number; flash: number; dir: 1 | -1; y: number }[] {
  const out = [];
  for (let slot = 0; slot < SLOTS; slot++) {
    const s = `v${slot}`;
    if (!v[s]) continue;
    const lane = laneOf(slot);
    out.push({ slot, state: v[s], kind: v[`${s}kind`], color: v[`${s}color`], x: v[`${s}x`], t: v[`${s}t`], flash: v[`${s}flash`], dir: lane.dir, y: laneY(lane, v[`${s}x`]) });
  }
  return out;
}

function crash(v: Record<string, number>, slot: number, at: number): void {
  if (v[`v${slot}`] !== DRIVING) return;
  v[`v${slot}`] = CRASHING;
  v[`v${slot}t`] = at;
}

function explode(state: State, slot: number): void {
  const v = state.stageVars, s = `v${slot}`;
  const k = KINDS[v[`${s}kind`]], x = v[`${s}x`], y = laneY(laneOf(slot), x) - k.height / 2;
  v[s] = WRECK; v[`${s}t`] = state.frame;
  for (const f of state.fighters) {
    if (!live(f)) continue;
    const dx = f.x - x, dy = f.y - defOf(f).stats.height / 2 - y;
    if (dx * dx + dy * dy > (BLAST_R + k.half * 0.5) * (BLAST_R + k.half * 0.5)) continue;
    stageHit(state, f, { x, y, damage: 20, angle: dx >= 0 ? 55 : 125, base: 70, growth: 75, fx: "fire" });
  }
  // anything close by goes up too, a beat later
  for (let o = 0; o < SLOTS; o++) {
    if (o === slot || v[`v${o}`] !== DRIVING) continue;
    const ox = v[`v${o}x`], oy = laneY(laneOf(o), ox) - KINDS[v[`v${o}kind`]].height / 2;
    if ((ox - x) * (ox - x) + (oy - y) * (oy - y) < (BLAST_R + 120) * (BLAST_R + 120)) crash(v, o, state.frame - CRASH_FRAMES + 15);
  }
}

const script: StageScript = {
  init: () => {
    const v: Record<string, number> = { rng: 0, next0: 200, next1: 380, serial: 0 };
    for (let slot = 0; slot < SLOTS; slot++) Object.assign(v, { [`v${slot}`]: EMPTY, [`v${slot}kind`]: 0, [`v${slot}color`]: 0, [`v${slot}x`]: 0, [`v${slot}sp`]: 0, [`v${slot}hp`]: 0, [`v${slot}t`]: 0, [`v${slot}flash`]: -100, [`v${slot}n`]: 0 });
    return v;
  },

  place(state, _stage, i) {
    if (i < 2) return null;
    const v = state.stageVars, slot = Math.floor((i - 2) / KINDS.length), kind = (i - 2) % KINDS.length, s = `v${slot}`;
    const on = (v[s] === DRIVING || v[s] === CRASHING) && v[`${s}kind`] === kind;
    const x = v[`${s}x`];
    return on ? { dx: x, dy: laneY(laneOf(slot), x) } : { dx: 0, dy: 0, off: true };
  },

  step(state) {
    const v = state.stageVars, now = state.frame;
    if (!v.rng) v.rng = (state.seed ^ 0x9e3779b9) >>> 0 || 1;
    LANES.forEach((lane, li) => {
      // traffic coming in
      if (now >= v[`next${li}`]) {
        const from = lane.dir > 0 ? BLAST.left - ENTER : BLAST.right + ENTER;
        const free = lane.slots.find((s) => !v[`v${s}`]);
        const clear = lane.slots.every((s) => !v[`v${s}`] || Math.abs(v[`v${s}x`] - from) > 650);
        if (free !== undefined && clear) {
          const r = rand(v), kind = r % 10 < 5 ? 0 : r % 10 < 8 ? 1 : 2, k = KINDS[kind], s = `v${free}`;
          v[s] = DRIVING; v[`${s}kind`] = kind; v[`${s}color`] = (r >>> 4) % k.colors;
          v[`${s}x`] = from; v[`${s}sp`] = k.speed + ((r >>> 8) % 3); v[`${s}hp`] = k.hp; v[`${s}t`] = now; v[`${s}n`] = ++v.serial;
          v[`next${li}`] = now + 380 + (rand(v) % 520);
        } else v[`next${li}`] = now + 30;
      }
      for (const slot of lane.slots) {
        const s = `v${slot}`;
        if (!v[s]) continue;
        const k = KINDS[v[`${s}kind`]];
        if (v[s] === WRECK) { if (now - v[`${s}t`] >= WRECK_FRAMES) v[s] = EMPTY; continue; }
        if (v[s] === CRASHING) {
          v[`${s}sp`] *= 0.93;
          if (now - v[`${s}t`] >= CRASH_FRAMES) { explode(state, slot); continue; }
        } else {
          // keep behind whatever is ahead; drive into a crash and crash too
          for (const o of lane.slots) {
            if (o === slot || (v[`v${o}`] !== DRIVING && v[`v${o}`] !== CRASHING)) continue;
            const gap = (v[`v${o}x`] - v[`${s}x`]) * lane.dir - KINDS[v[`v${o}kind`]].half - k.half;
            if (gap < -k.half) continue;
            if (v[`v${o}`] === CRASHING && gap < 0) crash(v, slot, now);
            else if (gap < 60) v[`${s}sp`] = Math.min(v[`${s}sp`], v[`v${o}sp`]);
          }
        }
        v[`${s}x`] += v[`${s}sp`] * lane.dir;
        const x = v[`${s}x`];
        if ((x - (lane.dir > 0 ? BLAST.right + ENTER : BLAST.left - ENTER)) * lane.dir > 0) { v[s] = EMPTY; continue; }
        if (v[`${s}sp`] < 2) continue;
        // running people over
        const y = laneY(lane, x), roofI = platformIndex(slot, v[`${s}kind`]);
        for (const f of state.fighters) {
          if (!live(f) || (f.grounded && f.platform === roofI)) continue;
          const fw = defOf(f).stats.width / 2, fh = defOf(f).stats.height;
          if (Math.abs(f.x - x) > k.half + fw || f.y > y + 6 || f.y < y - k.height + 30 || f.y - fh > y) continue;
          const key = `${s}hit${f.slot}`;
          if (v[key] === v[`${s}n`]) continue;
          if (stageHit(state, f, { x: f.x, y: f.y - fh / 2, damage: k.hit, angle: lane.dir > 0 ? 40 : 140, base: 60, growth: 80, fx: "heavy" })) v[key] = v[`${s}n`];
        }
      }
    });
  },

  targets(state) {
    const v = state.stageVars, out: StageTarget[] = [];
    for (let slot = 0; slot < SLOTS; slot++) {
      if (v[`v${slot}`] !== DRIVING) continue;
      const k = KINDS[v[`v${slot}kind`]], x = v[`v${slot}x`], y = laneY(laneOf(slot), x) - k.height * 0.45;
      out.push({ id: `v${slot}`, x1: x - k.half * 0.7, y1: y, x2: x + k.half * 0.7, y2: y, r: k.height * 0.4 });
    }
    return out;
  },

  hit(state, _stage, id, _by, hb) {
    const v = state.stageVars, slot = Number(id.slice(1));
    if (!(slot >= 0 && slot < SLOTS)) throw new Error(`overpass: hit on unknown target ${id}`);
    if (v[`v${slot}`] !== DRIVING) return;
    v[`v${slot}hp`] -= hb.damage;
    v[`v${slot}flash`] = state.frame;
    if (v[`v${slot}hp`] <= 0) crash(v, slot, state.frame);
  },

  danger(state, x, y) {
    let d = 0;
    for (const veh of vehicles(state.stageVars)) {
      const k = KINDS[veh.kind];
      if (veh.state === CRASHING) {
        const dx = x - veh.x, dy = y - (veh.y - k.height / 2);
        if (dx * dx + dy * dy < (BLAST_R + 80) * (BLAST_R + 80)) d += 5;
        continue;
      }
      if (veh.state !== DRIVING) continue;
      const ahead = (x - veh.x) * veh.dir;
      // on its road, in its path
      if (Math.abs(y - veh.y) < 30 && ahead > -k.half - 30 && ahead < k.half + 450) d += 4;
      // riding it toward the edge of the screen
      if (Math.abs(x - veh.x) < k.half && y < veh.y - k.height * 0.5 && y > veh.y - k.height - 20 && veh.x * veh.dir > EDGE - 650) d += 4;
    }
    return d;
  },
};

const onRoad = (x: number, facing: 1 | -1) => ({ x, y: topAt(platforms[0], x), facing });
const onDeck = (x: number, facing: 1 | -1) => ({ x, y: topAt(platforms[1], x), facing });

export const overpass: Stage = {
  id: "overpass",
  name: "Overpass",
  platforms,
  ledges: [],
  blast: BLAST,
  camera: { left: BLAST.left + 250, right: BLAST.right - 250, top: BLAST.top + 150, bottom: BLAST.bottom - 220, minWidth: 900 },
  spawns: [onRoad(-450, 1), onRoad(450, -1), onDeck(-200, 1), onDeck(250, -1)],
  respawn: { x: 0, y: -760 },
  theme: "overpass",
  script,
};

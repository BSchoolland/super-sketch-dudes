import type { Fighter, Platform, Stage, State } from "../types";
import type { StageScript, StageTarget } from "../stage-script";
import { cosDeg, sinDeg } from "../fixed";
import { topAt } from "../ground";
import { stageHit } from "../hits";
import { stageFx } from "../fx";

/**
 * Sky Island, from Ben's drawing: a floating island held up by two propellers, a tree on top, a plane that flies
 * past. World coordinates come straight off the drawing (`w`: 1.1 units a pixel, the grass line at y 0).
 *
 * - The tree takes hits. Chopped, it falls away from whoever chopped it, flattening anyone underneath, and lies there
 *   as a log you can stand on until it crumbles and a sapling grows back. Standing, its canopy holds three branches.
 * - Every so often the plane crosses the sky. You can ride it; it doesn't stop at the edge of the screen.
 * - The propellers burn whoever touches them, and blow down on anyone under them.
 * - The ground over each of the two big roots cracks when it's hit; on the third hit the root snaps, drops out of
 *   the bottom of the island onto anyone below, and the island lurches. It grows back.
 */
const S = 1.1, CX = 737, CY = 975;
const w = (px: number, py: number): [number, number] => [(px - CX) * S, (py - CY) * S];

const TOP: [number, number][] = ([[205, 975], [295, 969], [475, 969], [625, 959], [805, 958], [925, 946], [1030, 942], [1105, 945], [1195, 959], [1225, 961], [1272, 954]] as const).map(([x, y]) => w(x, y));
const highest = (t: [number, number][]) => Math.min(...t.map((v) => v[1]));
const [LEFT, RIGHT] = [TOP[0][0], TOP[TOP.length - 1][0]];
const block = (x1: number, x2: number, y1: number, y2: number): Platform => {
  const [a, top] = w(x1, y1), [b, bottom] = w(x2, y2);
  return { x1: a, x2: b, y: top, solid: true, bottom };
};

/**
 * The tree: its foot on the grass (`base`), the top of its stump (`cut`, where the drawn tree stops and the island's
 * stump starts) and the stump's two edges there, the hinges it falls over. It comes to rest at `fallen` degrees,
 * on its canopy, `fallFrames` after the last blow; it bounces back `bounce` degrees as it lands.
 */
export const TREE = {
  base: w(690, 955), cut: w(696, 884)[1], edges: [w(649, 0)[0], w(742, 0)[0]] as const,
  fallen: 65, fallFrames: 84, bounce: 6, hp: 60, lies: 900, crumbles: 45, grows: 600,
};
/** The plane's top (its rest position is where it was drawn), how fast it flies and how often. */
export const PLANE = { x1: w(105, 240)[0], x2: w(330, 240)[0], y: w(105, 240)[1], dy: 118, speed: 7, every: 1500, first: 420 };
/** The propeller discs (burn) and the air they push down, under them. */
export const FANS = [{ x1: w(248, 0)[0], x2: w(470, 0)[0], y: w(0, 1385)[1] }, { x1: w(1140, 0)[0], x2: w(1360, 0)[0], y: w(0, 1380)[1] }];
/** The two big roots (their tips in the drawing) and how many hits the ground over them takes. */
export const ROOTS = [{ x: w(678, 0)[0], tip: w(0, 1190)[1] }, { x: w(907, 0)[0], tip: w(0, 1190)[1] }];
const ROOT_HITS = 3, ROOT_REGROW = 1200, ISLAND_BOTTOM = w(0, 1460)[1];

const groundTop: Platform = { x1: LEFT, x2: RIGHT, y: highest(TOP), top: TOP, solid: true, bottom: w(0, 1060)[1] };

/** How tall the drawn tree is above its stump: the higher a point, the more it bends. */
export const TREE_H = 520;
export interface Trig { sin(deg: number): number; cos(deg: number): number }
const fixedTrig: Trig = { sin: sinDeg, cos: cosDeg };

/**
 * Where a point of the drawn tree goes when it leans `lean` degrees (+ to the right) and is grown to `scale`. Standing,
 * it sways about the middle of the stump, more toward the top. Down (`down`), it turns nearly whole over the stump's
 * edge on the side it falls to, so the trunk swings up off the stump instead of through it, and its canopy squashes
 * onto the grass rather than going into it. The renderer draws with this.
 */
export function bendTree(x: number, y: number, lean: number, scale: number, down: boolean, trig: Trig = fixedTrig): [number, number] {
  const px = down ? TREE.edges[lean >= 0 ? 1 : 0] : (TREE.edges[0] + TREE.edges[1]) / 2, py = TREE.cut;
  const h = Math.max(0, py - y), k = Math.min(1, h / TREE_H);
  const ang = lean * (down ? 0.8 + 0.2 * k : k);
  const dx = (x - px) * scale, dy = (y - py) * scale;
  const nx = px + dx * trig.cos(ang) - dy * trig.sin(ang);
  let ny = py + dx * trig.sin(ang) + dy * trig.cos(ang);
  const floor = topAt(groundTop, nx) - 6;
  if (down && h > 40 && ny > floor) ny = floor - (ny - floor) * 0.15;
  return [nx, ny];
}

const platforms: Platform[] = [
  groundTop,
  block(325, 1205, 1060, 1135),
  block(420, 1150, 1135, 1235),
  block(515, 1090, 1235, 1335),
  block(620, 1000, 1335, 1460),
  // the standing tree's branches
  { x1: w(450, 0)[0], x2: w(630, 0)[0], y: w(0, 675)[1] },
  { x1: w(545, 0)[0], x2: w(845, 0)[0], y: w(0, 495)[1] },
  { x1: w(825, 0)[0], x2: w(975, 0)[0], y: w(0, 655)[1] },
  { x1: PLANE.x1, x2: PLANE.x2, y: PLANE.y },
];
const ISLAND = [0, 1, 2, 3, 4], BRANCHES = [5, 6, 7];
export const PLANE_I = 8;

const ground = platforms[0];
const BLAST = { left: LEFT - 750, right: RIGHT + 750, top: -1500, bottom: 850 };

/** Tree phases. */
const STANDING = 0, FALLING = 1, FALLEN = 2, CRUMBLING = 3, GROWING = 4;

/** Where the tree is in its life, as the renderer needs it: how far it leans (degrees, + falls right) and how big it is. */
export function treePose(v: Record<string, number>, frame: number): { lean: number; scale: number; fade: number } {
  const t = frame - v.treeT;
  switch (v.tree) {
    // slow to start, fast at the end
    case FALLING: { const k = Math.min(1, t / TREE.fallFrames); return { lean: v.treeDir * TREE.fallen * k * k * k, scale: 1, fade: 1 }; }
    // the landing bounces it back up a little
    case FALLEN: { const b = t < 24 ? sinDeg((t * 180) / 24) * (1 - t / 24) * TREE.bounce : 0; return { lean: v.treeDir * (TREE.fallen - b), scale: 1, fade: 1 }; }
    case CRUMBLING: return { lean: v.treeDir * TREE.fallen, scale: 1, fade: 1 - t / TREE.crumbles };
    case GROWING: return { lean: 0, scale: 0.08 + 0.92 * Math.min(1, t / TREE.grows), fade: 1 };
    default: return { lean: 0, scale: 1, fade: 1 };
  }
}

/** The plane's offset from where it was drawn, or null between passes. */
export function planeAt(frame: number): { dx: number; dy: number } | null {
  if (frame < PLANE.first) return null;
  const t = (frame - PLANE.first) % PLANE.every;
  const dx0 = BLAST.left - 250 - PLANE.x2, dx1 = BLAST.right + 250 - PLANE.x1;
  const dx = dx0 + PLANE.speed * t;
  if (dx > dx1) return null;
  return { dx, dy: PLANE.dy + sinDeg(frame * 3) * 6 };
}

/** How far down the island is jolted, `t` frames after a root snaps. */
export function lurch(t: number): number {
  return t >= 0 && t < 40 ? (sinDeg(t * 18) * (40 - t) * 16) / 40 : 0;
}

/** The capsule of the falling tree at `lean` degrees: trunk top to canopy, where it does damage. */
function treeSweep(lean: number): { x1: number; y1: number; x2: number; y2: number; r: number } {
  const [bx, by] = TREE.base;
  return { x1: bx + sinDeg(lean) * 200, y1: by - cosDeg(lean) * 200, x2: bx + sinDeg(lean) * 470, y2: by - cosDeg(lean) * 470, r: 120 };
}

function near(f: Fighter, c: { x1: number; y1: number; x2: number; y2: number; r: number }): boolean {
  // the fighter's middle against the capsule's segment
  const px = f.x, py = f.y - 50;
  const dx = c.x2 - c.x1, dy = c.y2 - c.y1;
  const len2 = dx * dx + dy * dy;
  const k = len2 ? Math.max(0, Math.min(1, ((px - c.x1) * dx + (py - c.y1) * dy) / len2)) : 0;
  const ex = c.x1 + dx * k - px, ey = c.y1 + dy * k - py;
  return ex * ex + ey * ey <= (c.r + 40) * (c.r + 40);
}

const live = (f: Fighter) => f.action !== "dead" && f.action !== "respawn" && f.stocks > 0;

/** Where the felled canopy meets the grass: the middle of the landing blast. */
export function landingAt(dir: number): { x: number; y: number } {
  const x = TREE.base[0] + dir * 400;
  return { x, y: topAt(groundTop, x) };
}

/** The tree hits the ground: a shake, dust, and a blast that throws whoever is under the canopy up and away. */
function landing(state: State): void {
  const v = state.stageVars, at = landingAt(v.treeDir);
  stageFx(state, "shake", at.x, at.y, 0, undefined, 0.9);
  for (const dx of [-160, -60, 60, 160]) stageFx(state, "smoke", at.x + dx * v.treeDir, at.y - 10, 7);
  for (const f of state.fighters) {
    if (!live(f) || Math.abs(f.x - at.x) > 260 || f.y < at.y - 260 || f.y > at.y + 20 || v[`felled${f.slot}`] === v.treeT) continue;
    stageHit(state, f, { x: f.x, y: f.y - 40, damage: 12, angle: f.x >= at.x ? 70 : 110, base: 70, growth: 60, fx: "heavy" });
  }
}

const script: StageScript = {
  init: () => ({
    tree: STANDING, treeT: 0, treeHp: TREE.hp, treeDir: 1, treeStruck: -100, treeCut: -1,
    root0: 0, root0Hits: 0, root0Y: 0, root0Vy: 0, root0T: 0,
    root1: 0, root1Hits: 0, root1Y: 0, root1Vy: 0, root1T: 0,
    lurchT: -100,
  }),

  place(state, _stage, i) {
    const v = state.stageVars;
    if (ISLAND.includes(i)) return { dx: 0, dy: lurch(state.frame - v.lurchT) };
    if (BRANCHES.includes(i)) return { dx: 0, dy: 0, off: v.tree !== STANDING };
    if (i === PLANE_I) { const at = planeAt(state.frame); return at ?? { dx: 0, dy: 0, off: true }; }
    return null;
  },

  step(state, stage) {
    const v = state.stageVars, now = state.frame;
    // the tree's life
    const t = now - v.treeT;
    if (v.tree === FALLING) {
      const { lean } = treePose(v, now);
      if (Math.abs(lean) > 12) for (const f of state.fighters) {
        const key = `felled${f.slot}`;
        if (!live(f) || v[key] === v.treeT || !near(f, treeSweep(lean))) continue;
        if (stageHit(state, f, { x: f.x, y: f.y - 50, damage: 16, angle: v.treeDir > 0 ? 40 : 140, base: 55, growth: 80, fx: "heavy" })) v[key] = v.treeT;
      }
      // the landing first: it skips whoever the falling tree already hit, by the fall's start
      if (t >= TREE.fallFrames) { landing(state); v.tree = FALLEN; v.treeT = now; }
    } else if (v.tree === FALLEN && t >= TREE.lies) { v.tree = CRUMBLING; v.treeT = now; }
    else if (v.tree === CRUMBLING && t >= TREE.crumbles) { v.tree = GROWING; v.treeT = now; }
    else if (v.tree === GROWING && t >= TREE.grows) { v.tree = STANDING; v.treeT = now; v.treeHp = TREE.hp; }

    // the propellers: hot to touch, and the air under them pushes down
    FANS.forEach((fan, k) => {
      for (const f of state.fighters) {
        if (!live(f)) continue;
        if (!f.grounded && f.x >= fan.x1 && f.x <= fan.x2 && f.y > fan.y + 20 && f.vy < 16) f.vy += 0.45;
        const key = `burn${k}:${f.slot}`;
        if (now - (v[key] ?? -1000) < 40) continue;
        if (f.x < fan.x1 - 20 || f.x > fan.x2 + 20 || f.y < fan.y - 30 || f.y - 110 > fan.y + 30) continue;
        if (stageHit(state, f, { x: f.x, y: fan.y, damage: 9, angle: k ? 65 : 115, base: 70, growth: 45, fx: "fire" })) v[key] = now;
      }
    });

    // the roots: a snapped one falls out of the bottom of the island, spiking whoever it lands on
    ROOTS.forEach((root, k) => {
      const r = `root${k}`;
      if (v[r] === 1) {
        v[`${r}Vy`] = Math.min(22, v[`${r}Vy`] + 0.6);
        v[`${r}Y`] += v[`${r}Vy`];
        const y = v[`${r}Y`];
        if (y > ISLAND_BOTTOM - 40) for (const f of state.fighters) {
          const key = `${r}Hit${f.slot}`;
          if (!live(f) || v[key] === v[`${r}T`] || Math.abs(f.x - root.x) > 50 || f.y < y || f.y - 110 > y + 70) continue;
          if (stageHit(state, f, { x: root.x, y: y + 60, damage: 12, angle: 270, base: 45, growth: 55, fx: "heavy" })) v[key] = v[`${r}T`];
        }
        if (y > stage.blast.bottom) { v[r] = 2; v[`${r}T`] = now; }
      } else if (v[r] === 2 && now - v[`${r}T`] >= ROOT_REGROW) { v[r] = 0; v[`${r}Hits`] = 0; }
    });
  },

  targets(state) {
    const v = state.stageVars, out: StageTarget[] = [];
    if (v.tree === STANDING) {
      const [bx, by] = TREE.base;
      out.push({ id: "tree", x1: bx, y1: by - 40, x2: bx, y2: by - 230, r: 45 });
    }
    ROOTS.forEach((root, k) => {
      if (v[`root${k}`] !== 0) return;
      const y = topAt(ground, root.x) + lurch(state.frame - v.lurchT);
      out.push({ id: `root${k}`, x1: root.x - 30, y1: y - 6, x2: root.x + 30, y2: y - 6, r: 22 });
    });
    return out;
  },

  hit(state, _stage, id, by, hb, facing) {
    const v = state.stageVars, now = state.frame;
    if (id === "tree") {
      // a second blow in the frame it came down lands on nothing
      if (v.tree !== STANDING) return;
      v.treeHp -= hb.damage;
      v.treeStruck = now;
      // the cut is on the side the blows come from; the tree goes over the other way
      v.treeCut = by.x < TREE.base[0] ? -1 : by.x > TREE.base[0] ? 1 : -facing;
      if (v.treeHp <= 0) { v.tree = FALLING; v.treeT = now; v.treeDir = -v.treeCut; }
      return;
    }
    const k = id === "root0" ? 0 : id === "root1" ? 1 : -1;
    if (k < 0) throw new Error(`skyisland: hit on unknown target ${id}`);
    const r = `root${k}`;
    if (v[r] !== 0) return;
    v[`${r}Hits`]++;
    if (v[`${r}Hits`] >= ROOT_HITS) { v[r] = 1; v[`${r}Y`] = ROOTS[k].tip; v[`${r}Vy`] = 0; v[`${r}T`] = now; v.lurchT = now; }
  },
};

/** Where staying put is about to hurt, for the CPU: 0 safe, higher worse. */
export function skyDanger(state: State, x: number, y: number): number {
  const v = state.stageVars;
  let d = 0;
  if (v.tree === FALLING || (v.tree === STANDING && v.treeHp <= 12 && state.frame - v.treeStruck < 30)) {
    const side = v.tree === FALLING ? v.treeDir : 0;
    const [bx] = TREE.base;
    const inPath = side ? (side > 0 ? x > bx + 40 && x < bx + 620 : x < bx - 40 && x > bx - 620) : Math.abs(x - bx) < 620 && Math.abs(x - bx) > 40;
    if (inPath && y > -650) d += 3;
  }
  for (const fan of FANS) {
    if (x > fan.x1 - 60 && x < fan.x2 + 60 && y > fan.y - 150 && y < fan.y + 120) d += 2;
    if (x > fan.x1 && x < fan.x2 && y > fan.y) d += 1;
  }
  const plane = planeAt(state.frame);
  if (plane && y < PLANE.y + plane.dy + 10 && y > PLANE.y + plane.dy - 10 && x > PLANE.x1 + plane.dx - 10 && x < PLANE.x2 + plane.dx + 10 && Math.abs(x) > RIGHT - 120) d += 4;
  ROOTS.forEach((root, k) => { if (v[`root${k}`] === 1 && Math.abs(x - root.x) < 80 && y > v[`root${k}Y`]) d += 3; });
  return d;
}

const spawnAt = (x: number, facing: 1 | -1) => ({ x, y: topAt(ground, x), facing });

export const skyIsland: Stage = {
  id: "skyisland",
  name: "Sky Island",
  platforms,
  ledges: [
    { x: LEFT, y: topAt(ground, LEFT), side: -1, platform: 0 },
    { x: RIGHT, y: topAt(ground, RIGHT), side: 1, platform: 0 },
  ],
  blast: BLAST,
  camera: { left: BLAST.left + 200, right: BLAST.right - 200, top: BLAST.top + 150, bottom: BLAST.bottom - 150, minWidth: 1900 },
  spawns: [spawnAt(-400, 1), spawnAt(400, -1), spawnAt(-230, 1), spawnAt(240, -1)],
  respawn: { x: 0, y: -720 },
  theme: "skyisland",
  script: { ...script, danger: skyDanger },
};

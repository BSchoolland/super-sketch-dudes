import { createMatch, step } from "../../../shared/sim";
import { B, EMPTY_INPUT, cloneInput, type InputFrame } from "../../../shared/input";
import type { FighterDef, GameEvent, Move, State } from "../../../shared/types";
import { roster } from "../../../shared/fighters/index";
import { currentMove, setAction, startMove } from "../../../shared/fighter";
import { hitboxWorld } from "../../../shared/hits";
import { profileOf } from "../../../shared/cpu-profile";
import { C } from "../../../shared/config";

export type Dir = "n" | "f" | "u" | "d";
type Kind = "attack" | "smash" | "air" | "special" | "taunt";
/** One button on the detail screen: which kind of move, and the directions the fighter has it in. */
export interface DemoMove { name: string; kind: Kind; dirs: Dir[] }
/**
 * One showing of a move: a direction, with one of the fighter's bars filled first (null: as it
 * starts), and for a special that charges, tapped instead of held.
 */
export interface Rep { dir: Dir; bar: string | null; tap: boolean }

/** A spring pad's throw: on `frame`, up at `vy`, carried `dx` across in `frames`, `rise` at its top. */
export interface Launch { frame: number; frames: number; dx: number; vy: number; rise: number }
/**
 * What the dummy does in a showing. It starts at `x`, and: stands there; is thrown off a spring pad
 * there to meet a strike up in the air; walks in from there on `at` (into a trap); or, on `at`, does
 * its own `move` (into a counter or a reflector).
 */
export type Scene =
  | { kind: "stand"; x: number }
  | { kind: "spring"; x: number; launch: Launch }
  | { kind: "walk"; x: number; at: number }
  | { kind: "attack"; x: number; move: string; at: number };
/** A showing worked out: the rep, what the dummy does, and the frame it's first hit (null: nothing found that hits it). */
export interface Showing { rep: Rep; scene: Scene; hitAt: number | null }

const PRESS_AT = 42, MAX_FRAMES = 480;
/** How long after the move a hit may still come (a shot on its way) for a scene to count. */
const HIT_BY = 90;
/** How long a showing runs on after its hit (the dummy's flight), and after the move with no hit. */
const AFTER_HIT = 75, AFTER_MOVE = 30;
/** How long a demo holds a special that charges or keeps going while held. */
const HOLD_FRAMES = 100;
/** How long a demo holds attack for a smash: past the keyboard's tilt, into a little charge. */
const SMASH_FRAMES = C.SMASH_HOLD + 16;
/** Where the fighter starts, facing right. */
export const YOU_X = -200;
/** Where the dummy waits while the move is played unseen: far off, but there for anything that aims. */
const AWAY_X = 480;
/** A strike this little above the floor is met by the dummy standing; higher, it's sprung up to meet it. */
const STANDING_REACH = 40;
/** The highest the spring throws the dummy. */
const MAX_RISE = 600;
/** How far beyond the strike, away from the fighter, the spring pad sits. */
const PAD_OUT = 260;
/** The lowest top of a throw: one that comes down onto a strike near the floor still arcs. */
const MIN_ARC = 160;
/** The floor's edges (Proving Ground), less a margin for the pad. */
const FLOOR_EDGE = 520;
/** How far out from a trap the dummy starts its walk into it. */
const WALK_IN = 150;
/** Stick for the dummy's walk: past walking, short of a run. */
const WALK_STICK = 60;
/** Candidate spots closer than this are one spot. */
const BUCKET = 16;
/** The most spots tried for a showing before falling back to the dummy attacking. */
const MAX_TRIES = 12;
/** The dummy's moves tried against a counter or reflector, the most readable first. */
const DUMMY_MOVES = ["dashAttack", "ftilt", "jab1", "jab", "fsmash", "nspecial", "sspecial"];
const STICK: Record<Dir, [number, number]> = { n: [0, 0], f: [100, 0], u: [0, -100], d: [0, 100] };
/**
 * How a rep gets the fighter going: from the ground; a short hop (nair, fair); a full hop (uair, up
 * special: a recovery shows best from the air); or a full hop drifting forward (dair).
 */
type Approach = "ground" | "shortHop" | "fullHop" | "overhead";
/**
 * Something of the move's that hurts, on one frame of the showing played unseen: where (a hitbox's far
 * end, a shot's middle), whether it's a shot and one sitting still, and where the fighter was. `armed`
 * false: a shot sitting still that doesn't hurt yet (a mine that goes off when someone comes near).
 */
interface Strike { frame: number; x: number; y: number; shot: boolean; still: boolean; armed: boolean; youX: number }

const MOVE_ID: Record<Kind, Partial<Record<Dir, string>>> = {
  attack: { n: "jab", f: "ftilt", u: "utilt", d: "dtilt" },
  smash: { f: "fsmash", u: "usmash", d: "dsmash" },
  air: { n: "nair", f: "fair", u: "uair", d: "dair" },
  special: { n: "nspecial", f: "sspecial", u: "uspecial", d: "dspecial" },
  taunt: { n: "taunt" },
};
const buttonOf = (kind: Kind): number => (kind === "special" ? B.SPECIAL : kind === "taunt" ? B.TAUNT : B.ATTACK);
const DIRS: Dir[] = ["n", "f", "u", "d"];
const SPECIAL_NAME: Record<Dir, string> = { n: "SPECIAL", f: "SIDE+SPECIAL", u: "UP+SPECIAL", d: "DOWN+SPECIAL" };
const harmful = (hb: { damage: number; grab?: boolean }): boolean => hb.damage > 0 || !!hb.grab;

/** Every move the fighter actually has, as detail-screen buttons: its tilts, its smashes, its aerials, each special, its taunt. */
export function demoMoves(def: FighterDef): DemoMove[] {
  const has = (kind: Kind) => DIRS.filter((d) => { const id = MOVE_ID[kind][d]; return id && def.moves[id]; });
  const out: DemoMove[] = [];
  if (has("attack").length) out.push({ name: "ATTACK", kind: "attack", dirs: has("attack") });
  if (has("smash").length) out.push({ name: "SMASH", kind: "smash", dirs: has("smash") });
  if (has("air").length) out.push({ name: "AIR", kind: "air", dirs: has("air") });
  for (const d of has("special")) out.push({ name: SPECIAL_NAME[d], kind: "special", dirs: [d] });
  if (has("taunt").length) out.push({ name: "TAUNT", kind: "taunt", dirs: ["n"] });
  return out;
}

/** A special the fighter keeps doing, or charges, while the button is held. */
export function holds(fighter: string, move: DemoMove, dir: Dir): boolean {
  const id = MOVE_ID[move.kind][dir];
  return move.kind === "special" && !!profileOf(roster[fighter]).specials[id as keyof ReturnType<typeof profileOf>["specials"]]?.held;
}

/** Worked-out showings, per fighter def (a re-generated fighter is a new def), by dummy, move and rep. */
const cache = new WeakMap<FighterDef, Map<string, Showing>>();
const cacheKey = (dummy: string | null, move: DemoMove, rep: Rep): string => `${dummy}|${move.kind}|${rep.dir}|${rep.bar}|${rep.tap}`;

/** The showing of `rep`, if it's been worked out. */
export function staged(fighter: string, dummy: string | null, move: DemoMove, rep: Rep): Showing | undefined {
  return cache.get(roster[fighter])?.get(cacheKey(dummy, move, rep));
}

/**
 * Works out what the dummy does for one showing, yielding after every frame simulated: the move is
 * played unseen with the dummy far off, every spot something of it hurts is a candidate (the
 * furthest from the fighter first, so a shot shows its reach), and each is played for real until one
 * hits. A trap is walked into; a counter, or a move nothing else hits, is met by the dummy attacking.
 */
export function* stage(fighter: string, dummy: string | null, move: DemoMove, rep: Rep): Generator<void, Showing> {
  const known = staged(fighter, dummy, move, rep);
  if (known) return known;
  const found = yield* search(fighter, dummy, move, rep);
  const def = roster[fighter];
  if (!cache.has(def)) cache.set(def, new Map());
  cache.get(def)!.set(cacheKey(dummy, move, rep), found);
  return found;
}

/** The dummy standing a step away: before a showing's worked out, and for a move nothing hits it with. */
export function restScene(fighter: string, dummy: string | null): Scene {
  return { kind: "stand", x: YOU_X + (roster[fighter].stats.width + roster[dummy ?? fighter].stats.width) / 2 + 60 };
}

/** Where the dummy stands for a taunt: across the floor, the one it's aimed at. */
const TAUNTED_X = 160;

function* search(fighter: string, dummy: string | null, move: DemoMove, rep: Rep): Generator<void, Showing> {
  const idle = restScene(fighter, dummy);
  if (move.kind === "taunt") return { rep, scene: { kind: "stand", x: TAUNTED_X }, hitAt: null };
  if (!dummy) return { rep, scene: idle, hitAt: null };
  const ghost = new DemoRun(fighter, dummy, move, rep, { kind: "stand", x: AWAY_X }, null, true);
  while (!ghost.done) { ghost.tick(); yield; }
  const tryScene = function* (scene: Scene): Generator<void, number | null> {
    const run = new DemoRun(fighter, dummy, move, rep, scene, null, true);
    while (!run.done && run.hitAt === null) { run.tick(); yield; }
    return run.hitAt;
  };
  const mv = ghost.moveId ? roster[fighter].moves[ghost.moveId] : undefined;
  const scenes = [...(mv?.counter ? [] : placements(fighter, dummy, ghost.strikes).slice(0, MAX_TRIES)), ...(ghost.moveAt === null ? [] : attacks(fighter, dummy, ghost.moveAt, mv, ghost.strikes.length > 0))];
  for (const scene of scenes) {
    const hitAt = yield* tryScene(scene);
    if (hitAt !== null) return { rep, scene, hitAt };
  }
  return { rep, scene: idle, hitAt: null };
}

/** Where the dummy can be put to meet each strike: walked into a trap, standing in its way, or sprung up to it; best first. */
function placements(fighter: string, dummy: string, strikes: Strike[]): Scene[] {
  const them = roster[dummy].stats, clear = (roster[fighter].stats.width + them.width) / 2;
  const seen = new Map<string, { scene: Scene; order: number }>();
  const add = (key: string, scene: Scene, order: number) => { if (!seen.has(key)) seen.set(key, { scene, order }); };
  for (const s of strikes) {
    const side = Math.sign(s.x - s.youX) || 1;
    const x = s.shot ? s.x : s.x + side * them.width * 0.3;
    const rise = Math.min(MAX_RISE, Math.max(0, -(s.y + them.height / 2)));
    const reach = Math.hypot(x - YOU_X, rise);
    const bx = Math.round(x / BUCKET);
    if (s.still && rise < STANDING_REACH) {
      const from = x + (x >= YOU_X ? 1 : -1) * WALK_IN;
      if (Math.abs(from) <= FLOOR_EDGE) add(`walk:${bx}`, { kind: "walk", x: from, at: s.frame }, (s.armed ? 2e6 : 0) + reach);
    }
    if (!s.armed) continue;
    if (rise < STANDING_REACH && Math.abs(x - YOU_X) >= clear && Math.abs(x) <= FLOOR_EDGE) { add(`stand:${bx}`, { kind: "stand", x }, 1e6 + reach); continue; }
    // the pad out past the strike, away from the fighter (and on the floor, and clear of the fighter)
    let padX = Math.max(-FLOOR_EDGE, Math.min(FLOOR_EDGE, x + side * PAD_OUT));
    if (Math.abs(padX - YOU_X) < clear + PAD_OUT / 2) padX = YOU_X - side * (clear + PAD_OUT);
    const arc = springArc(dummy, rise);
    if (s.frame < arc.frames) continue;
    add(`spring:${bx}:${Math.round(rise / BUCKET)}`, { kind: "spring", x: padX, launch: { frame: s.frame - arc.frames, frames: arc.frames, dx: x - padX, vy: arc.vy, rise: arc.top } }, reach);
  }
  return [...seen.values()].sort((a, b) => b.order - a.order).map((c) => c.scene);
}

/**
 * The dummy doing one of its own moves into the fighter's, timed to land in the counter window (or
 * the move's active frames), from a few distances. `hurts`: the move strikes at all; one that neither
 * strikes, counters nor reflects (a buff, a stance) gets none.
 */
function attacks(fighter: string, dummy: string, moveAt: number, mv: Move | undefined, hurts: boolean): Scene[] {
  if (!mv || (!mv.counter && !mv.reflect && !hurts)) return [];
  const active = mv.hitboxes.filter(harmful);
  const [w0, w1] = mv.counter?.frames ?? (active.length ? [Math.min(...active.map((h) => h.frames[0])), Math.max(...active.map((h) => h.frames[1]))] : [0, mv.total]);
  const them = roster[dummy], clear = (roster[fighter].stats.width + them.stats.width) / 2;
  const out: Scene[] = [];
  for (const id of DUMMY_MOVES) {
    const dm = them.moves[id];
    if (!dm) continue;
    const hb = dm.hitboxes.filter(harmful);
    const lands = hb.length ? Math.min(...hb.map((h) => h.frames[0])) : 15;
    for (let gap = clear + 10; gap <= clear + 190; gap += 30) {
      for (const off of [0, -6, 6, -14, -24]) {
        const at = moveAt + Math.round((w0 + w1) / 2) - lands + off;
        if (at >= 0) out.push({ kind: "attack", x: YOU_X + gap, move: id, at });
      }
    }
  }
  return out;
}

/**
 * Every showing of `move` worth watching, worked out: each direction pressed plainly, and before or
 * after it the variations that make it do something else (another move, other shots, clearly more
 * hurt): a tap of a special that's normally held, and the move with each of the fighter's bars full.
 * Yields after every frame simulated, so it can be spread over a few.
 */
export function* showings(fighter: string, dummy: string | null, move: DemoMove): Generator<void, Showing[]> {
  const bars = roster[fighter].bars ?? {};
  const out: Showing[] = [];
  for (const dir of move.dirs) {
    const plain = yield* stage(fighter, dummy, move, { dir, bar: null, tap: false });
    const tap = holds(fighter, move, dir);
    const full = Object.keys(bars).filter((k) => (bars[k].start ?? 0) < bars[k].max);
    if (!tap && !full.length) { out.push(plain); continue; }
    const base = yield* rehearse(fighter, dummy, move, plain);
    const worth = function* (rep: Rep): Generator<void, Showing | null> {
      const other = yield* stage(fighter, dummy, move, rep);
      const o = yield* rehearse(fighter, dummy, move, other);
      return o.barShown && differs(base, o) ? other : null;
    };
    const tapped = tap ? yield* worth({ dir, bar: null, tap: true }) : null;
    if (tapped) out.push(tapped);
    out.push(plain);
    for (const k of full) {
      const filled = yield* worth({ dir, bar: k, tap: false });
      if (filled) out.push(filled);
    }
  }
  return out;
}

/** What a showing came to: the moves it went through, its hits on the dummy, what it fired. */
interface Outcome { moves: string; shots: string; hits: number; damage: number; kb: number; barShown: boolean }

/** Plays one showing out, unseen. */
function* rehearse(fighter: string, dummy: string | null, move: DemoMove, showing: Showing): Generator<void, Outcome> {
  const run = new DemoRun(fighter, dummy, move, showing.rep, showing.scene, showing.hitAt);
  const bar = showing.rep.bar ? roster[fighter].bars![showing.rep.bar] : null;
  const moves: string[] = [], shots: string[] = [];
  let hits = 0, damage = 0, kb = 0, barShown = !bar?.show;
  while (!run.done) {
    for (const e of run.tick()) {
      if (e.t === "move" && e.slot === 0) moves.push(e.move);
      else if (e.t === "projectile" && e.slot === 0) shots.push(e.kind);
      else if (e.t === "hit" && e.attacker === 0 && e.victim === 1) { hits++; damage += e.damage; kb = Math.max(kb, e.kb); }
    }
    if (!barShown) barShown = bar!.show!(run.state.fighters[0]);
    yield;
  }
  return { moves: moves.join(","), shots: shots.join(","), hits, damage, kb, barShown };
}

function differs(a: Outcome, b: Outcome): boolean {
  const far = (p: number, q: number) => Math.abs(p - q) >= Math.max(2, 0.2 * Math.max(p, q));
  return a.moves !== b.moves || a.shots !== b.shots || a.hits !== b.hits || far(a.damage, b.damage) || far(a.kb, b.kb);
}

/**
 * One showing of a move as a little match: the fighter against the practice dummy (who does only
 * what its scene says), the real sim, from a fresh start until the move has played out, the dummy's
 * been hit and had a moment to fly, and the fighter's settled. With no move, the two just stand there.
 * `due`: the frame the dummy's hit comes, when it's known, to wait for it. `unseen`: worked out, not
 * watched; it notes every strike, and doesn't wait on the fighter settling.
 */
export class DemoRun {
  readonly state: State;
  private inputs: InputFrame[];
  private _frame = 0;
  private pressed = false;
  /** Frames left to keep holding the button: a special that charges or keeps firing while held, a smash. */
  private hold = 0;
  /** The dummy is in its throw, carried across until it's hit. */
  private flying = false;
  /** The frame the fighter's move started, and the frame it ended (back out of its attack). */
  moveAt: number | null = null;
  private moveEnd: number | null = null;
  /** The move the fighter started (a full bar can make it another). */
  moveId: string | null = null;
  /** The frame the dummy was first hit by the fighter. */
  hitAt: number | null = null;
  /** Unseen: everything of the move's that hurt, frame by frame. */
  readonly strikes: Strike[] = [];

  constructor(private fighter: string, private dummy: string | null, readonly move: DemoMove | null, readonly rep: Rep | null, readonly scene: Scene, private due: number | null, private unseen = false) {
    const players = [{ fighter, cpu: 0 }, ...(dummy ? [{ fighter: dummy, cpu: 0 }] : [])];
    this.state = createMatch({ stage: "proving", players, rules: { stocks: 99, time: 0 }, seed: 1 });
    const [you, them] = this.state.fighters;
    you.x = YOU_X; you.facing = 1;
    if (rep?.bar) you.bars[rep.bar] = roster[fighter].bars![rep.bar].max;
    this.inputs = this.state.fighters.map(() => cloneInput(EMPTY_INPUT));
    if (them) { them.x = scene.x; them.facing = scene.x >= YOU_X ? -1 : 1; them.percent = 40; }
  }

  /** Frames into the showing. */
  get frame(): number {
    return this._frame;
  }

  get dir(): Dir {
    return this.rep?.dir ?? "n";
  }

  /** Started from a jump: aerials, and up specials (a recovery shows best from the air). */
  get jumps(): boolean {
    return !!this.move && (this.move.kind === "air" || (this.move.kind === "special" && this.dir === "u"));
  }

  private get approach(): Approach {
    if (!this.jumps) return "ground";
    if (this.dir === "d" && this.move!.kind === "air") return "overhead";
    return this.dir === "u" ? "fullHop" : "shortHop";
  }

  /** Held for the showing: a special that charges, unless this is its tap. */
  private get held(): boolean {
    return !!this.move && holds(this.fighter, this.move, this.dir) && !this.rep?.tap;
  }

  /** The move has played out, any hit has had its moment, and (watched) the fighter's settled. Never, with no move. */
  get done(): boolean {
    if (!this.move) return false;
    if (this._frame > MAX_FRAMES) return true;
    if (this.moveEnd === null) return false;
    if (this.unseen) return this._frame > this.moveEnd + HIT_BY;
    const you = this.state.fighters[0];
    const settled = you.grounded && (you.action === "idle" || you.action === "walk");
    const hit = this.hitAt ?? this.due;
    return settled && this._frame >= Math.max(this.moveEnd + AFTER_MOVE, hit === null ? 0 : hit + AFTER_HIT);
  }

  /** The leftmost and rightmost the dummy goes (for the camera). */
  get span(): [number, number] {
    const s = this.scene, to = s.kind === "spring" ? s.x + s.launch.dx : s.kind === "walk" ? YOU_X : s.x;
    return [Math.min(YOU_X, s.x, to), Math.max(YOU_X, s.x, to)];
  }

  /** Notes what of the fighter's hurts this frame: its active hitboxes' far ends, and its live shots. */
  private noteStrikes(): void {
    const you = this.state.fighters[0];
    const at = (x: number, y: number, shot: boolean, still = false, armed = true) => this.strikes.push({ frame: this._frame, x, y, shot, still, armed, youX: you.x });
    const mv = you.action === "attack" ? currentMove(you) : null;
    // a hitbox's far end from the fighter's middle: where something standing clear of it gets hit
    const midY = you.y - roster[this.fighter].stats.height / 2;
    for (const hb of mv?.hitboxes ?? []) {
      if (you.frame < hb.frames[0] || you.frame > hb.frames[1] || !harmful(hb)) continue;
      const c = hitboxWorld(you, hb);
      if (Math.hypot(c.x1 - you.x, c.y1 - midY) >= Math.hypot(c.x2 - you.x, c.y2 - midY)) at(c.x1, c.y1, false);
      else at(c.x2, c.y2, false);
    }
    for (const p of this.state.projectiles) {
      if (p.dead || p.owner !== 0) continue;
      const still = Math.hypot(p.vx, p.vy) < 0.5;
      if (p.age >= p.hb.frames[0] && p.age <= p.hb.frames[1] && harmful(p.hb)) at(p.x, p.y, true, still);
      else if (still) at(p.x, p.y, true, true, false);
    }
  }

  /** One frame of the showing; the events it raised. */
  tick(): GameEvent[] {
    const [you, them] = this.state.fighters;
    const input = cloneInput(EMPTY_INPUT);
    const m = this.move;
    const press = () => {
      // pressed the way a keyboard does: a direction and a tap of attack is the tilt, holding it the smash
      [input.x, input.y] = STICK[this.dir];
      input.b = B.DIGITAL | buttonOf(m!.kind);
      this.pressed = true;
      if (this.held) this.hold = HOLD_FRAMES;
      if (m!.kind === "smash") this.hold = SMASH_FRAMES;
    };
    if (m && this.pressed && this.hold > 0) {
      this.hold--;
      [input.x, input.y] = STICK[this.dir];
      input.b = B.DIGITAL | buttonOf(m.kind);
    }
    if (m && !this.pressed) {
      const approach = this.approach;
      const jumpAt = PRESS_AT - 8;
      if (approach === "ground" && this._frame === PRESS_AT) press();
      if (approach !== "ground") {
        // a one-frame jump is a short hop; holding it through the squat, a full one
        if (this._frame === jumpAt || (approach !== "shortHop" && this._frame > jumpAt && this._frame < jumpAt + 8)) input.b = B.JUMP;
        // dair: drifting forward, to come down on whatever is ahead
        if (approach === "overhead" && this._frame >= jumpAt) { input.x = 100; input.b |= B.DIGITAL; }
        // at the top of the jump
        if (this._frame > jumpAt + 3 && !you.grounded && you.vy >= 0) press();
      }
    }
    this.inputs[0] = input;
    if (them) this.inputs[1] = this.dummyInput(them);
    this.state.events.length = 0;
    step(this.state, this.inputs);
    for (const e of this.state.events) {
      if (e.t === "move" && e.slot === 0 && this.pressed && this.moveAt === null) { this.moveAt = this._frame; this.moveId = e.move; }
      if (e.t === "hit" && e.attacker === 0 && e.victim === 1 && this.hitAt === null) { this.hitAt = this._frame; this.flying = false; }
    }
    if (this.moveAt !== null && this.moveEnd === null && you.action !== "attack") this.moveEnd = this._frame;
    this.state.ended = false;
    this._frame++;
    if (this.unseen && this.pressed && (this.moveEnd === null || this._frame <= this.moveEnd + HIT_BY)) this.noteStrikes();
    return this.state.events;
  }

  /** The dummy's part this frame: thrown and carried, walking in, or starting its move. */
  private dummyInput(them: State["fighters"][number]): InputFrame {
    const input = cloneInput(EMPTY_INPUT), s = this.scene, t = this._frame;
    if (s.kind === "spring") {
      const l = s.launch;
      if (t === l.frame) { them.grounded = false; them.platform = -1; setAction(them, "air"); them.vy = -l.vy; this.flying = true; }
      // carried across at an even pace (the sim would drag it to a stop) until it meets the strike or is hit
      if (this.flying && t >= l.frame && t <= l.frame + l.frames) { them.x = s.x + (l.dx * (t - l.frame)) / l.frames; them.vx = 0; }
    }
    if (s.kind === "walk" && t >= s.at && this.hitAt === null) input.x = (s.x >= YOU_X ? -1 : 1) * WALK_STICK;
    if (s.kind === "attack" && t === s.at) startMove(this.state, them, s.move, { facing: s.x >= YOU_X ? -1 : 1 });
    return input;
  }
}

/** How high a throw straight up off the floor has the dummy after each frame (index 0: on the floor). */
function flight(dummy: string, vy: number): number[] {
  const s = createMatch({ stage: "proving", players: [{ fighter: dummy, cpu: 0 }], rules: { stocks: 99, time: 0 }, seed: 1 });
  const f = s.fighters[0], none = [cloneInput(EMPTY_INPUT)];
  f.grounded = false; f.platform = -1; setAction(f, "air"); f.vy = -vy;
  const out = [0];
  for (let i = 1; i < 240 && !f.grounded; i++) { step(s, none); out.push(-f.y); }
  return out;
}

const arcs = new Map<string, { vy: number; frames: number; top: number }>();

/**
 * The throw that meets a strike `rise` up: at the top of its arc, or for a strike lower than
 * MIN_ARC, on the way down from that high. Its speed up, the frames it takes, and how high it goes.
 */
function springArc(dummy: string, rise: number): { vy: number; frames: number; top: number } {
  const key = `${dummy}:${Math.round(rise)}`;
  const known = arcs.get(key);
  if (known) return known;
  const top = Math.max(rise, MIN_ARC);
  const peak = (path: number[]) => path.reduce((b, r, i) => (r > path[b] ? i : b), 0);
  let lo = 0, hi = 60;
  for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2; const p = flight(dummy, mid); if (p[peak(p)] < top) lo = mid; else hi = mid; }
  const path = flight(dummy, hi), t = peak(path);
  const down = path.findIndex((r, i) => i > t && r <= rise);
  const frames = rise >= top - 1 ? t : down < 0 ? path.length - 1 : down;
  const out = { vy: hi, frames, top: path[t] };
  arcs.set(key, out);
  return out;
}

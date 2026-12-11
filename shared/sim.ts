import { topAt } from "./ground";
import { scripted, SCRIPT_BROKEN } from "./stage-script";
import { settleBars, startBars } from "./bars";
import { C } from "./config";
import { hashNumbers } from "./fixed";
import { defOf, stepFighter } from "./fighter";
import { roster } from "./fighters/index";
import { resolveHits } from "./hits";
import { B, EMPTY_INPUT, cloneInput, type InputFrame } from "./input";
import { platformMotion, stepPhysics, stepProjectiles, updatePlatforms } from "./physics";
import { stepRules } from "./rules";
import { registerStage, stages } from "./stages/index";
import { stageFromMap, type MapDoc } from "./maps";
import type { Fighter, FighterId, Glimpse, Rules, Stage, StageId, State } from "./types";

export interface MatchConfig {
  stage: StageId;
  players: { fighter: FighterId; team?: number; cpu?: number }[];
  rules?: Partial<Rules>;
  seed: number;
  /** The player-made map `stage` names, so every client builds the same geometry. */
  map?: MapDoc;
  /** A made map's bundle (isForgedBundlePath) when `stage` is one: every client loads it before the match. */
  mapBundle?: string;
}

export const DEFAULT_RULES: Rules = { stocks: 3, time: 0, teams: false, damageRatio: 1 };

export function stageOf(state: State): Stage {
  return stages[state.stage];
}

/** The most fighters a match takes. */
export const MAX_PLAYERS = 6;
/** How many sides a team battle can have: red, blue and green. */
export const TEAMS = 3;

/** Where someone arriving goes, given everyone's team: red or blue, whichever has fewer (green is only ever picked). */
export function smallestTeam(sides: number[]): number {
  const count = (t: number) => sides.filter((s) => s === t).length;
  return count(1) < count(0) ? 1 : 0;
}

/**
 * Where slot `slot` starts. Stages have four spawns; slots past them start halfway from one that does toward
 * another (the fifth from the first toward the third, the sixth from the second toward the fourth), facing the same
 * way, but on the first one's platform: a player map's spawns can stand on islands with a pit between them.
 */
export function spawnFor(stage: Stage, slot: number): Stage["spawns"][number] {
  const n = stage.spawns.length;
  if (slot < n) return stage.spawns[slot];
  const a = stage.spawns[(slot - n) % n], b = stage.spawns[(slot - n + 2) % n];
  const mid = Math.round((a.x + b.x) / 2);
  const ground = (x: number) => stage.platforms.filter((p) => !p.motion && x >= p.x1 && x <= p.x2 && topAt(p, x) >= a.y - 1).sort((p, q) => topAt(p, x) - topAt(q, x))[0];
  // `from` stays reachable on `p` even when it's nearer the end than SPAWN_EDGE
  const onto = (p: Stage["platforms"][number], from: number) => {
    const lo = Math.min(from, p.x1 + SPAWN_EDGE), hi = Math.max(from, p.x2 - SPAWN_EDGE);
    const x = Math.max(lo, Math.min(hi, mid));
    return { x, y: topAt(p, x), facing: a.facing };
  };
  const under = ground(a.x);
  if (under) return onto(under, a.x);
  // the paired spawn is on something moving: just beside it, unless the midpoint has ground of its own
  const g = ground(mid);
  return g ? onto(g, (g.x1 + g.x2) / 2) : { x: a.x + Math.sign(mid - a.x) * Math.min(40, Math.abs(mid - a.x)), y: a.y, facing: a.facing };
}
/** How far from a platform's end an extra spawn stays. */
const SPAWN_EDGE = 50;

export function createFighter(slot: number, id: FighterId, stage: Stage, rules: Rules, team: number, cpu: number): Fighter {
  const def = roster[id];
  if (!def) throw new Error(`unknown fighter ${id}`);
  const sp = spawnFor(stage, slot);
  return {
    slot, id, team,
    x: sp.x, y: sp.y, vx: 0, vy: 0, facing: sp.facing,
    grounded: false, platform: -1,
    action: "air", frame: 0, move: null, moveInstance: 0, moveFacing: sp.facing,
    percent: 0, stocks: rules.stocks,
    jumpsLeft: def.stats.jumps - 1, fastFalling: false, airDodged: false, usedUpSpecial: false,
    hitlag: 0, hitstun: 0, pending: null,
    shield: C.SHIELD_MAX, shieldHeld: false,
    invuln: 0, ledge: -1, ledgeCooldown: 0, ledgeTime: 0,
    hitLog: {}, hitsThisMove: 0,
    grabbing: -1, grabbedBy: -1, grabTimer: 0, mash: 0,
    respawnTimer: 0, lastShot: -999, charge: 0, chargeMax: C.SMASH_CHARGE_MAX,
    wallJumped: false, techWindow: 0, lastHitBy: -1, lastHitFrame: -1000,
    special: def.special(), ...startBars(def), cpu, kos: 0, falls: 0, dealt: 0,
    idleFrames: 0, lastDamage: 0, landed: false,
    buf: 0, bufAge: 0, flickX: 0, flickY: 0, flickT: 0,
    shieldFrames: 0, chargeMul: 1, counterDmg: 0, dropTimer: 0,
    cpuSeed: (slot + 1) * 2654435761 >>> 0,
    streakMove: null, streakFrom: 0, streakLast: 0,
  };
}

export function createMatch(cfg: MatchConfig): State {
  if (cfg.map) {
    if (cfg.map.id !== cfg.stage) throw new Error(`match stage ${cfg.stage} is not its map ${cfg.map.id}`);
    registerStage(stageFromMap(cfg.map));
  }
  const stage = stages[cfg.stage];
  if (!stage) throw new Error(`unknown stage ${cfg.stage}`);
  if (cfg.players.length > MAX_PLAYERS) throw new Error(`a match takes at most ${MAX_PLAYERS} players, not ${cfg.players.length}`);
  const rules: Rules = { ...DEFAULT_RULES, ...cfg.rules };
  const state: State = {
    frame: 0, rng: (cfg.seed >>> 0) || 1, seed: cfg.seed, rules, stage: cfg.stage,
    fighters: cfg.players.map((p, i) => createFighter(i, p.fighter, stage, rules, p.team ?? i, p.cpu ?? 0)),
    projectiles: [], nextProjectile: 1, events: [], timer: rules.time,
    ended: false, winner: -1, suddenDeath: false, slowmo: 0, paused: false,
    // where the moving platforms are on frame 0, so the countdown shows them there
    platOffsets: stage.platforms.map((p) => platformMotion(p, 0)),
    stageVars: {},
    inputs: cfg.players.map(() => cloneInput(EMPTY_INPUT)),
    seen: [],
  };
  const script = stage.script;
  if (script) state.stageVars = scripted(state, "init", { [SCRIPT_BROKEN]: 1 }, () => script.init(stage));
  if (script?.place) stage.platforms.forEach((_, i) => { const at = scripted(state, "place", null, () => script.place!(state, stage, i)); if (at) state.platOffsets[i] = at.off ? { dx: at.dx, dy: at.dy, off: true } : { dx: at.dx, dy: at.dy }; });
  // start standing on whatever the spawn is on; a spawn over nothing drops in
  for (const f of state.fighters) {
    const i = stage.platforms.findIndex((p, k) => !state.platOffsets[k].off && f.x >= p.x1 && f.x <= p.x2 && Math.abs(topAt(p, f.x) - f.y) <= 1);
    if (i < 0) continue;
    f.y = topAt(stage.platforms[i], f.x);
    f.grounded = true;
    f.platform = i;
    f.action = "idle";
    f.x += state.platOffsets[i].dx; f.y += state.platOffsets[i].dy;
  }
  return state;
}

/** Advance one frame. `inputs` is one InputFrame per fighter slot. Mutates and returns state. */
export function step(state: State, inputs: InputFrame[]): State {
  const stage = stageOf(state);
  state.frame++;
  if (state.slowmo > 0) state.slowmo--;
  updatePlatforms(state, stage);
  // an eliminated fighter's input is nothing, so a player who leaves after going out can drop at any frame (see RollbackSession.drop);
  // a player away (B.AWAY: their connection is down) presses nothing and can't be hit until they're back
  const away = (slot: number): boolean => ((inputs[slot]?.b ?? 0) & B.AWAY) !== 0;
  const input = (slot: number): InputFrame => (state.fighters[slot] && state.fighters[slot].stocks <= 0) || away(slot) ? EMPTY_INPUT : inputs[slot] ?? EMPTY_INPUT;
  for (const f of state.fighters) if (away(f.slot)) f.invuln = Math.max(f.invuln, 2);
  for (const f of state.fighters) stepFighter(state, f, input(f.slot), state.inputs[f.slot], stage);
  for (const f of state.fighters) stepPhysics(state, f, input(f.slot), stage);
  stepProjectiles(state, stage);
  const script = stage.script;
  if (script?.step) scripted(state, "step", undefined, () => script.step!(state, stage));
  resolveHits(state);
  endProjectiles(state, input);
  for (const f of state.fighters) settleBars(f);
  stepRules(state, stage);
  for (let i = 0; i < state.inputs.length; i++) state.inputs[i] = away(i) ? { ...EMPTY_INPUT, b: B.AWAY } : cloneInput(input(i));
  state.seen.unshift(state.fighters.map(glimpse));
  if (state.seen.length > SEEN_FRAMES) state.seen.pop();
  return state;
}

/** Takes out the projectiles that ended this frame, telling each one's fighter first (FighterDef.onProjectileEnd). */
function endProjectiles(state: State, input: (slot: number) => InputFrame): void {
  if (!state.projectiles.some((p) => p.dead)) return;
  const ended = state.projectiles.filter((p) => p.dead);
  state.projectiles = state.projectiles.filter((p) => !p.dead);
  for (const p of ended) {
    const f = state.fighters[p.from];
    const hook = f && defOf(f).onProjectileEnd;
    if (hook) hook({ state, f, input: input(f.slot), prev: state.inputs[f.slot] }, p, p.end ?? "removed");
  }
}

/** Longest a CPU can lag behind what's happening. */
export const SEEN_FRAMES = 32;

function glimpse(f: Fighter): Glimpse {
  return {
    x: f.x, y: f.y, vx: f.vx, vy: f.vy, facing: f.facing, grounded: f.grounded, action: f.action, frame: f.frame,
    move: f.move, moveFacing: f.moveFacing, percent: f.percent, shieldHeld: f.shieldHeld, ledge: f.ledge, invuln: f.invuln, hitstun: f.hitstun,
  };
}

function cloneRecord(r: Record<string, number>): Record<string, number> {
  const o: Record<string, number> = {};
  for (const k in r) o[k] = r[k];
  return o;
}

export function cloneState(s: State): State {
  return {
    ...s,
    rules: { ...s.rules },
    fighters: s.fighters.map((f) => ({ ...f, pending: f.pending ? { ...f.pending } : null, hitLog: cloneRecord(f.hitLog), special: cloneRecord(f.special), bars: cloneRecord(f.bars), tripped: cloneRecord(f.tripped) })),
    projectiles: s.projectiles.map((p) => ({ ...p, hb: { ...p.hb }, hitLog: cloneRecord(p.hitLog), data: cloneRecord(p.data) })),
    events: [], // events are per-frame output, never carried in a snapshot
    platOffsets: s.platOffsets.map((o) => ({ ...o })),
    stageVars: cloneRecord(s.stageVars),
    inputs: s.inputs.map(cloneInput),
    seen: [...s.seen],
  };
}

/**
 * A fingerprint of the match, for telling two runs apart: replays check it after their last frame, rollback and
 * same-game tests compare it, the showman goldens pin it. It covers what a player sees and what steers the next
 * frames (bodies, damage, stocks, actions, specials, bars, projectiles, stage vars). Bookkeeping (kos, falls,
 * dealt) and short timers (lastShot, dropTimer, techWindow) stay out: any divergence there shows up in a covered
 * field within frames. A new field goes in only if it could diverge without that; adding one changes every hash,
 * so it re-pins the goldens and fails the check of every replay recorded before it.
 */
export function hashState(s: State): number {
  const nums: number[] = [s.frame, s.rng, s.timer, s.ended ? 1 : 0, s.winner];
  for (const f of s.fighters) {
    nums.push(f.x, f.y, f.vx, f.vy, f.facing, f.grounded ? 1 : 0, f.frame, f.percent, f.stocks, f.hitlag, f.hitstun, f.shield, f.invuln, f.jumpsLeft, f.ledge, f.charge, f.grabbing, f.grabbedBy);
    let a = 0; for (let i = 0; i < f.action.length; i++) a = (a * 31 + f.action.charCodeAt(i)) | 0;
    nums.push(a);
    for (const k in f.special) nums.push(f.special[k]);
    for (const k in f.bars) nums.push(f.bars[k], f.tripped[k]);
  }
  for (const p of s.projectiles) nums.push(p.x, p.y, p.vx, p.vy, p.age, p.owner);
  for (const k in s.stageVars) nums.push(s.stageVars[k]);
  return hashNumbers(nums);
}

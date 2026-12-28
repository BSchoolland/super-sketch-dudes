import type { StageScript } from "./stage-script";
import type { CpuStudy } from "./cpu-study";
import type { InputFrame } from "./input";
import type { SoundCue } from "./gen/load";

export type FighterId = string;
export type StageId = string;

export interface Stats {
  weight: number;
  walk: number;
  run: number;
  dashInit: number;
  airSpeed: number;
  airAccel: number;
  fallSpeed: number;
  fastFall: number;
  gravity: number;
  shortHop: number;
  fullHop: number;
  doubleJump: number;
  jumps: number;
  wallJump: boolean;
  traction: number;
  height: number;
  width: number;
  crouchHeight: number;
  /** Frames of landing lag when landing from a plain jump. */
  landLag: number;
  /** Ledge grab box reach above the hands, in units. */
  ledgeReach: number;
}

export type MoveId =
  | "jab1" | "jab2" | "jab3" | "jabRapid" | "jabFinish"
  | "ftilt" | "utilt" | "dtilt" | "dashAttack"
  | "fsmash" | "usmash" | "dsmash"
  | "nair" | "fair" | "bair" | "uair" | "dair"
  | "grab" | "dashGrab" | "pummel" | "fthrow" | "bthrow" | "uthrow" | "dthrow"
  | "nspecial" | "sspecial" | "uspecial" | "dspecial"
  | "ledgeAttack" | "getupAttack" | "taunt"
  | (string & {});

export interface Hitbox {
  /** Inclusive frame range (1-based move frames) the hitbox is live; on a projectile, its age. */
  frames: [number, number];
  /** Centre in fighter space: +x is facing direction, +y is down, origin at the feet. */
  x: number;
  y: number;
  r: number;
  /** Optional second point for a capsule. */
  x2?: number;
  y2?: number;
  damage: number;
  /** Launch angle in degrees, 0 = away from attacker, 90 = up, 270 = down (spike). */
  angle: number;
  base: number;
  growth: number;
  /** Hits share a group hit each victim once per move instance. Default 0. */
  group?: number;
  /** Frames between rehits for the same group (lingering multi-hit). */
  rehit?: number;
  hitlagMul?: number;
  /** Priority among overlapping hitboxes of one move: lower wins. Tippers use 0, sours 1. */
  priority?: number;
  spike?: boolean;
  electric?: boolean;
  grab?: boolean;
  /** Ignores shields (command grabs). */
  unblockable?: boolean;
  /** Knockback direction ignores attacker facing and always launches away from the attacker's centre. */
  radial?: boolean;
  /** Renderer family ("hit" | "slash" | "heavy" | "tip" | "fire" | "energy") or the name of one of the def's `looks`. */
  fx?: string;
  /** Windbox: pushes without damage or hitstun. */
  wind?: boolean;
}

export interface Pose {
  /** Offset in fighter space. */
  dx?: number;
  dy?: number;
  /** Squash and stretch scale. */
  sx?: number;
  sy?: number;
  /** Lean in degrees, positive tips the top toward the facing direction. */
  rot?: number;
}
export interface PoseKey {
  frame: number;
  pose: Pose;
  /** Snap instead of tween into this key. */
  snap?: boolean;
}

export interface Move {
  id: MoveId;
  total: number;
  landingLag?: number;
  hitboxes: Hitbox[];
  poses: PoseKey[];
  /** Frame from which any action may interrupt (IASA). Default total + 1. */
  iasa?: number;
  /** Frames during which the fighter is intangible. */
  invuln?: [number, number];
  /** Armour threshold (damage under which the fighter doesn't flinch) and the frames it applies. */
  armour?: { frames: [number, number]; threshold: number };
  /** Aerial moves are performed in the air; landing during them incurs landingLag. */
  aerial?: boolean;
  /** Smash attacks can be charged before this move starts. */
  smash?: boolean;
  /** Frame on which a throw releases the victim. */
  throwFrame?: number;
  /** Momentum applied on given frames: [frame, vx, vy] in fighter space. */
  motion?: [number, number, number][];
  /** Freeze vertical motion (no gravity) for these frames. */
  hover?: [number, number];
  /** Move continues with the fighter's own facing; false = can't turn on start. */
  canTurn?: boolean;
  /** Fighter can grab ledges while this move plays. */
  ledgeOk?: boolean;
  /** After the move, the fighter is helpless in the air. */
  helpless?: boolean;
  /** Fighter-specific hook name, run each frame of the move. */
  hook?: string;
  /** Sprite fighters: cell changes over the move as [fromFrame, cell] pairs, e.g. a transformation strip. */
  cells?: [number, string][];
  /** Renderer effect tag for the move (trail, flame, etc). */
  fx?: string;
  /** Voice/sound tag. */
  sfx?: string;
  /** Counter window: being hit during these frames cancels the hit and starts `move`. */
  counter?: { frames: [number, number]; move: string; mul: number; min: number };
  /** This move's hitboxes deal max(hitbox damage, fighter.counterDmg). */
  counterStrike?: boolean;
  /** Active hitboxes reflect projectiles. */
  reflect?: boolean;
  /** Fighter can't grab ledges; default for aerial specials is true. */
  /** The move is a grab (attack becomes grabHold on connect). */
  isGrab?: boolean;
  /** Pressing attack from `nextFrom` on chains into this move (jab combos). */
  next?: string;
  nextFrom?: number;
  /** Sprite fighters: which sheet cell this move shows (default by move id, see gen/sprite.ts). */
  cell?: string;
  /** Sprite fighters: mirror the cell (a back-air drawn from the forward-attack cell). */
  cellFlip?: boolean;
  /** Names a function in the def's `draws`: called every frame of the move to draw it, in place of its hitboxes' looks. */
  draw?: string;
}

/** Pose tracks (squash, stretch, lean, offset of the whole cell) for the sprite's non-move states. */
export interface Rig {
  /** Named animations for non-move states: idle, walk, run, jumpsquat, jump, fall, land, crouch, shield, hitstun, tumble, ledge, helpless, dead. */
  anims: Record<string, PoseKey[]>;
  /** Animation loop lengths in frames for cyclic anims (walk, run, idle). */
  loops: Record<string, number>;
}
/** The character's marker colours. Nothing draws with them any more; the screens' bone branch still reads them. */
export interface Palette {
  colors: Record<string, string>;
  outline: string;
}

/**
 * A fighter drawn from a sheet of hand-drawn cells. Every cell is a
 * square PNG of `px` pixels with the character facing right, horizontally centred, feet on
 * the row `feetPx` from the top. `heightPx` is how many cell pixels tall the idle body is (props held
 * above it don't count); the renderer maps it onto `stats.height`, so all cells share one world scale.
 */
export interface SpriteRig {
  /** Cell name -> image URL (or data URL). Names are the SPRITE_CELLS in gen/sprite.ts. */
  cells: Record<string, string>;
  /** Animation name -> cell name; anything missing falls back to the defaults in gen/sprite.ts. */
  anims: Record<string, string>;
  px: number;
  feetPx: number;
  heightPx: number;
}

/**
 * A form is an overlay on the fighter's def: stats, moves, sprite anims and pose tracks that replace
 * the base ones while `FighterDef.form(f)` names it (a car mode, a powered-up stance). Everything
 * else (hooks, hitbox helpers, cells) is shared.
 */
export interface FighterForm {
  stats?: Partial<Stats>;
  moves?: Record<string, Move>;
  /** Animation name -> sprite cell, over the base sprite.anims. */
  anims?: Record<string, string>;
  /** Pose tracks over rig.anims, and their loop lengths. */
  poses?: Record<string, PoseKey[]>;
  loops?: Record<string, number>;
}

export const LOOK_SHAPES = ["ball", "bolt", "ring", "blob", "star", "shard", "cloud", "puddle", "slash", "bar", "fireball"] as const;
export const LOOK_TEXTURES = ["solid", "hatch", "dots", "scribble", "flame", "glow"] as const;
export const LOOK_TRAILS = ["none", "ghost", "streak", "smoke", "sparks", "flames"] as const;
export const HIT_FAMILIES = ["hit", "slash", "heavy", "tip", "fire", "energy"] as const;

/**
 * How a projectile, strike or area attack is drawn. Purely visual: the sim never reads it.
 * Either a piece of the drawing (`cell` + optional `crop`) or a shape, with colours and a texture.
 * Named in `FighterDef.looks`; a projectile uses the look named by its `kind`, a hitbox the one named by its `fx`.
 */
export interface Look {
  /** Sheet cell to draw (e.g. "atk-fwd"); with `crop` = [x, y, w, h] in cell pixels to draw just the sword, the fist, the hat. */
  cell?: string;
  crop?: [number, number, number, number];
  /** Drawn instead of a cell. Default "ball". */
  shape?: (typeof LOOK_SHAPES)[number];
  /** Any CSS colour: fill (shape) or tint of the hit sparks. Outline defaults to ink. */
  color?: string;
  ink?: string;
  /** Surface treatment. Default "solid". */
  texture?: (typeof LOOK_TEXTURES)[number];
  /** Long side in world units. Default: the hitbox size (projectile radius / capsule length), or the crop's natural size for cells. */
  size?: number;
  /** Degrees per frame of rotation (a thrown sword spins at about 20). */
  spin?: number;
  /** Rotate to face the direction of travel (projectiles) or along the capsule (strikes). Default true for shapes, false for cells. */
  aim?: boolean;
  /** Point this way whatever the travel, in degrees (90 up, 270 down); overrides `aim`. */
  heading?: number;
  /** Motion trail for projectiles. Default "none" for cells, "streak" for shapes. */
  trail?: (typeof LOOK_TRAILS)[number];
  /** Mirror the cell horizontally (a bair crop that should face the other way). */
  flip?: boolean;
}

export interface FighterDef {
  id: FighterId;
  name: string;
  tagline: string;
  stats: Stats;
  moves: Record<string, Move>;
  rig: Rig;
  palette: Palette;
  sprite: SpriteRig;
  /** Player-generated fighters carry the description the agent worked from. */
  generated?: { description: string };
  /** Initial value of fighter.special (must be a plain object). */
  special: () => Record<string, number>;
  /** Alternate forms, and which one the fighter is in (null/undefined = base). Read every frame; keep it a pure function of the fighter. */
  forms?: Record<string, FighterForm>;
  form?: (f: Fighter) => string | null | undefined;
  /** Named hooks referenced from moves. Run each frame of the move; may mutate the fighter and state. */
  hooks: Record<string, (ctx: HookCtx) => void>;
  /** Called when this fighter lands a hit. */
  onHit?: (ctx: HookCtx, victim: Fighter, hb: Hitbox) => void;
  onHurt?: (ctx: HookCtx, attacker: Fighter | null, damage: number) => void;
  onFrame?: (ctx: HookCtx) => void;
  /**
   * Called once when one of this fighter's projectiles ends, whatever ended it (see ProjectileEnd). The place to spawn an
   * explosion or splash, so it happens on a direct hit too. `p` is already dead; spawning new projectiles here is fine.
   */
  onProjectileEnd?: (ctx: HookCtx, p: Projectile, why: ProjectileEnd) => void;
  /** Numbers the fighter owns and the HUD draws: fighter.bars[key], clamped to [0, max] after every frame. See Bar. */
  bars?: Record<string, Bar>;
  /** Renderer-only per-frame look: overall scale, glow strength 0..1, and a shake in pixels. */
  visual?: (f: Fighter) => { scale?: number; glow?: number; shake?: number };
  /** Named looks for projectiles (by `kind`) and hitboxes (by `fx`). See Look. */
  looks?: Record<string, Look>;
  /** Render-only move drawings, named by a move's `draw`. The argument is the client's DrawKit (client/src/render/brush.ts). */
  draws?: Record<string, (g: any) => void>;
  /** What the character generator measured about playing it, for the CPU (see cpu-study.ts). */
  cpu?: CpuStudy;
  /** Its own sounds, from its bundle (GeneratedBundle.sounds): presentation only, the sim never reads them. */
  sounds?: Record<string, SoundCue>;
  /** The cell its win celebration strikes (GeneratedBundle.win); the taunt's without one. Presentation only. */
  winCell?: string;
}

/**
 * A bar: a number from 0 to `max` that the fighter's own code reads and writes as fighter.bars[key].
 * With `trip` and `rearm` it also carries a latch (fighter.tripped[key]): set when the value reaches
 * `trip`, cleared when it reaches `rearm`, whichever side of each other they lie. Heat that locks at
 * 100 and frees at 75 is { trip: 100, rearm: 75 }; ammo that runs dry at 0 and is usable again at 9 is
 * { trip: 0, rearm: 9 }. The engine clamps and settles latches once per frame, after the hooks.
 */
export interface Bar {
  label: string;
  color: string;
  max: number;
  /** Default 0. */
  start?: number;
  trip?: number;
  rearm?: number;
  /** Drawn only while this holds (default: always). */
  show?: (f: Fighter) => boolean;
  /** Drawn above the fighter as well as on its card: a charge, anything to watch mid-fight. */
  over?: boolean;
}

export interface HookCtx {
  state: State;
  f: Fighter;
  input: InputFrame;
  prev: InputFrame;
}

/** An orbit rides a circle around (cx, cy); a line goes from the rest position to (+dx, +dy) and back, easing at the ends. `period` is in frames. */
export type PlatformMotion =
  | { kind: "orbit"; cx: number; cy: number; rx: number; ry: number; period: number; phase: number }
  | { kind: "line"; dx: number; dy: number; period: number; phase: number };
export interface Platform {
  x1: number;
  x2: number;
  /** The top's height; for a sloped top, its highest point. */
  y: number;
  /** A sloped top: [x, y] points from x1 to x2, left to right (shared/ground.ts). Flat at `y` when absent. */
  top?: [number, number][];
  /** Solid main stage: has walls and a bottom. */
  solid?: boolean;
  bottom?: number;
  /** Moving platforms report their own offset per frame; static ones omit it. */
  motion?: PlatformMotion;
  /** Drawn by the screen that owns the stage (the title screen's menu cards), not the stage renderer. */
  hidden?: boolean;
  /** A trampoline: falling onto it springs you back up this high (and gives your jumps back); hold down to land. */
  bounce?: number;
  /** Traction times this while standing on it (ice is slippery). */
  grip?: number;
}
export interface Ledge {
  x: number;
  y: number;
  /** -1: ledge on the left side of the stage (fighter hangs on the left, facing right). */
  side: 1 | -1;
  platform: number;
}
export interface Stage {
  id: StageId;
  name: string;
  platforms: Platform[];
  ledges: Ledge[];
  blast: { left: number; right: number; top: number; bottom: number };
  camera: { left: number; right: number; top: number; bottom: number; minWidth: number };
  spawns: { x: number; y: number; facing: 1 | -1 }[];
  respawn: { x: number; y: number };
  /** Renderer theme key. */
  theme: string;
  /** Gravity times this (the Moon's is low); fall speeds scale by its square root. */
  gravity?: number;
  /** A stage that does things (shared/stage-script.ts). */
  script?: StageScript;
}

export type Action =
  | "idle" | "walk" | "dash" | "run" | "runTurn" | "skid" | "crouch" | "crouchStart"
  | "jumpSquat" | "air" | "land" | "helpless"
  | "attack" | "attackHold" | "smashCharge"
  | "shield" | "shieldStun" | "shieldBreak" | "parry" | "spotDodge" | "roll" | "airDodge"
  | "hitstun" | "tumble" | "knockdown" | "getup" | "getupRoll" | "tech" | "techRoll" | "wallTech"
  | "ledgeGrab" | "ledgeHang" | "ledgeClimb" | "ledgeRoll" | "ledgeJump" | "ledgeAttack" | "ledgeDrop"
  | "grabHold" | "grabbed" | "thrown"
  | "respawn" | "dead" | "shieldDrop";

export interface PendingKb {
  vx: number;
  vy: number;
  angle: number;
  kb: number;
  hitstun: number;
  attacker: number;
}

export interface Fighter {
  slot: number;
  id: FighterId;
  team: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: 1 | -1;
  grounded: boolean;
  platform: number;
  action: Action;
  frame: number;
  move: string | null;
  moveInstance: number;
  moveFacing: 1 | -1;
  percent: number;
  stocks: number;
  jumpsLeft: number;
  fastFalling: boolean;
  airDodged: boolean;
  usedUpSpecial: boolean;
  hitlag: number;
  hitstun: number;
  pending: PendingKb | null;
  shield: number;
  shieldHeld: boolean;
  invuln: number;
  ledge: number;
  ledgeCooldown: number;
  ledgeTime: number;
  hitLog: Record<string, number>;
  hitsThisMove: number;
  grabbing: number;
  grabbedBy: number;
  grabTimer: number;
  mash: number;
  respawnTimer: number;
  /** Frame this fighter last spawned a projectile (-999: never). */
  lastShot: number;
  charge: number;
  chargeMax: number;
  wallJumped: boolean;
  techWindow: number;
  lastHitBy: number;
  lastHitFrame: number;
  special: Record<string, number>;
  /** Current value of each declared bar, and 1 while its latch is tripped. */
  bars: Record<string, number>;
  tripped: Record<string, number>;
  cpu: number;
  kos: number;
  falls: number;
  dealt: number;
  /** The frame it lost its last stock; -1 while it has one. */
  outFrame: number;
  /** Frames since the last input edge, for the renderer's idle timers. */
  idleFrames: number;
  /** Buffered button presses and their age in frames. */
  buf: number;
  bufAge: number;
  /** Stick flick memory: direction and frames since the flick. */
  flickX: number;
  flickY: number;
  flickT: number;
  /** Frames the shield has been up (parry window). */
  shieldFrames: number;
  /** Damage multiplier from a smash charge, fixed when the attack starts. */
  chargeMul: number;
  /** Damage a counter will deal when its strike lands. */
  counterDmg: number;
  /** Frames left of dropping through soft platforms. */
  dropTimer: number;
  /** Deterministic per-fighter RNG for the CPU. */
  cpuSeed: number;
  /** The move this fighter has started every time since `streakFrom`, and the frame it last started it. */
  streakMove: string | null;
  streakFrom: number;
  streakLast: number;
  /** Last damage taken, for the HUD shake. */
  lastDamage: number;
  landed: boolean;
}

export interface Projectile {
  id: number;
  owner: number;
  /** Slot that spawned it; the renderer takes the look from that fighter's def (owner changes on reflect). */
  from: number;
  /** Also names the projectile's look in the spawner's `looks`. */
  kind: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  age: number;
  hb: Hitbox;
  hitLog: Record<string, number>;
  facing: 1 | -1;
  data: Record<string, number>;
  reflected: number;
  dead: boolean;
  /** Why it ended, set where it died: the engine's own reasons; a fighter's code that kills it leaves this null ("removed"). */
  end: ProjectileEnd | null;
}

/** hit: it hit a fighter (and wasn't a rehit hitbox); landed: out of bounces; wall: into solid ground; expired: out of life; offstage: past the blast zone; removed: the fighter's own code killed it. */
export type ProjectileEnd = "hit" | "landed" | "wall" | "expired" | "offstage" | "removed";

export interface Rules {
  stocks: number;
  /** Time limit in frames, 0 = none. */
  time: number;
  /** Team battle. */
  teams: boolean;
  /** Damage ratio. */
  damageRatio: number;
}

export type GameEvent =
  /** `move`: the attacker's move, when its own hitbox made the contact (not a projectile, a throw or the stage). */
  | { t: "hit"; frame: number; attacker: number; victim: number; damage: number; kb: number; x: number; y: number; fx: string; angle: number; facing: number; move?: string; proj?: string }
  | { t: "shieldHit"; frame: number; victim: number; x: number; y: number; damage: number }
  | { t: "parry"; frame: number; slot: number; x: number; y: number }
  /** Two fighters' attacks met (`a`, `b` the slots): both cancelled. */
  | { t: "clash"; frame: number; a: number; b: number; x: number; y: number }
  /** `by` is the slot credited with the KO, -1 for a self-destruct. */
  | { t: "ko"; frame: number; slot: number; x: number; y: number; side: "left" | "right" | "top" | "bottom"; by: number }
  | { t: "land"; frame: number; slot: number; x: number; y: number; hard: boolean }
  | { t: "jump"; frame: number; slot: number; x: number; y: number; double: boolean }
  | { t: "dash"; frame: number; slot: number; x: number; y: number; facing: number }
  | { t: "tech"; frame: number; slot: number; x: number; y: number }
  | { t: "shieldBreak"; frame: number; slot: number; x: number; y: number }
  | { t: "ledge"; frame: number; slot: number; x: number; y: number }
  | { t: "grab"; frame: number; attacker: number; victim: number; x: number; y: number; move?: string }
  | { t: "throw"; frame: number; attacker: number; victim: number; x: number; y: number }
  | { t: "move"; frame: number; slot: number; move: string; x: number; y: number }
  | { t: "respawn"; frame: number; slot: number; x: number; y: number }
  | { t: "projectile"; frame: number; slot: number; kind: string; x: number; y: number }
  | { t: "sfx"; frame: number; slot: number; name: string; x: number; y: number }
  /** A character's own particle burst (shared/fx.ts); `color` defaults to the slot's. */
  | { t: "fx"; frame: number; slot: number; kind: "sparks" | "flame" | "smoke" | "ring" | "shake"; x: number; y: number; n: number; color?: string; size?: number }
  | { t: "hookError"; frame: number; slot: number; move: string; error: string }
  | { t: "stageError"; frame: number; what: string; error: string }
  | { t: "end"; frame: number; winner: number }
  | { t: "suddenDeath"; frame: number };

/** What a fighter looked like on one frame, as far as someone watching it could tell. */
export type Glimpse = Pick<Fighter, "x" | "y" | "vx" | "vy" | "facing" | "grounded" | "action" | "frame" | "move" | "moveFacing" | "percent" | "shieldHeld" | "ledge" | "invuln" | "hitstun">;

export interface State {
  frame: number;
  rng: number;
  seed: number;
  rules: Rules;
  stage: StageId;
  fighters: Fighter[];
  projectiles: Projectile[];
  nextProjectile: number;
  events: GameEvent[];
  timer: number;
  ended: boolean;
  winner: number;
  suddenDeath: boolean;
  /** Frames of global slow motion left (KO). */
  slowmo: number;
  paused: boolean;
  /** Platform offsets for moving platforms, indexed by platform; `off`: a scripted stage has taken it away. */
  /** Where each platform's motion has it now; `sank` is its dy over the last SINK_WINDOW frames, oldest first. */
  platOffsets: { dx: number; dy: number; sank?: number[]; off?: boolean }[];
  /** A scripted stage's memory (shared/stage-script.ts); empty on a plain stage. */
  stageVars: Record<string, number>;
  /** Previous frame's inputs, for edge detection. */
  inputs: InputFrame[];
  /** Every fighter at the end of each recent frame, newest first, so a CPU can react late. Entries are never mutated. */
  seen: Glimpse[][];
}

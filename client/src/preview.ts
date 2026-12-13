import type { VersusScreen } from "./screens/versus";
import type { GameEvent, Stage } from "../../shared/types";
import { drawClipOverlay, type ClipOverlay } from "./render/clipfx";
import { renderSfx, renderVoices, type TimedEvent, type TimedOp } from "./audio/offline";
import { fighterSoundOps, fighterSoundsSettled, type SoundOp } from "./audio/fighter-sounds";
import { CX, type Celebration } from "./render/celebration";
import { VIEW_H, VIEW_W } from "./render/camera";
import { roster } from "../../shared/fighters/index";
import { stageArtReady } from "./render/stageart";
import { defOf, setAction, startMove } from "../../shared/fighter";
import { stageOf } from "../../shared/sim";

/**
 * What generator/tools/preview.ts drives through window.sketchbattle.preview: place the fighters, start a
 * move, step frames, ask where things are on screen. Only exists with ?quick=1&preview=1.
 */
export interface PreviewApi {
  /** Resolves once everything the match draws has loaded (a painted stage's art). */
  ready(): Promise<void>;
  moves(slot: number): Record<string, { total: number; first: number | null; last: number | null; aerial: boolean }>;
  /** The main platform's top and middle, and the stage's camera bounds (world units). */
  stage(): { floorY: number; cx: number; camera: Stage["camera"] };
  pose(slot: number, x: number, y: number, facing: 1 | -1, airborne: boolean): void;
  start(slot: number, move: string): void;
  step(n: number): void;
  /** Every sim event since the last call, in order. */
  events(): GameEvent[];
  boxes(on: boolean): void;
  /** Sets bars on a fighter (a gear, a charge), e.g. to film a form other than its first. */
  bars(slot: number, values: Record<string, number>): void;
  /** Whether the page draws itself every frame. Off, only shot() draws, and the camera moves only through settle() and shot(). */
  painted(on: boolean): void;
  /** Moves the camera and effects on as n draws dt apart would, drawing nothing. */
  settle(n: number, dt: number): void;
  /**
   * Draws the view's rect (x, y, w, h) at `scale` into its own canvas and returns it as a JPEG data URL; dt 0 when it's a
   * second look at the same frame. `alpha` draws between the last two sim frames (0 the one before, 1 the latest; slow
   * motion); `overlay` is a promo clip's effects over it.
   */
  shot(x: number, y: number, w: number, h: number, scale: number, boxes: boolean, dt: number, opts?: { alpha?: number; overlay?: ClipOverlay }): string;
  /** The game's sound effects for these events on a clip's timeline, as a base64 WAV (audio/offline.ts). */
  sfx(events: TimedEvent[], seconds: number): Promise<string>;
  /** What every step since the last call did to the fighters' own sounds (fighter-sounds.ts), in order. */
  sounds(): SoundOp[];
  /** The fighters' own sounds for these ops on a clip's timeline and, from `celebrateAt` seconds in, the winner's celebration; a base64 WAV. */
  voices(ops: TimedOp[], seconds: number, celebrateAt: number | null): Promise<string>;
  /**
   * The winner's celebration `t` seconds in, laid out on a portrait page w x h (a Short's ending) and returned as a JPEG
   * data URL; `length` is how long it runs. Null for a draw.
   */
  celebration(t: number, w: number, h: number): { img: string; length: number } | null;
  fighter(slot: number): { x: number; y: number; sx: number; sy: number; action: string; frame: number; move: string | null; hookErr: string | null };
}

let shotCanvas: HTMLCanvasElement | undefined;
const STEP = 1000 / 60;

export function previewApi(v: VersusScreen): PreviewApi {
  const st = () => v.match.state;
  let events: GameEvent[] = [];
  let sounds: SoundOp[] = [];
  let party: Celebration | null = null;
  return {
    async ready() { await Promise.all([stageArtReady(stageOf(st())), fighterSoundsSettled()]); },
    moves(slot) {
      const def = defOf(st().fighters[slot]);
      const out: ReturnType<PreviewApi["moves"]> = {};
      for (const [id, mv] of Object.entries(def.moves)) {
        const hbs = mv.hitboxes.filter((h) => !h.grab && !mv.throwFrame);
        out[id] = { total: mv.total, first: hbs.length ? Math.min(...hbs.map((h) => h.frames[0])) : null, last: hbs.length ? Math.max(...hbs.map((h) => h.frames[1])) : null, aerial: !!mv.aerial };
      }
      return out;
    },
    stage() {
      const s = stageOf(st());
      const main = s.platforms.find((p) => p.solid) ?? s.platforms[0];
      return { floorY: main.y, cx: (main.x1 + main.x2) / 2, camera: { ...s.camera } };
    },
    pose(slot, x, y, facing, airborne) {
      const s = st(), f = s.fighters[slot];
      const main = stageOf(s).platforms.findIndex((p) => p.solid);
      f.x = x; f.y = y; f.vx = 0; f.vy = 0; f.facing = facing; f.moveFacing = facing;
      f.grounded = !airborne; f.platform = airborne ? -1 : Math.max(0, main);
      f.percent = 0; f.hitlag = 0; f.hitstun = 0; f.invuln = 0; f.jumpsLeft = defOf(f).stats.jumps; f.usedUpSpecial = false;
      setAction(f, airborne ? "air" : "idle");
      s.projectiles.length = 0;
      v.hookErr = null;
      v.renderer.snapshot(s); v.renderer.snapshot(s);
    },
    start(slot, move) { startMove(st(), st().fighters[slot], move); },
    step(n) {
      const stepped = v.debugStep(n);
      events.push(...stepped);
      sounds.push(...fighterSoundOps(st(), stepped));
    },
    events() { const e = events; events = []; return e; },
    boxes(on) { v.renderer.showHitboxes = on; },
    bars(slot, values) {
      const f = st().fighters[slot];
      for (const [k, n] of Object.entries(values)) {
        if (!(k in f.bars)) throw new Error(`no bar ${k}; this fighter has ${Object.keys(f.bars).join(", ") || "none"}`);
        f.bars[k] = n;
      }
    },
    painted(on) { v.painted = on; },
    settle(n, dt) { for (let i = 0; i < n; i++) v.renderer.advance(st(), v.alpha(), dt); },
    shot(x, y, w, h, scale, boxes, dt, opts = {}) {
      const c = shotCanvas ??= document.createElement("canvas");
      if (c.width !== Math.round(w * scale) || c.height !== Math.round(h * scale)) { c.width = Math.round(w * scale); c.height = Math.round(h * scale); }
      const ctx = c.getContext("2d")!;
      ctx.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
      const was = v.renderer.showHitboxes, acc = v.acc;
      v.renderer.showHitboxes = boxes;
      v.acc = (opts.alpha ?? 1) * STEP;
      v.paint(ctx, dt);
      v.acc = acc;
      v.renderer.showHitboxes = was;
      if (opts.overlay) drawClipOverlay(ctx, c.width, c.height, opts.overlay);
      return c.toDataURL("image/jpeg", 0.92);
    },
    sfx(timed, seconds) {
      return renderSfx(st(), timed, seconds);
    },
    sounds() { const s = sounds; sounds = []; return s; },
    voices(ops, seconds, celebrateAt) {
      const w = st().winner;
      if (celebrateAt !== null && w < 0) throw new Error("no winner to celebrate");
      return renderVoices(ops, seconds, celebrateAt === null ? null : { at: celebrateAt, winner: roster[st().fighters[w].id] });
    },
    celebration(t, w, h) {
      if (!party) {
        // the small line under the name is the player's, and a clip's fighters are both the CPU
        v.renderer.names = v.renderer.names.map(() => "");
        party = v.celebrate(st(), false, true);
        if (!party) return null;
      }
      party.t = t;
      const c = shotCanvas ??= document.createElement("canvas");
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      const ctx = c.getContext("2d")!;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      // the page is the middle of the view's width, round the ring, and runs past the view above and below
      party.draw(ctx, { x: w / 2 - CX, y: (h - VIEW_H) / 2, w: VIEW_W, h: VIEW_H }, { x1: 0, y1: 0, x2: w, y2: h }, true);
      return { img: c.toDataURL("image/jpeg", 0.92), length: party.length };
    },
    fighter(slot) {
      const f = st().fighters[slot];
      const p = v.renderer.cam.toScreen(f.x, f.y);
      return { x: f.x, y: f.y, sx: p.x, sy: p.y, action: f.action, frame: f.frame, move: f.move, hookErr: v.hookErr ? `${v.hookErr.text}: ${v.hookErr.detail}` : null };
    },
  };
}

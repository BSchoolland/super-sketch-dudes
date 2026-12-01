import type { VersusScreen } from "./screens/versus";
import type { GameEvent, Stage } from "../../shared/types";
import { drawClipOverlay, type ClipOverlay } from "./render/clipfx";
import { renderSfx, type TimedEvent } from "./audio/offline";
import { stageArtReady } from "./render/stageart";
import { defOf, setAction, startMove } from "../../shared/fighter";
import { stageOf } from "../../shared/sim";

/**
 * What forge/tools/preview.ts drives through window.sketchbattle.preview: place the fighters, start a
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
  /**
   * Draws the view's rect (x, y, w, h) at `scale` into its own canvas and returns it as a JPEG data URL; dt 0 when it's a
   * second look at the same frame. `alpha` draws between the last two sim frames (0 the one before, 1 the latest; slow
   * motion); `overlay` is a promo clip's effects over it.
   */
  shot(x: number, y: number, w: number, h: number, scale: number, boxes: boolean, dt: number, opts?: { alpha?: number; overlay?: ClipOverlay }): string;
  /** The game's sound effects for these events on a clip's timeline, as a base64 WAV (audio/offline.ts). */
  sfx(events: TimedEvent[], seconds: number): Promise<string>;
  fighter(slot: number): { x: number; y: number; sx: number; sy: number; action: string; frame: number; move: string | null; hookErr: string | null };
}

let shotCanvas: HTMLCanvasElement | undefined;
const STEP = 1000 / 60;

export function previewApi(v: VersusScreen): PreviewApi {
  const st = () => v.match.state;
  let events: GameEvent[] = [];
  return {
    ready: () => stageArtReady(stageOf(st())),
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
    step(n) { events.push(...v.debugStep(n)); },
    events() { const e = events; events = []; return e; },
    boxes(on) { v.renderer.showHitboxes = on; },
    bars(slot, values) {
      const f = st().fighters[slot];
      for (const [k, n] of Object.entries(values)) {
        if (!(k in f.bars)) throw new Error(`no bar ${k}; this fighter has ${Object.keys(f.bars).join(", ") || "none"}`);
        f.bars[k] = n;
      }
    },
    shot(x, y, w, h, scale, boxes, dt, opts = {}) {
      const c = shotCanvas ??= document.createElement("canvas");
      if (c.width !== Math.round(w * scale) || c.height !== Math.round(h * scale)) { c.width = Math.round(w * scale); c.height = Math.round(h * scale); }
      const ctx = c.getContext("2d")!;
      ctx.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
      const was = v.renderer.showHitboxes, acc = v.acc;
      v.renderer.showHitboxes = boxes;
      v.acc = (opts.alpha ?? 1) * STEP;
      v.draw(ctx, dt);
      v.acc = acc;
      v.renderer.showHitboxes = was;
      if (opts.overlay) drawClipOverlay(ctx, c.width, c.height, opts.overlay);
      return c.toDataURL("image/jpeg", 0.92);
    },
    sfx(timed, seconds) {
      return renderSfx(st(), timed, seconds);
    },
    fighter(slot) {
      const f = st().fighters[slot];
      const p = v.renderer.cam.toScreen(f.x, f.y);
      return { x: f.x, y: f.y, sx: p.x, sy: p.y, action: f.action, frame: f.frame, move: f.move, hookErr: v.hookErr ? `${v.hookErr.text}: ${v.hookErr.detail}` : null };
    },
  };
}

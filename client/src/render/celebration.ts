import type { FighterDef } from "../../../shared/types";
import { cellForAnim } from "../../../shared/gen/sprite";
import { cellImages, type CellImages } from "./sprite";
import { FONT, INK, PAPER, PENCIL, drawPaper } from "./paper";
import { VIEW_H, VIEW_W } from "./camera";
import { BEAT, OUTRO, celebrationLength, clipPlan, inkColour } from "./celebration-plan";
import { cueSeconds, ownCue, playCue, type CueVoice } from "../audio/fighter-sounds";
import { play } from "../audio/engine";
import * as S from "../audio/sounds";

/** Who celebrates and how it's written. */
export interface CelebrationSpec {
  /** The drawings that drop in: the winner, or a winning team. */
  fighters: FighterDef[];
  /** The big name: the fighter's, or the team's. */
  title: string;
  /** The small line under it (the player, or the team's fighters); "" for none. */
  sub: string;
  /** The marker ring and the underline; null samples the first fighter's own colour from its idle drawing. */
  ring: string | null;
  /** The ring when the drawing has no colour in it (all ink). */
  inkOnly: string;
  /** Whose win sound plays; null for none at all. */
  voice: FighterDef | null;
}

type Box = { x: number; y: number; w: number; h: number };

const rnd = (s: number): number => { const x = Math.sin(s * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const clamp = (x: number): number => Math.min(1, Math.max(0, x));
const ease = (x: number): number => 1 - Math.pow(1 - clamp(x), 3);
const back = (x: number): number => { x = clamp(x); const s = 2.2; return 1 + (s + 1) * Math.pow(x - 1, 3) + s * Math.pow(x - 1, 2); };

/** Where the fighters stand: the middle of the ring and the floor under them. */
export const CX = 705;
const CY = 630, FLOOR = 922, RING_R = 393;
/** The box one fighter's ink fits in. */
const FIT_H = 560, FIT_W = 520;

/** Where the name and the WINS! stamp go, in the view's coordinates. */
interface Lettering { left: number; base: number; width: number; stamp: { x: number; y: number } }
const WIDE: Lettering = { left: 105, base: 165, width: 1700, stamp: { x: 1500, y: 840 } };
/** A portrait page 1080 wide round the ring (a Short): the name over the ring, the stamp under the floor. */
const TALL: Lettering = { left: 215, base: -40, width: 980, stamp: { x: 760, y: 1130 } };

/** `scale`: cell pixels to view pixels, once its idle drawing has loaded. */
interface Drawn { def: FighterDef; idle: CellImages; pose: CellImages | null; scale: number | null }

/** The fighter's standing drawing and its win pose: the one its second pass chose for winning, or its taunt's; null for neither. */
export function winDrawings(def: FighterDef): { idle: string; pose: string | null } {
  const cells = def.sprite.cells as Record<string, string>;
  const pose = def.winCell && cells[def.winCell] ? cells[def.winCell] : def.moves.taunt && cells.taunt ? cells.taunt : null;
  return { idle: cells[cellForAnim(def, "idle")] ?? cells.idle, pose };
}

export function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * The win celebration: the fighter's idle drawing drops in over boiling speed lines, a marker ring in its colour
 * scribbles in behind it, it snaps into its win pose (its taunt's drawing without one; a hop with neither), its name writes itself in and WINS!
 * stamps down. Drawn in the 1920x1080 view's coordinates, into any box. Purely a picture: it reads nothing of a match.
 */
export class Celebration {
  t = 0;
  readonly length: number;
  private readonly drawn: Drawn[];
  private ring: string | null;
  /** Seconds into the fade to the result screen; null before it. */
  private out: number | null = null;
  private readonly calm = reducedMotion();
  private readonly voices: CueVoice[] = [];
  private readonly winClip: number | null;

  private readonly lettering: Lettering;

  constructor(private readonly spec: CelebrationSpec, private readonly audio = true, tall = false) {
    this.lettering = tall ? TALL : WIDE;
    this.drawn = spec.fighters.map((def) => {
      const d = winDrawings(def);
      return { def, idle: cellImages(d.idle), pose: d.pose ? cellImages(d.pose) : null, scale: null };
    });
    this.ring = spec.ring;
    const win = ownCue(spec.voice?.sounds?.win);
    this.winClip = win ? cueSeconds(win) : null;
    this.length = celebrationLength(this.winClip);
  }

  get done(): boolean { return this.out !== null && this.out >= OUTRO; }
  /** How much of the celebration covers what's under it. */
  get cover(): number { return this.out === null ? 1 : 1 - clamp(this.out / OUTRO); }

  /** Straight to the end: the voices fade and the picture fades out. */
  skip(): void {
    if (this.out !== null) return;
    this.out = 0;
    for (const v of this.voices) v.fade(0.25);
  }

  update(dt: number): void {
    if (this.out !== null) { this.out += dt; return; }
    const was = this.t;
    this.t += dt;
    const at = (beat: number) => was <= beat && this.t > beat;
    if (this.audio) this.cues(at);
    if (this.t >= this.length - OUTRO) this.out = this.t - (this.length - OUTRO);
  }

  private cues(at: (beat: number) => boolean): void {
    const voice = this.spec.voice, sounds = voice?.sounds;
    if (!voice) return;
    const clip = (name: string, beat: number): boolean => {
      const cue = sounds?.[name], secs = cue && cueSeconds(cue);
      if (!cue || !secs) return false;
      const plan = clipPlan(secs, beat, this.length);
      const v = playCue(cue, plan);
      if (v) this.voices.push(v);
      return !!v;
    };
    if (at(0) && this.winClip !== null) clip("win", 0);
    // a fighter with no win clip of its own lands with a thud and stamps with the game's sting
    if (at(BEAT.land) && this.winClip === null) play((v) => S.land(v, true), { vary: 0 });
    if (at(BEAT.stamp) && this.winClip === null) play(S.go, { vary: 0 });
  }

  /**
   * Draws into `box` (16:9, the view's shape); `fill` is what it papers over, in the same coordinates as the box (a
   * phone's match fills past the view to the screen's edges). `page`: the game's paper texture, for a full screen.
   */
  draw(ctx: CanvasRenderingContext2D, box: Box, fill: { x1: number; y1: number; x2: number; y2: number }, page: boolean): void {
    const t = this.t, k = box.w / VIEW_W;
    const boil = this.calm ? 0 : Math.floor(t * 12);
    ctx.save();
    ctx.globalAlpha *= this.cover;
    ctx.beginPath(); ctx.rect(fill.x1, fill.y1, fill.x2 - fill.x1, fill.y2 - fill.y1); ctx.clip();
    if (page) { ctx.save(); ctx.translate(fill.x1, fill.y1); drawPaper(ctx, fill.x2 - fill.x1, fill.y2 - fill.y1); ctx.restore(); }
    else { ctx.fillStyle = PAPER; ctx.fillRect(fill.x1, fill.y1, fill.x2 - fill.x1, fill.y2 - fill.y1); }
    ctx.translate(box.x, box.y);
    ctx.scale(k, k);
    const x1 = (fill.x1 - box.x) / k, y1 = (fill.y1 - box.y) / k, x2 = (fill.x2 - box.x) / k, y2 = (fill.y2 - box.y) / k;
    if (!page) this.grid(ctx, x1, y1, x2, y2);
    ctx.save();
    // the camera: a shake on the landing and on the stamp, then a slow push-in
    const shake = (beat: number, amt: number) => { const d = t - beat; return d > 0 && d < 0.25 ? amt * (1 - d / 0.25) : 0; };
    const sh = this.calm ? 0 : shake(BEAT.land, 21) + shake(BEAT.stamp + 0.15, 15);
    const zoom = this.calm ? 1 : 1 + ease((t - BEAT.pose) / 4) * 0.06;
    ctx.translate(VIEW_W / 2, VIEW_H / 2); ctx.scale(zoom, zoom);
    ctx.translate(-VIEW_W / 2 + (rnd(boil) - 0.5) * sh, -VIEW_H / 2 + (rnd(boil + 1) - 0.5) * sh);
    const ring = this.ringColour();
    const rx = Math.min(545, Math.max(RING_R, this.groupHalfWidth() + 130));
    this.burst(ctx, t, boil);
    this.swash(ctx, t, boil, ring, rx);
    this.sparkles(ctx, t, boil, rx);
    this.fighters(ctx, t);
    ctx.restore();
    this.title(ctx, t, boil, ring);
    if (t < 0.08 && !this.calm) { ctx.fillStyle = `rgba(255,255,255,${1 - t / 0.08})`; ctx.fillRect(x1, y1, x2 - x1, y2 - y1); }
    ctx.restore();
  }

  /** The squared paper of a box that isn't the game's page. */
  private grid(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number): void {
    ctx.strokeStyle = "rgba(100,105,103,0.1)"; ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (let x = Math.ceil(x1 / 48) * 48; x < x2; x += 48) { ctx.moveTo(x, y1); ctx.lineTo(x, y2); }
    for (let y = Math.ceil(y1 / 48) * 48; y < y2; y += 48) { ctx.moveTo(x1, y); ctx.lineTo(x2, y); }
    ctx.stroke();
  }

  private ringColour(): string {
    if (this.ring) return this.ring;
    const src = this.drawn[0]?.idle.src;
    if (!src) return this.spec.inkOnly;
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d", { willReadFrequently: true })!;
    g.drawImage(src, 0, 0, 64, 64);
    this.ring = inkColour(g.getImageData(0, 0, 64, 64).data) ?? this.spec.inkOnly;
    return this.ring;
  }

  /** Cell pixels to view pixels: the drawing fits its box, the idle and the pose at one scale so it keeps its size. */
  private cellScale(d: Drawn): number | null {
    if (d.scale !== null) return d.scale;
    if (!d.idle.bounds) return null;
    const fit = this.fit();
    let s = Infinity;
    for (const e of [d.idle, d.pose]) {
      const b = e?.bounds;
      if (b) s = Math.min(s, (FIT_H * fit) / (b[3] - b[1]), (FIT_W * fit) / (b[2] - b[0]));
    }
    d.scale = s;
    return s;
  }

  /** How big each of n fighters is drawn, against one alone. */
  private fit(): number {
    const n = this.drawn.length;
    return n === 1 ? 1 : n === 2 ? 0.72 : n === 3 ? 0.58 : 0.46;
  }

  private xOf(i: number): number {
    const n = this.drawn.length;
    return CX + (i - (n - 1) / 2) * FIT_W * this.fit() * 0.95;
  }

  private groupHalfWidth(): number {
    return this.drawn.length === 1 ? 0 : Math.abs(this.xOf(0) - CX) + (FIT_W * this.fit()) / 2;
  }

  /** Speed lines racing out from the fighter. */
  private burst(ctx: CanvasRenderingContext2D, t: number, boil: number): void {
    const grow = this.calm ? 1 : ease(t / 0.45);
    ctx.strokeStyle = INK;
    for (let i = 0; i < 44; i++) {
      const a = (i / 44) * Math.PI * 2 + rnd(i) * 0.08;
      const r0 = 450 + rnd(i + 9) * 90, len = (450 + rnd(i + 3) * 750) * grow;
      const pulse = this.calm ? 1 : 1 + Math.sin(t * 6 + i) * 0.04;
      wobbly(ctx, CX + Math.cos(a) * r0, CY + Math.sin(a) * r0, CX + Math.cos(a) * (r0 + len) * pulse, CY + Math.sin(a) * (r0 + len) * pulse, 3 + rnd(i + 20) * 7.5, boil * 100 + i * 13);
    }
  }

  /** A big marker ring in the fighter's colour, scribbled in. */
  private swash(ctx: CanvasRenderingContext2D, t: number, boil: number, colour: string, rx: number): void {
    const f = ease((t - 0.15) / 0.5);
    if (f <= 0) return;
    ctx.save(); ctx.strokeStyle = colour; ctx.globalAlpha *= 0.85; ctx.lineCap = "round"; ctx.lineJoin = "round";
    for (let k = 0; k < 3; k++) {
      ctx.beginPath();
      const steps = 60, grow = k * 13.5;
      for (let i = 0; i <= steps * f; i++) {
        const a = -Math.PI / 2 + (i / steps) * Math.PI * 2.1 + k * 0.4;
        const j = (rnd(boil * 7 + i + k * 99) - 0.5) * 15;
        const x = CX + Math.cos(a) * (rx + grow + j), y = CY + Math.sin(a) * (RING_R + grow + j) * 0.92;
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.lineWidth = 45 - k * 12; ctx.stroke();
    }
    ctx.restore();
  }

  private sparkles(ctx: CanvasRenderingContext2D, t: number, boil: number, rx: number): void {
    if (t < BEAT.pose) return;
    ctx.strokeStyle = INK;
    for (let i = 0; i < 7; i++) {
      const life = ((t - BEAT.pose) * 1.3 + rnd(i)) % 1;
      const a = rnd(i + 40) * Math.PI * 2, d = 1 + life * 0.3;
      const x = CX + Math.cos(a) * (rx - 18) * d, y = CY - 60 + Math.sin(a) * 300 * d;
      const r = 27 * Math.sin(life * Math.PI);
      wobbly(ctx, x - r, y, x + r, y, 6, boil * 5 + i); wobbly(ctx, x, y - r, x, y + r, 6, boil * 5 + i + 30);
    }
  }

  /** Each drops in, squashes on landing, then strikes its win pose with a tilt bounce (or hops, without one). */
  private fighters(ctx: CanvasRenderingContext2D, t0: number): void {
    this.drawn.forEach((d, i) => {
      const s = this.cellScale(d);
      const t = t0 - i * BEAT.stagger, x = this.xOf(i);
      const drop = ease(t / BEAT.land);
      // the floor shadow grows as it falls
      ctx.save(); ctx.fillStyle = "rgba(41,39,34,0.18)";
      ctx.beginPath(); ctx.ellipse(x, FLOOR + 4, 225 * this.fit() * (0.5 + 0.5 * drop), 27 * this.fit(), 0, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      if (s === null || t <= 0) return;
      let y = this.calm ? 0 : -(1 - drop) * 1050, sx = 1, sy = 1, rot = 0;
      const land = t - BEAT.land;
      if (!this.calm && land > 0 && land < 0.35) { const q = Math.sin((land / 0.35) * Math.PI) * Math.exp(-land * 6); sx = 1 + q * 0.35; sy = 1 - q * 0.3; }
      const pose = d.pose?.src ? d.pose : null;
      const posed = t >= BEAT.pose;
      if (posed && !this.calm) {
        const p = t - BEAT.pose, b = back(p / 0.35);
        sx *= 0.85 + 0.15 * b; sy *= 0.85 + 0.15 * b;
        rot = Math.sin(p * 2.2) * 0.035 + (1 - b) * -0.25;
        // no pose to strike: a hop instead of the snap
        if (!pose && p < 0.45) y -= Math.sin((p / 0.45) * Math.PI) * 120;
        y += Math.sin(p * 3.4) * 9;
      } else if (t > 0.7 && !this.calm) {
        const q = clamp((t - 0.7) / 0.35); sx *= 1 + q * 0.12; sy *= 1 - q * 0.12; // the wind-up crouch
      }
      const e = posed && pose ? pose : d.idle;
      if (!e.src || !e.bounds) return;
      const [x0, , x1, y1] = e.bounds;
      ctx.save();
      if (this.calm) ctx.globalAlpha *= clamp(t / 0.3);
      ctx.translate(x, FLOOR + y); ctx.rotate(rot); ctx.scale(sx * s, sy * s);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(e.src, -(x0 + x1) / 2, -y1);
      ctx.restore();
    });
  }

  /** The name writes itself in, letter by letter, over an underline in the ring's colour; then WINS! stamps down. */
  private title(ctx: CanvasRenderingContext2D, t: number, boil: number, colour: string): void {
    const name = this.spec.title, per = 0.045, { left, base, width, stamp } = this.lettering;
    ctx.save(); ctx.textBaseline = "alphabetic";
    let size = 126;
    ctx.font = `${size}px ${FONT}`;
    const full = ctx.measureText(name).width;
    if (full > width) { size *= width / full; ctx.font = `${size}px ${FONT}`; }
    ctx.fillStyle = INK; ctx.strokeStyle = PAPER; ctx.lineJoin = "round"; ctx.lineWidth = size / 6;
    let x = left;
    for (let i = 0; i < name.length; i++) {
      const p = clamp((t - BEAT.name - i * per) / 0.12);
      if (p <= 0) break;
      const ch = name[i], w = ctx.measureText(ch).width;
      ctx.save(); ctx.globalAlpha *= p;
      ctx.translate(x + w / 2, base + (1 - p) * -45 + (rnd(boil * 3 + i) - 0.5) * 4.5); ctx.rotate((rnd(i + 5) - 0.5) * 0.12);
      ctx.strokeText(ch, -w / 2, 0); ctx.fillText(ch, -w / 2, 0);
      ctx.restore();
      x += w;
    }
    const u = clamp((t - BEAT.name - name.length * per) / 0.25);
    const line = base + size * 0.26;
    if (u > 0) { ctx.strokeStyle = colour; wobbly(ctx, left, line, left + (x - left) * u, line + 4, 15, boil * 31); }
    if (this.spec.sub && u > 0) {
      ctx.save(); ctx.globalAlpha *= u; ctx.font = `48px ${FONT}`; ctx.fillStyle = PENCIL; ctx.strokeStyle = PAPER; ctx.lineWidth = 10;
      ctx.strokeText(this.spec.sub, left + 6, line + 62, 1000); ctx.fillText(this.spec.sub, left + 6, line + 62, 1000);
      ctx.restore();
    }
    const st = t - BEAT.stamp;
    if (st > 0) {
      const q = this.calm ? 1 : st < 0.18 ? 2.6 - 1.6 * ease(st / 0.18) : 1 + Math.sin((st - 0.18) * 30) * Math.exp(-(st - 0.18) * 10) * 0.08;
      ctx.translate(stamp.x, stamp.y); ctx.rotate(-0.12); ctx.scale(q, q);
      if (this.calm) ctx.globalAlpha *= clamp(st / 0.25);
      ctx.font = `225px ${FONT}`;
      ctx.lineWidth = 24; ctx.strokeStyle = PAPER; ctx.strokeText("WINS!", -285, 75);
      ctx.fillStyle = INK; ctx.fillText("WINS!", -285, 75);
      // ink splats where it hit
      if (st > 0.15) for (let i = 0; i < 9; i++) {
        const a = rnd(i * 7) * Math.PI * 2, d = 300 + rnd(i * 3) * 90 * (this.calm ? 1 : ease((st - 0.15) / 0.2));
        ctx.beginPath(); ctx.arc(Math.cos(a) * d * 0.9, Math.sin(a) * d * 0.45, 7.5 + rnd(i) * 13.5, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.restore();
  }
}

/** A hand-drawn line: eight jittered segments, the jitter fixed by `seed` (the boil). */
function wobbly(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, w: number, seed: number): void {
  ctx.beginPath();
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    const x = x1 + (x2 - x1) * t + (rnd(seed + i) - 0.5) * w * 0.9, y = y1 + (y2 - y1) * t + (rnd(seed + i + 50) - 0.5) * w * 0.9;
    if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  }
  ctx.lineWidth = w; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.stroke();
}

import { FONT, INK, PAPER, inkLine, inkRect, noise } from "./paper";

/** A move's name popped over a clip in the game's hand: a paper slip, ink lettering, the fighter's marker under it. */
export interface Callout { text: string; x: number; y: number; rot: number; scale: number; color: string; alpha: number }

/**
 * What a promo clip draws over a frame of the fight, in the frame's own pixels (the preview's shot canvas). Nothing of
 * the game's UI: effects that cut the footage the way an editor would, in the game's ink.
 */
export interface ClipOverlay {
  /** Paper-white over the frame, 0..1: an impact. */
  flash?: number;
  /** The frame as a negative (paper goes to night, ink to chalk): the impact frame of a knockout blow. */
  invert?: boolean;
  /** Ink focus lines from the frame's edges toward (x, y), k 0..1 how far in they reach; `seed` re-draws them. */
  speed?: { x: number; y: number; k: number; seed: number };
  callouts?: Callout[];
}

export function drawClipOverlay(ctx: CanvasRenderingContext2D, w: number, h: number, o: ClipOverlay): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (o.speed && o.speed.k > 0) focusLines(ctx, w, h, o.speed);
  if (o.invert) {
    ctx.globalCompositeOperation = "difference";
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = "source-over";
  }
  if (o.flash && o.flash > 0) {
    ctx.globalAlpha = Math.min(1, o.flash);
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, w, h);
    ctx.globalAlpha = 1;
  }
  for (const c of o.callouts ?? []) callout(ctx, w, c);
  ctx.restore();
}

/** Tapered ink wedges from outside the frame to a ring round the focus, like a manga panel's. */
function focusLines(ctx: CanvasRenderingContext2D, w: number, h: number, s: { x: number; y: number; k: number; seed: number }): void {
  const far = Math.hypot(w, h);
  const inner = far * (0.62 - 0.32 * s.k);
  const n = 90;
  ctx.fillStyle = INK;
  for (let i = 0; i < n; i++) {
    const r1 = noise(s.seed * 977 + i * 7), r2 = noise(s.seed * 977 + i * 7 + 1), r3 = noise(s.seed * 977 + i * 7 + 2);
    if (r3 > 0.55 + 0.4 * s.k) continue;
    const a = ((i + r1 * 0.8) / n) * Math.PI * 2;
    const start = inner * (1 + r2 * 0.35), width = (2 + r3 * 7) * (0.5 + s.k);
    const cx = Math.cos(a), cy = Math.sin(a), px = -cy, py = cx;
    ctx.globalAlpha = 0.35 + 0.5 * s.k * (1 - r2 * 0.5);
    ctx.beginPath();
    ctx.moveTo(s.x + cx * start, s.y + cy * start);
    ctx.lineTo(s.x + cx * far + px * width, s.y + cy * far + py * width);
    ctx.lineTo(s.x + cx * far - px * width, s.y + cy * far - py * width);
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function callout(ctx: CanvasRenderingContext2D, w: number, c: Callout): void {
  if (c.alpha <= 0) return;
  const size = 74;
  ctx.save();
  ctx.font = `700 ${size}px ${FONT}`;
  const tw = Math.min(ctx.measureText(c.text).width, w * 0.8);
  const pw = tw + 64, ph = size + 34;
  ctx.globalAlpha = c.alpha;
  ctx.translate(c.x, c.y);
  ctx.rotate(c.rot);
  ctx.scale(c.scale, c.scale);
  ctx.fillStyle = "rgba(41,39,34,0.22)";
  ctx.fillRect(-pw / 2 + 8, -ph / 2 + 10, pw, ph);
  ctx.fillStyle = PAPER;
  ctx.fillRect(-pw / 2, -ph / 2, pw, ph);
  inkRect(ctx, -pw / 2, -ph / 2, pw, ph, INK, 3.5);
  const seed = c.text.length * 31 + c.text.charCodeAt(0);
  inkLine(ctx, -tw / 2, ph / 2 - 22, tw / 2 + 6, ph / 2 - 26, c.color, 9, seed);
  ctx.fillStyle = INK;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(c.text, 0, -4, tw);
  ctx.restore();
}

import { inkLine, inkRect, PAPER, PENCIL } from "../render/paper";
import { DAILY_GIFT } from "../../../server/progression";
import type { GeneratorStanding, LibraryEntry } from "../../../shared/account";
import { myLibrary } from "../fighters";
import { INK, title } from "./ui";
import { drawImageIn } from "./images";
import { wrapped } from "./text";
import { drawFighterPortrait } from "./portrait";
import { portraitLoad } from "../gen";
import { roster } from "../../../shared/fighters/index";
import { etaWords, generationProgress } from "./generation-progress";

export const RED = "#c0392b";

export type ArtSource = Pick<LibraryEntry, "id" | "status" | "bundleUrl" | "drawingUrl">;

/**
 * The drawing, or once the character generator is done the fighter itself idling (big enough, with the original
 * drawing pinned to its corner). Until its bundle has loaded, a ready character shows its drawing.
 */
const FADE_MS = 300, LOADING_ALPHA = 0.45;

/** How many rows below what's on screen a grid starts loading fighters, so they're ready when scrolled to. */
export const PRELOAD_ROWS = 2;

/** Starts loading a card's fighter without drawing it. */
export function preloadArt(ch: ArtSource): void {
  if (ch.status === "ready" && ch.bundleUrl) portraitLoad(ch.bundleUrl);
}

export function drawCharacterArt(ctx: CanvasRenderingContext2D, ch: ArtSource | null, x: number, y: number, size: number, t: number, picked = false): void {
  if (!ch) { drawImageIn(ctx, null, x, y, size, "—"); inkRect(ctx, x, y, size, size, PENCIL, 1.2); return; }
  const load = ch.status === "ready" && ch.bundleUrl ? portraitLoad(ch.bundleUrl) : null;
  const def = load?.state === "ready" ? roster[ch.id] : null;
  const loading = !!load && load.state === "loading";
  // while its fighter loads the card shows the drawing, faint, then the fighter fades in over it rather than popping
  const shown = def ? Math.min(1, (performance.now() - load!.readyAt) / FADE_MS) : 0;
  drawImageIn(ctx, null, x, y, size);
  if (shown < 1) {
    ctx.save();
    if (loading || def) ctx.globalAlpha *= LOADING_ALPHA * (1 - shown);
    drawImageIn(ctx, ch.drawingUrl, x, y, size, ch.status === "failed" ? "no drawing" : "");
    ctx.restore();
  }
  if (def) {
    const pad = size * 0.08;
    ctx.save();
    ctx.globalAlpha *= shown;
    drawFighterPortrait(ctx, def, `art@${Math.round(x)},${Math.round(y)}`, { x: x + pad, y: y + pad, w: size - pad * 2, h: size - pad * 2 }, { picked });
    ctx.restore();
  }
  inkRect(ctx, x, y, size, size, INK, 1.6);
  if (def && size >= 200) {
    const inset = Math.round(size * 0.27);
    ctx.save();
    ctx.translate(x - size * 0.07, y - size * 0.07);
    ctx.rotate(-0.04);
    drawImageIn(ctx, ch.drawingUrl, 0, 0, inset);
    inkRect(ctx, 0, 0, inset, inset, INK, 1.6);
    ctx.restore();
  }
  if (ch.status === "generating" || ch.status === "queued" || loading) {
    // a pencil sweeping across while it's being made, or while its fighter loads
    const band = size * 0.3, bx = x - band + ((t * 0.4) % 1) * (size + band);
    const g = ctx.createLinearGradient(bx, 0, bx + band, 0);
    g.addColorStop(0, "rgba(119,114,103,0)"); g.addColorStop(0.5, "rgba(119,114,103,0.16)"); g.addColorStop(1, "rgba(119,114,103,0)");
    ctx.save();
    ctx.beginPath(); ctx.rect(x, y, size, size); ctx.clip();
    ctx.fillStyle = g;
    ctx.fillRect(bx, y, band, size);
    ctx.restore();
  }
}

/** The day a character was made, in the player's own time zone: "Dec 12, 2026". */
export function madeOn(at: number): string {
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** When the character generator opens again, in the player's own time: "Friday at 11 AM". */
export function reopenTime(at: number): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString(undefined, d.getMinutes() ? { hour: "numeric", minute: "2-digit" } : { hour: "numeric" });
  return `${d.toLocaleDateString(undefined, { weekday: "long" })} at ${time}`;
}

function soon(at: number): string {
  const min = Math.max(1, Math.ceil((at - Date.now()) / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  return `${h} hour${h === 1 ? "" : "s"}`;
}

/**
 * What players read while the generator agent's account is out of usage (resting kind "unavailable"). It reads like any
 * online game being down for a while: never "paused", "limit" or "reset". `back` is the rounded time from backWhen.
 */
const UNAVAILABLE = {
  queued: "Character creation is temporarily unavailable",
  below: (back: string | null) => `your drawing is saved and will be made when it's back${back ? `, ${back}` : ""}`,
  tag: "unavailable",
  sent: "Character creation is temporarily unavailable: yours is saved and will be made when it's back",
  title: "TEMPORARILY UNAVAILABLE",
  short: "character creation is temporarily unavailable",
  draw: "Draw one now: it's saved and will be made when it's back.",
  waiting: "saved and will be made when it's back.",
};

/** When something comes back, roughly, in the player's own day: "in a few hours", "tonight", "tomorrow"; null when unknown or past. */
export function backWhen(until: number | null, now = Date.now()): string | null {
  if (until === null || until <= now) return null;
  const h = (until - now) / 3_600_000;
  if (h < 1.5) return "in about an hour";
  if (h < 5) return "in a few hours";
  const day = (t: number) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const days = Math.round((day(until) - day(now)) / 86_400_000);
  if (days === 0) return new Date(until).getHours() >= 17 ? "tonight" : "later today";
  if (days === 1) return "tomorrow";
  return `on ${new Date(until).toLocaleDateString(undefined, { weekday: "long" })}`;
}

const characters = (n: number): string => `${n} new character${n === 1 ? "" : "s"}`;

/**
 * What the character generator says to a player before they draw. `short` is one line (the title menu, the library); `title` and
 * `text` are the creator's. `blocked`: they can't send one now, and `text` says when they can.
 */
export function standingWords(st: GeneratorStanding): { title: string | null; text: string; short: string; blocked: boolean } {
  const r = st.resting, offline = r?.kind === "offline", down = r?.kind === "unavailable";
  const restTitle = offline ? "NEW CHARACTERS ARE ON A BREAK" : down ? UNAVAILABLE.title : "NEW CHARACTERS ARE PAUSED";
  const rest = r?.kind === "paused" ? r.reason : r?.kind === "week" ? `They're back ${reopenTime(r.until)}.` : "";
  const restShort = offline ? "new characters are on a break" : down ? UNAVAILABLE.short : r?.kind === "week" ? `new characters are paused until ${reopenTime(r.until)}` : "new characters are paused";
  const yours = st.waiting === 1 ? "Your drawing is" : "Your drawings are";
  const signIn = `Sign in and you get ${DAILY_GIFT.player} drawings every day.`;
  switch (st.wall) {
    case "empty": return {
      title: "OUT OF DRAWINGS", blocked: true,
      text: `Finish BOUNTIES to earn more${st.moreAt ? `, or come back in ${soon(st.moreAt)} for ${st.kind === "guest" ? DAILY_GIFT.guest : DAILY_GIFT.player} more` : ""}.`,
      short: "out of drawings: bounties earn more",
    };
    case "network": return { title: "SIGN IN FOR MORE", text: `Guests here have made today's characters. ${signIn}`, short: "sign in to draw more", blocked: true };
    case "waiting": return {
      title: restTitle, blocked: true,
      text: offline ? `${yours} saved and will be made when it's back.` : down ? `${yours} ${UNAVAILABLE.waiting}` : `${rest} ${yours} waiting in line.`,
      short: `${restShort}: yours is ${offline || down ? "saved" : "waiting"}`,
    };
    case null: break;
  }
  if (r) return {
    title: restTitle, short: restShort, blocked: false,
    text: offline ? "Draw one now: it's saved and will be made when they're back." : down ? UNAVAILABLE.draw : `${rest} Draw one now and it'll be created ${r.kind === "week" ? "then" : "when they're back"}.`,
  };
  const own = `${st.left} drawing${st.left === 1 ? "" : "s"} left`;
  const left = !st.bonus ? own : st.left ? `${own} + ${st.bonus} bonus` : `${st.bonus} bonus character${st.bonus === 1 ? "" : "s"} left`;
  return { title: null, text: left, short: left, blocked: false };
}

/**
 * A drawing waiting while the character generator rests, in words: `queued` stands in for its progress, with `below` under it on
 * the generating screen; `tag` is the title menu's word on CREATE; `sent` is the describe page's line about sending one.
 */
export function restWords(r: NonNullable<GeneratorStanding["resting"]>): { queued: string; below: string; tag: string; sent: string } {
  switch (r.kind) {
    case "offline": return { queued: "New characters are on a break", below: "your drawing is saved and will be made when it's back", tag: "on a break", sent: "New characters are on a break: this one is saved and will be made when they're back" };
    case "unavailable": return { queued: UNAVAILABLE.queued, below: UNAVAILABLE.below(backWhen(r.until)), tag: UNAVAILABLE.tag, sent: UNAVAILABLE.sent };
    case "paused": return { queued: "Waiting in line", below: r.reason, tag: "paused", sent: "New characters are paused: this one waits in line until they're back" };
    case "week": return { queued: "Waiting in line", below: `back ${reopenTime(r.until)}`, tag: "paused", sent: `New characters are paused: this one waits in line until they're back ${reopenTime(r.until)}` };
  }
}

/** What the character generator is doing with it, in words; null once it's a fighter. */
export function characterStatus(ch: Pick<LibraryEntry, "status" | "stage" | "stageAt" | "error">, t: number): { text: string; color: string } | null {
  const dots = ".".repeat(1 + (Math.floor(t * 2) % 3));
  if (ch.status === "ready") return null;
  if (ch.status === "failed") return { text: ch.error ?? "couldn't be made", color: RED };
  const resting = myLibrary.standing?.resting;
  if (ch.status === "queued") return { text: `${resting ? restWords(resting).queued : generationProgress(ch).label}${dots}`, color: PENCIL };
  return { text: `${generationProgress(ch).label}${dots}`, color: INK };
}

/** One character as MY CHARACTERS shows it: the art, its name (or what the character generator is doing) under it, a box when focused. */
export function drawCharacterCell(ctx: CanvasRenderingContext2D, e: ArtSource & Pick<LibraryEntry, "name" | "stage" | "stageAt" | "error" | "polishing">, x: number, y: number, size: number, t: number, focused: boolean): void {
  drawCharacterArt(ctx, e, x, y, size, t, focused);
  if (e.polishing && e.status === "ready") drawStillPolishing(ctx, x + size * 0.66, y + size * 0.9, size * 0.15, t);
  if (focused) {
    ctx.save(); ctx.strokeStyle = INK; ctx.lineWidth = Math.max(4, size / 40);
    ctx.strokeRect(x - 8, y - 8, size + 16, size + 16);
    ctx.restore();
  }
  const cx = x + size / 2, ty = y + size + Math.round(size * 0.16);
  const status = characterStatus(e, t);
  if (!status) { title(ctx, e.name ?? "?", cx, ty, Math.round(size * 0.136), INK, "center", size + 20); return; }
  const eta = e.status === "generating" ? generationProgress(e).etaS : null;
  const lines = wrapped(ctx, e.status === "failed" ? "failed" : status.text, cx, ty, size + 20, Math.round(size * 0.096), status.color, eta === null ? 2 : 1);
  if (eta !== null) wrapped(ctx, etaWords(eta), cx, ty + lines + Math.round(size * 0.02), size + 20, Math.round(size * 0.08), PENCIL, 1);
}

/** A favorite's star, centred on (cx, cy). */
export function drawFavoriteStar(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5, d = i % 2 ? r * 0.45 : r;
    ctx.lineTo(cx + Math.cos(a) * d, cy + Math.sin(a) * d);
  }
  ctx.closePath();
  ctx.fillStyle = "#f2c230"; ctx.fill();
  ctx.lineWidth = Math.max(1.5, r / 8); ctx.strokeStyle = INK; ctx.stroke();
  ctx.restore();
}

/**
 * A pencil still scribbling a short line: the character is being improved. `size` is the pencil's length; (x, y) is
 * where the line starts, the pencil works rightward from there.
 */
export function drawStillPolishing(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, time: number): void {
  const span = size * 1.1, cycle = 1.8, p = (time % cycle) / cycle;
  // the line grows, holds, and fades as the pencil goes back to start it again
  const drawn = Math.min(1, p / 0.7), fade = p < 0.85 ? 1 : 1 - (p - 0.85) / 0.15;
  const wave = (u: number): number => Math.sin(u * 22) * size * 0.08 + Math.sin(u * 7 + 1) * size * 0.04;
  ctx.save();
  ctx.globalAlpha *= fade;
  ctx.strokeStyle = PENCIL; ctx.lineWidth = Math.max(1.5, size * 0.06); ctx.lineCap = "round"; ctx.lineJoin = "round";
  ctx.beginPath();
  for (let i = 0; i <= 24 * drawn; i++) { const u = i / 24; ctx.lineTo(x + u * span, y + wave(u)); }
  ctx.stroke();
  ctx.restore();
  // the pencil, its tip on the end of the line, leaning back, wiggling as it writes
  const tipX = x + span * drawn, tipY = y + wave(drawn);
  const lean = -0.95 + Math.sin(time * 18) * 0.06;
  const len = size, thick = size * 0.2;
  ctx.save();
  ctx.translate(tipX, tipY);
  ctx.rotate(lean);
  ctx.fillStyle = PAPER;
  ctx.beginPath();
  ctx.moveTo(0, 0); ctx.lineTo(thick * 1.3, -thick / 2); ctx.lineTo(len, -thick / 2); ctx.lineTo(len, thick / 2); ctx.lineTo(thick * 1.3, thick / 2); ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = INK; ctx.lineWidth = Math.max(1.2, size * 0.05); ctx.lineJoin = "round";
  ctx.stroke();
  // the lead, the end of the wood and the eraser's band
  ctx.fillStyle = INK;
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(thick * 0.45, -thick * 0.17); ctx.lineTo(thick * 0.45, thick * 0.17); ctx.closePath(); ctx.fill();
  inkLine(ctx, thick * 1.3, -thick / 2, thick * 1.3, thick / 2, INK, Math.max(1, size * 0.04));
  inkLine(ctx, len * 0.82, -thick / 2, len * 0.82, thick / 2, INK, Math.max(1, size * 0.04));
  ctx.restore();
}

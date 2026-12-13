import { VIEW_W } from "../render/camera";
import { INK, PENCIL, paperCard } from "../render/paper";
import { myLibrary, refreshLibrary } from "../fighters";
import { fighterLoad } from "../gen";
import { account } from "../account";
import { bindingsOf, keyName } from "../input/bindings";
import { roster } from "../../../shared/fighters/index";
import type { LibraryEntry } from "../../../shared/account";
import { drawImageIn } from "./images";
import { grow, keysInHand, label, title, type Screen } from "./ui";
import { LoadingScreen } from "./loading";
import { VersusScreen } from "./versus";

/**
 * A character the character generator is still improving (its second pass: sounds and a taunt) plays already; a pencil
 * still scribbling beside it says so. While any of the player's are, the library is fetched every POLL_S. When one
 * lands, its new bundle is loaded (never during a match: the roster holds one version of a character) and, if it
 * brought a taunt, a little card says so once.
 */
const POLL_S = 10;
const NOTE_S = 7;
/** Per player, the characters seen being improved and not yet seen done: across reloads, so the news isn't missed. */
const AWAITING = "sketchbattle.polishing";

let sincePoll = 0;
let t = 0;
let note: { entry: LibraryEntry; t: number } | null = null;
const loading = new Set<string>();

type Stored = Record<string, string[]>;
const stored = (): Stored => JSON.parse(localStorage.getItem(AWAITING) ?? "{}") as Stored;
function awaiting(): string[] {
  const id = account.player?.id;
  return id ? stored()[id] ?? [] : [];
}
function setAwaiting(ids: string[]): void {
  const id = account.player?.id;
  if (!id) return;
  const all = stored();
  if (ids.length) all[id] = ids; else delete all[id];
  localStorage.setItem(AWAITING, JSON.stringify(all));
}

/** A match, or the wait for one: nothing loads or pops up over it. */
const busy = (s: Screen): boolean => s instanceof VersusScreen || s instanceof LoadingScreen;

/** Every tick: polls while anything is being improved, and picks up what's done. */
export function polishTick(dt: number, screen: Screen): void {
  t += dt;
  const entries = myLibrary.entries;
  if (!entries) return;
  const own = entries.filter((e) => !e.saved && !e.starter);
  if (own.some((e) => e.polishing)) {
    sincePoll += dt;
    if (sincePoll >= POLL_S && !myLibrary.loading) { sincePoll = 0; void refreshLibrary(); }
  }
  const was = awaiting();
  const now = [...new Set([...was, ...own.filter((e) => e.polishing).map((e) => e.id)])];
  if (now.length !== was.length) setAwaiting(now);
  if (busy(screen)) return;
  for (const id of now) {
    const e = own.find((x) => x.id === id);
    if (!e || e.status !== "ready" || !e.bundleUrl) { setAwaiting(awaiting().filter((x) => x !== id)); continue; }
    if (e.polishing || loading.has(id)) continue;
    loading.add(id);
    const load = fighterLoad(e.bundleUrl);
    load.promise.then(() => {
      loading.delete(id);
      setAwaiting(awaiting().filter((x) => x !== id));
      if (load.state === "ready" && roster[id]?.moves.taunt) note = { entry: e, t: 0 };
    });
  }
  if (note) note.t += dt;
  if (note && note.t > NOTE_S) note = null;
}

/** The "has a taunt now" card, over the top right of any screen but a match. */
export function polishDraw(ctx: CanvasRenderingContext2D, screen: Screen): void {
  if (!note || busy(screen)) return;
  const k = grow(1, 0.5), w = 420 * k, h = 150 * k, x = VIEW_W - w - 40, y = 40;
  const slide = Math.min(1, note.t * 3, (NOTE_S - note.t) * 2);
  ctx.save();
  ctx.globalAlpha = Math.max(0, slide);
  ctx.translate(0, (1 - slide) * -30);
  paperCard(ctx, x, y, w, h);
  const art = h - 24 * k, url = roster[note.entry.id]?.sprite.cells.taunt ?? null;
  drawImageIn(ctx, url, x + 12 * k, y + 12 * k, art);
  const tx = x + art + 30 * k, tw = w - art - 44 * k;
  title(ctx, note.entry.name ?? "?", tx, y + 52 * k, 34 * k, INK, "left", tw);
  label(ctx, "can taunt now", tx, y + 88 * k, 26 * k, INK, "left", 700, tw);
  const key = bindingsOf("kb1").taunt[0];
  if (keysInHand() && key) label(ctx, `press ${keyName(key)}`, tx, y + 122 * k, 24 * k, PENCIL, "left", 700, tw);
  ctx.restore();
}

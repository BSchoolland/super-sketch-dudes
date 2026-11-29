import { VIEW_H, VIEW_W } from "../render/camera";
import { PENCIL } from "../render/paper";
import type { DeviceId, MenuInput } from "../input/devices";
import { consumeTaps } from "../input/pointer";
import { sfx } from "../audio/audio";
import { mapForgeApi, myForgedMaps, refreshForgedMaps, thumbOf, type MapEntry } from "../mapforge/api";
import { loadForgedMap } from "../mapforge/load";
import { backRect, bg, card, grow, label, small, title, type Screen, INK } from "./ui";
import { ButtonMenu, type Button } from "./buttons";
import { RED } from "./character";
import type { Nav } from "./nav";
import { ScrollView, type Rect } from "./scroll";

const COLS = 3, W = 520, H = 440, GAP = 40, TOP = 140, BOTTOM = VIEW_H - 180;
const X0 = (VIEW_W - (COLS * W + (COLS - 1) * GAP)) / 2;
/** How often the list is asked again while a map is being made. */
const POLL_S = 4;

/** What a map's card says about where it's at, in the game's own words (never the plumbing). */
function statusWords(m: MapEntry): { text: string; color: string } {
  switch (m.status) {
    case "queued": return { text: "waiting in line", color: PENCIL };
    case "judging": return { text: "being checked", color: PENCIL };
    case "forging": return { text: m.stage ? `being made: ${m.stage}` : "being made", color: PENCIL };
    case "ready": return { text: "ready to play", color: INK };
    case "blocked": return { text: m.error ?? "this map can't be made", color: RED };
    default: return { text: m.error ?? "something went wrong", color: RED };
  }
}

/**
 * MAPS: the maps this player drew, as cards with their drawing and how each is coming along; DRAW A MAP; on a ready
 * map PLAY (it goes into the stage list), on a failed one TRY AGAIN; DELETE asks twice.
 */
export class MapsScreen implements Screen {
  t = 0;
  private menu = new ButtonMenu();
  private scroll = new ScrollView({ x: X0, y: TOP, w: COLS * W + (COLS - 1) * GAP, h: BOTTOM - TOP });
  private followed = -1;
  private deleteArmed = -Infinity;
  private polledAt = 0;
  private problem = "";
  private busy = false;
  /** Whatever the player is pressing buttons with, so PLAY hands them the same controls. */
  private device: DeviceId = "kb1";

  constructor(private nav: Nav) {}

  enter(): void { void refreshForgedMaps(); }

  private get maps(): MapEntry[] { return myForgedMaps.maps ?? []; }

  private cell(i: number): Rect {
    return { x: X0 + (i % COLS) * (W + GAP), y: GAP / 2 + Math.floor(i / COLS) * (H + GAP), w: W, h: H };
  }

  private buttons(): Button[] {
    const maps = this.maps;
    const b: Button[] = maps.map((_, i) => this.scroll.button(`m${i}`, this.cell(i)));
    const f = this.menu.focus < maps.length ? maps[this.menu.focus] : null;
    if (myForgedMaps.canMake) b.push({ id: "new", x: 320, y: VIEW_H - 150, w: 440, h: 110, text: "DRAW A MAP", size: 44 });
    if (f && myForgedMaps.canMake) b.push({ id: "copy", x: VIEW_W - 960, y: VIEW_H - 130, w: 280, h: 90, text: "COPY & EDIT", size: 30, disabled: this.busy });
    if (f?.status === "ready") b.push({ id: "play", x: VIEW_W - 640, y: VIEW_H - 130, w: 280, h: 90, text: "PLAY", size: 38, disabled: this.busy });
    if (f?.status === "failed") b.push({ id: "retry", x: VIEW_W - 640, y: VIEW_H - 130, w: 280, h: 90, text: "TRY AGAIN", size: 34 });
    if (f) b.push({ id: "delete", x: VIEW_W - 320, y: VIEW_H - 130, w: 280, h: 90, text: this.t - this.deleteArmed < 3 ? "SURE?" : "DELETE", size: 34 });
    b.push(small() ? { id: "back", ...backRect(), text: "BACK", size: 40 } : { id: "back", x: 40, y: VIEW_H - 130, w: 240, h: 90, text: "BACK", size: 40 });
    return b;
  }

  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    if (this.nextScreen) { const next = this.nextScreen; this.nextScreen = null; return next; }
    if (m.from) this.device = m.from;
    if (this.maps.some((x) => x.status === "queued" || x.status === "judging" || x.status === "forging") && this.t - this.polledAt > POLL_S) {
      this.polledAt = this.t;
      void refreshForgedMaps();
    }
    const buttons = this.buttons();
    const focused = this.menu.focus < this.maps.length ? this.maps[this.menu.focus] : null;
    const pressed = this.menu.update(buttons, this.menu.grid(m, COLS, this.maps.length, buttons.length), consumeTaps());
    this.scroll.tick(dt, Math.ceil(this.maps.length / COLS) * (H + GAP));
    const f = this.menu.focus;
    if (f !== this.followed || m.up || m.down || m.left || m.right) {
      this.followed = f;
      if (f < this.maps.length) { const c = this.cell(f); this.scroll.reveal(c.y, c.y + H); }
    }
    if (pressed === "new") return this.nav.mapDraw();
    if (pressed === "back" || m.back) { sfx.menuBack(); return this.nav.title(); }
    if (pressed === "delete" && focused) {
      if (this.t - this.deleteArmed < 3) this.act(() => mapForgeApi.remove(focused.id));
      else this.deleteArmed = this.t;
    }
    if (pressed === "retry" && focused) this.act(() => mapForgeApi.retry(focused.id));
    if (pressed === "copy" && focused) this.copy(focused);
    if (pressed === "play" && focused?.bundleUrl) this.play(focused);
    return null;
  }

  /** Loads the map and starts a match on it straight away: the player's newest fighter against a CPU. */
  private play(m: MapEntry): void {
    this.busy = true;
    loadForgedMap(m.bundleUrl!, m.id).then(
      () => { this.busy = false; sfx.menuConfirm(); this.nextScreen = this.nav.playMap(m.id, this.device, () => this.nav.maps()); },
      (error: unknown) => {
        this.busy = false;
        console.error(`map ${m.id} failed to load`, error);
        this.problem = "That map didn't load. Try again in a moment.";
      },
    );
  }
  /** Where PLAY goes once the map has loaded. */
  private nextScreen: Screen | null = null;

  /** Opens the pad on a copy of the map: what it was drawn and written with. */
  private copy(m: MapEntry): void {
    this.busy = true;
    mapForgeApi.source(m.id).then(
      (source) => { this.busy = false; sfx.menuConfirm(); this.nextScreen = this.nav.mapDraw(source); },
      (error: unknown) => {
        this.busy = false;
        console.error(`map ${m.id}: its drawing didn't load`, error);
        this.problem = "That map's drawing didn't load. Try again in a moment.";
      },
    );
  }

  private act(call: () => Promise<unknown>): void {
    this.deleteArmed = -Infinity;
    call().then(
      () => { sfx.menuConfirm(); void refreshForgedMaps(); },
      (error: unknown) => { console.error("map action failed", error); this.problem = "That didn't work. Try again in a moment."; },
    );
  }

  draw(ctx: CanvasRenderingContext2D): void {
    bg(ctx, this.t);
    title(ctx, "MAPS", VIEW_W / 2, 100, 72);
    const buttons = this.buttons();
    if (!myForgedMaps.maps) label(ctx, "…", VIEW_W / 2, 500, 60, PENCIL);
    else if (!this.maps.length) label(ctx, "nothing here yet: draw your first map", VIEW_W / 2, 480, 40, PENCIL);
    const focus = this.menu.focus;
    this.scroll.draw(ctx, () => this.maps.forEach((m, i) => {
      const c = this.cell(i);
      if (!this.scroll.shows(c.y, H)) return;
      const y = this.scroll.at(c.y);
      card(ctx, c.x, y, W, H, INK, i === focus);
      const img = thumbOf(m), tw = W - 24, th = tw / 1.6;
      if (img) ctx.drawImage(img, c.x + 12, y + 12, tw, th);
      title(ctx, m.name, c.x + W / 2, y + th + 56, grow(32, 12), INK, "center", W - 30);
      const s = statusWords(m);
      label(ctx, s.text, c.x + W / 2, y + th + 94, grow(24, 10), s.color, "center", 500, W - 30);
    }));
    this.menu.draw(ctx, buttons);
    const error = this.problem || myForgedMaps.error;
    if (error) label(ctx, error, VIEW_W / 2, VIEW_H - 170, grow(24, 11), RED);
  }
}

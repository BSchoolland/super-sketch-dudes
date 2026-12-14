import { VIEW_H, VIEW_W } from "../render/camera";
import { PENCIL } from "../render/paper";
import type { DeviceId, MenuInput } from "../input/devices";
import { consumeTaps } from "../input/pointer";
import { sfx } from "../audio/audio";
import { communityMaps, mapJobsApi, myMadeMaps, refreshCommunityMaps, refreshMadeMaps, thumbOf, type CommunityMap, type MapEntry } from "../mapgen/api";
import { loadMapBundle, PICKABLE_MAPS, pickable, SHIPPED_MAKER, SHIPPED_MAPS, shippedThumb } from "../mapgen/load";
import { stages } from "../../../shared/stages/index";
import { backRect, bg, card, grow, label, small, title, type Screen, INK } from "./ui";
import { ButtonMenu, type Button } from "./buttons";
import { RED } from "./character";
import { wrapped } from "./text";
import type { Nav } from "./nav";
import { ScrollView, type Rect } from "./scroll";
import { canSendMap, refreshBounties } from "../bounties";
import { drawMapBalance } from "./status";
import { BountiesScreen } from "./bounties";
import { drawTabs, otherTabButton, type Tabs } from "./tabs";

type MapTab = "mine" | "community";
const TABS: Tabs<MapTab> = { left: { id: "mine", text: "MINE" }, right: { id: "community", text: "COMMUNITY" } };

/** A map on the grid or its own page, whichever tab it's from: the player's own (`mine`), or someone's from COMMUNITY. */
type Shown = { id: string; name: string; description: string; bundleUrl: string | null; img: HTMLImageElement | null; status: { text: string; color: string }; mine: MapEntry | null };
const shownMine = (m: MapEntry): Shown => ({ id: m.id, name: m.name, description: m.description, bundleUrl: m.bundleUrl, img: thumbOf(m), status: statusWords(m), mine: m });
const shownCommunity = (m: CommunityMap): Shown => ({ id: m.id, name: m.name, description: m.description, bundleUrl: m.bundleUrl, img: thumbOf(m), status: { text: `by ${m.maker}`, color: PENCIL }, mine: null });
/** The maps that ship with the game, after the players' (they're the oldest), once loaded. */
const shownShipped = (): Shown[] => PICKABLE_MAPS.filter(pickable).map((id) => ({
  id, name: stages[id].name, description: "", bundleUrl: SHIPPED_MAPS[id], img: shippedThumb(id)!, status: { text: `by ${SHIPPED_MAKER}`, color: PENCIL }, mine: null,
}));

/** "about 12 min" */
function readyIn(at: number): string {
  const min = Math.max(1, Math.round((at - Date.now()) / 60_000));
  return min < 60 ? `about ${min} min` : `about ${Math.floor(min / 60)}h ${min % 60}m`;
}

const COLS = 4, W = 400, H = 340, GAP = 40, TOP = 140, BOTTOM = VIEW_H - 180;
const X0 = (VIEW_W - (COLS * W + (COLS - 1) * GAP)) / 2;
/** DRAW A MAP, or BOUNTIES in its place. */
const NEW = { x: VIEW_W / 2 - 250, y: VIEW_H - 150, w: 500, h: 110 };
/** Why there's no DRAW A MAP. */
const EARN = "Bounties earn map generations";
/** How often the list is asked again while a map is being made. */
const POLL_S = 3;

/** A drawing of any shape (the page can be grown) inside a box, whole and centered. */
export function contain(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, h: number): void {
  const k = Math.min(w / img.width, h / img.height);
  ctx.drawImage(img, x + (w - img.width * k) / 2, y + (h - img.height * k) / 2, img.width * k, img.height * k);
}

/** Where a map is at, in the game's own words (never the plumbing). */
function statusWords(m: MapEntry): { text: string; color: string } {
  switch (m.status) {
    case "queued": return { text: `waiting in line${m.readyAt ? `, ready in ${readyIn(m.readyAt)}` : ""}`, color: PENCIL };
    case "judging": return { text: `being checked${m.readyAt ? `, ready in ${readyIn(m.readyAt)}` : ""}`, color: PENCIL };
    case "making": return { text: `${m.stage ? `being made: ${m.stage}` : "being made"}${m.readyAt ? `, ${readyIn(m.readyAt)} left` : ""}`, color: PENCIL };
    case "ready": return { text: "ready to play", color: INK };
    case "blocked": return { text: m.error ?? "this map can't be made", color: RED };
    default: return { text: m.error ?? "something went wrong", color: RED };
  }
}

/**
 * MAPS, the way CHARACTERS works: MINE, the maps this player drew as a grid, newest first, with DRAW A MAP; picking one
 * opens it on its own (its picture big, its name, description and how it's coming along), with PLAY, TRY AGAIN,
 * COPY & EDIT, DELETE (asks twice) and BACK. COMMUNITY is everyone's maps the same way, with PLAY and BACK. Everything
 * on a map's page acts on that map and no other, whatever happens to the list meanwhile.
 */
export class MapsScreen implements Screen {
  t = 0;
  private menu = new ButtonMenu();
  private detailMenu = new ButtonMenu();
  /** The map open on its own page, by id: the list can change under it (a new map arrives first). */
  private selectedId: string | null = null;
  private scroll = new ScrollView({ x: X0, y: TOP, w: COLS * W + (COLS - 1) * GAP, h: BOTTOM - TOP });
  private followed = -1;
  private deleteArmed = -1;
  private polledAt = 0;
  private problem = "";
  private busy = false;
  /** Whatever the player is pressing buttons with, so PLAY hands them the same controls. */
  private device: DeviceId = "kb1";
  private next: Screen | null = null;

  private tab: MapTab = "mine";

  /** `open`: one of the player's maps to open on its own page. */
  constructor(private nav: Nav, open?: string) {
    if (open) this.selectedId = open;
  }

  enter(): void { void refreshMadeMaps(); void refreshBounties(); void refreshCommunityMaps(); }

  private get maps(): MapEntry[] { return myMadeMaps.maps ?? []; }
  /** The grid's maps on the tab it's on. */
  private get shown(): Shown[] { return this.tab === "mine" ? this.maps.map(shownMine) : communityMaps.maps ? [...communityMaps.maps.map(shownCommunity), ...shownShipped()] : []; }
  private get selected(): Shown | null { return this.selectedId ? this.shown.find((m) => m.id === this.selectedId) ?? null : null; }

  private cell(i: number): Rect {
    return { x: X0 + (i % COLS) * (W + GAP), y: GAP / 2 + Math.floor(i / COLS) * (H + GAP), w: W, h: H };
  }

  private gridButtons(): Button[] {
    const b: Button[] = this.shown.map((_, i) => this.scroll.button(`m${i}`, this.cell(i)));
    // with no map generation to send one, the way to earn one
    if (this.tab === "mine") b.push(canSendMap() ? { id: "new", ...NEW, text: "DRAW A MAP", size: 44 } : { id: "bounties", ...NEW, text: "BOUNTIES", size: 44 });
    b.push(small() ? { id: "back", ...backRect(), text: "BACK", size: 40 } : { id: "back", x: 40, y: VIEW_H - 130, w: 240, h: 90, text: "BACK", size: 40 });
    b.push(otherTabButton(TABS, this.tab));
    return b;
  }

  private detailButtons(s: Shown): Button[] {
    const m = s.mine;
    const y = VIEW_H - 150, gap = 24;
    const armed = this.deleteArmed >= 0 && this.t - this.deleteArmed < 3;
    const b: Button[] = [];
    const w = 320;
    if (s.bundleUrl) b.push({ id: "play", x: 0, y, w, h: 110, text: "PLAY", size: 44, disabled: this.busy });
    if (m?.retryable) b.push({ id: "retry", x: 0, y, w, h: 110, text: "TRY AGAIN", size: 44 });
    if (m && canSendMap()) b.push({ id: "copy", x: 0, y, w, h: 110, text: "COPY & EDIT", size: 38, disabled: this.busy });
    if (m) b.push({ id: "delete", x: 0, y, w, h: 110, text: armed ? "SURE?" : "DELETE", size: 44 });
    b.push({ id: "back", x: 0, y, w, h: 110, text: "BACK", size: 44 });
    const x0 = (VIEW_W - (b.length * w + (b.length - 1) * gap)) / 2;
    b.forEach((btn, i) => { btn.x = x0 + i * (w + gap); });
    return b;
  }

  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    if (this.next) { const n = this.next; this.next = null; return n; }
    if (m.from) this.device = m.from;
    if (this.maps.some((x) => x.status === "queued" || x.status === "judging" || x.status === "making") && this.t - this.polledAt > POLL_S) {
      this.polledAt = this.t;
      void refreshMadeMaps();
    }
    const taps = consumeTaps();
    if (this.selectedId) {
      const sel = this.selected;
      // gone (deleted, or swept): back to the grid
      if (!sel) { if (this.tab === "mine" ? myMadeMaps.maps : communityMaps.maps) this.selectedId = null; return null; }
      return this.updateDetail(sel, m, taps);
    }
    const buttons = this.gridButtons();
    const n = this.shown.length;
    const pressed = this.menu.update(buttons, this.menu.grid(m, COLS, n, buttons.length), taps);
    this.scroll.tick(dt, Math.ceil(n / COLS) * (H + GAP));
    const f = this.menu.focus;
    if (f !== this.followed || m.up || m.down || m.left || m.right) {
      this.followed = f;
      if (f < n) { const c = this.cell(f); this.scroll.reveal(c.y, c.y + H); }
    }
    if (pressed === "tab") {
      sfx.menuConfirm();
      this.tab = this.tab === "mine" ? "community" : "mine";
      this.menu.focus = 0;
      if (this.tab === "community") void refreshCommunityMaps();
      return null;
    }
    if (pressed === "new") return this.nav.mapDraw();
    if (pressed === "bounties") { sfx.menuConfirm(); return new BountiesScreen(() => this.nav.maps()); }
    if (pressed === "back" || m.back) { sfx.menuBack(); return this.nav.title(); }
    if (pressed?.startsWith("m")) {
      const picked = this.shown[Number(pressed.slice(1))];
      const making = picked?.mine && (picked.mine.status === "queued" || picked.mine.status === "judging" || picked.mine.status === "making");
      if (making) { sfx.menuConfirm(); return this.nav.mapMaking(picked.id); }
      if (picked) { sfx.menuConfirm(); this.selectedId = picked.id; this.deleteArmed = -1; this.detailMenu.focus = 0; this.problem = ""; }
    }
    return null;
  }

  private updateDetail(sel: Shown, m: MenuInput, taps: ReturnType<typeof consumeTaps>): Screen | null {
    const pressed = this.detailMenu.update(this.detailButtons(sel), m, taps);
    const id = sel.id;
    if (pressed === "play" && sel.bundleUrl) this.play(sel);
    if (pressed === "copy") this.copy(id);
    if (pressed === "retry") {
      mapJobsApi.retry(id).then(
        () => { sfx.menuConfirm(); this.next = this.nav.mapMaking(id); },
        (error: unknown) => { console.error(`retry map ${id} failed`, error); this.problem = "That didn't work. Try again in a moment."; },
      );
    }
    if (pressed === "delete") {
      if (this.deleteArmed >= 0 && this.t - this.deleteArmed < 3) this.remove(id);
      else this.deleteArmed = this.t;
    }
    if (pressed === "back" || m.back) {
      sfx.menuBack();
      this.selectedId = null;
      const i = this.shown.findIndex((x) => x.id === id);
      if (i >= 0) this.menu.focus = i;
    }
    return null;
  }

  /** Loads the map and starts a match on it straight away: the player's newest fighter against a CPU. */
  private play(sel: Shown): void {
    this.busy = true;
    loadMapBundle(sel.bundleUrl!, sel.id).then(
      () => { this.busy = false; sfx.menuConfirm(); this.next = this.nav.playMap(sel.id, this.device, () => this.nav.maps()); },
      (error: unknown) => {
        this.busy = false;
        console.error(`map ${sel.id} failed to load`, error);
        this.problem = "That map didn't load. Try again in a moment.";
      },
    );
  }

  /** Opens the pad on a copy of the map: what it was drawn and written with. */
  private copy(id: string): void {
    this.busy = true;
    mapJobsApi.source(id).then(
      (source) => { this.busy = false; sfx.menuConfirm(); this.next = this.nav.mapDraw(source); },
      (error: unknown) => {
        this.busy = false;
        console.error(`map ${id}: its drawing didn't load`, error);
        this.problem = "That map's drawing didn't load. Try again in a moment.";
      },
    );
  }

  private remove(id: string): void {
    this.deleteArmed = -1;
    mapJobsApi.remove(id).then(
      () => { sfx.menuBack(); this.selectedId = null; void refreshMadeMaps(); },
      (error: unknown) => { console.error(`delete map ${id} failed`, error); this.problem = "That didn't delete. Try again in a moment."; },
    );
  }


  draw(ctx: CanvasRenderingContext2D): void {
    bg(ctx, this.t);
    const sel = this.selected;
    if (sel) this.drawDetail(ctx, sel);
    else this.drawGrid(ctx);
    const error = this.problem || (this.tab === "mine" ? myMadeMaps.error : communityMaps.error);
    if (error) label(ctx, error, VIEW_W / 2, VIEW_H - 170, grow(24, 11), RED);
  }

  private drawGrid(ctx: CanvasRenderingContext2D): void {
    const buttons = this.gridButtons();
    drawTabs(ctx, TABS, this.tab, buttons[this.menu.focus]?.id === "tab");
    if (this.tab === "mine") {
      if (!myMadeMaps.maps) label(ctx, "…", VIEW_W / 2, 500, 60, PENCIL);
      else if (!this.maps.length) label(ctx, canSendMap() ? "nothing here yet: draw your first map" : EARN, VIEW_W / 2, 480, 40, PENCIL);
      else if (!canSendMap() && !this.problem && !myMadeMaps.error) label(ctx, EARN, VIEW_W / 2, NEW.y - 24, grow(26, 12), PENCIL);
      drawMapBalance(ctx, NEW.x + NEW.w + 30, NEW.y + NEW.h / 2);
    } else if (!communityMaps.maps) label(ctx, "…", VIEW_W / 2, 500, 60, PENCIL);
    else if (!this.shown.length) label(ctx, "nobody's map is ready yet", VIEW_W / 2, 480, 40, PENCIL);
    const focus = this.menu.focus;
    this.scroll.draw(ctx, () => this.shown.forEach((m, i) => {
      const c = this.cell(i);
      if (!this.scroll.shows(c.y, H)) return;
      const y = this.scroll.at(c.y);
      card(ctx, c.x, y, W, H, INK, i === focus);
      const tw = W - 24, th = tw / 1.6;
      if (m.img) contain(ctx, m.img, c.x + 12, y + 12, tw, th);
      title(ctx, m.name, c.x + W / 2, y + th + 50, grow(28, 12), INK, "center", W - 30);
      const s = m.status;
      label(ctx, s.text, c.x + W / 2, y + th + 84, grow(22, 10), s.color, "center", 500, W - 30);
    }));
    this.menu.draw(ctx, buttons);
  }

  private drawDetail(ctx: CanvasRenderingContext2D, m: Shown): void {
    const x = 100, y = 110, w = 1040, h = w / 1.6;
    card(ctx, x - 6, y - 6, w + 12, h + 12, INK, false);
    if (m.img) contain(ctx, m.img, x, y, w, h);
    const rx = x + w + 60, rw = VIEW_W - rx - 80;
    title(ctx, m.name, rx, y + 70, 72, INK, "left", rw);
    const s = m.status;
    const used = wrapped(ctx, s.text, rx, y + 150, rw, grow(32, 13), s.color, 4, "left");
    const description = m.description?.trim();
    if (description) wrapped(ctx, description, rx, y + 150 + used + 40, rw, grow(28, 12), INK, 12, "left");
    this.detailMenu.draw(ctx, this.detailButtons(m));
  }
}

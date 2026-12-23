import { VIEW_H, VIEW_W } from "../render/camera";
import { PENCIL } from "../render/paper";
import type { DeviceId, MenuInput } from "../input/devices";
import { consumeTaps } from "../input/pointer";
import { sfx } from "../audio/audio";
import { communityMaps, communityMapsApi, mapFavorites, mapJobsApi, refreshMapFavorites, myMadeMaps, refreshCommunityMaps, refreshMadeMaps, refreshSavedMaps, savedMaps, thumbOf, type CommunityMap, type MapEntry } from "../mapgen/api";
import { MAP_SORTS, type MapSort } from "../../../shared/map-community";
import { SHARE_COPY } from "../../../shared/share";
import { shareMap, sharing } from "../share";
import { inkLine } from "../render/paper";
import { backRect, bg, card, grow, label, small, title, type Screen, INK } from "./ui";
import { ButtonMenu, type Button } from "./buttons";
import { drawFavoriteStar, RED } from "./character";
import { wrapped } from "./text";
import { drawBy } from "./by";
import type { FromMaker, Nav } from "./nav";
import { ScrollView, type Rect } from "./scroll";
import { canSendMap, refreshBounties } from "../bounties";
import { drawMapBalance } from "./status";
import { BountiesScreen } from "./bounties";
import { drawTabs, otherTabButton, type Tabs } from "./tabs";

type MapTab = "mine" | "community";
const TABS: Tabs<MapTab> = { left: { id: "mine", text: "MINE" }, right: { id: "community", text: "COMMUNITY" } };

/**
 * A map on the grid or its own page: one the player drew (`mine`), or someone's (`listed`: in COMMUNITY, or saved into
 * MINE). A share link's map is `listed` too, fetched on its own.
 */
type Shown = { id: string; name: string; description: string; bundleUrl: string | null; img: HTMLImageElement | null; status: { text: string; color: string }; mine: MapEntry | null; listed: CommunityMap | null };
const shownMine = (m: MapEntry): Shown => ({ id: m.id, name: m.name, description: m.description, bundleUrl: m.bundleUrl, img: thumbOf(m), status: statusWords(m), mine: m, listed: null });
const shownListed = (m: CommunityMap): Shown => ({ id: m.id, name: m.name, description: m.description, bundleUrl: m.bundleUrl, img: thumbOf(m), status: { text: `by ${m.maker}`, color: PENCIL }, mine: null, listed: m });

/** "about 12 min" */
function readyIn(at: number): string {
  const min = Math.max(1, Math.round((at - Date.now()) / 60_000));
  return min < 60 ? `about ${min} min` : `about ${Math.floor(min / 60)}h ${min % 60}m`;
}

/** A map's picture on its own page. */
const DETAIL = { x: 100, y: 110, w: 1040, h: 1040 / 1.6 };
/** The line under the map's name, beside the picture: "by NAME", or how yours is coming along. */
const BY = { x: DETAIL.x + DETAIL.w + 60, y: DETAIL.y + 150, w: VIEW_W - DETAIL.x - DETAIL.w - 140 };
const COLS = 4, W = 400, H = 340, GAP = 40, TOP = 140, BOTTOM = VIEW_H - 180;
/** COMMUNITY's sorts, words on a row under the tabs at the right; its grid starts under them. */
const SORTS_Y = 140, SORTS_H = 76, SORT_W = 220, COMMUNITY_TOP = 230;
const SORT_NAME: Record<MapSort, string> = { best: "BEST", saved: "MOST SAVED", newest: "NEWEST" };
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

/** A map's card in a grid: its picture with its name under it. */
export function drawMapCard(ctx: CanvasRenderingContext2D, m: Pick<Shown, "name" | "img">, r: Rect, focused: boolean): void {
  card(ctx, r.x, r.y, r.w, r.h, INK, focused);
  const tw = r.w - 24, th = tw / 1.6;
  if (m.img) contain(ctx, m.img, r.x + 12, r.y + 12, tw, th);
  title(ctx, m.name, r.x + r.w / 2, r.y + th + 50, grow(28, 12), INK, "center", r.w - 30);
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
 * MAPS, the way CHARACTERS works: MINE, the maps this player drew as a grid, newest first, then the ones they saved, with
 * DRAW A MAP; picking one opens it on its own (its picture big, its name, description and how it's coming along), with
 * PLAY, TRY AGAIN, SHARE, COPY DRAWING, DELETE (asks twice) or UNSAVE, and BACK. COMMUNITY is everyone's maps by BEST,
 * MOST SAVED or NEWEST, each with PLAY, SAVE, SHARE, COPY DRAWING and BACK, and an admin's BEST pick. Everything on a
 * map's page acts on that map and no other, whatever happens to the list meanwhile.
 */
export class MapsScreen implements Screen {
  t = 0;
  private menu = new ButtonMenu();
  private detailMenu = new ButtonMenu();
  /** The map open on its own page, by id: the list can change under it (a new map arrives first). */
  private selectedId: string | null = null;
  private scrolls: Record<MapTab, ScrollView> = {
    mine: new ScrollView({ x: X0, y: TOP, w: COLS * W + (COLS - 1) * GAP, h: BOTTOM - TOP }),
    community: new ScrollView({ x: X0, y: COMMUNITY_TOP, w: COLS * W + (COLS - 1) * GAP, h: BOTTOM - COMMUNITY_TOP }),
  };
  private followed = -1;
  private deleteArmed = -1;
  private polledAt = 0;
  private problem = "";
  private busy = false;
  /** What SHARE last said ("link copied"), and when. */
  private shareNote: { text: string; at: number } | null = null;
  /** A share link's map, open on its own page; BACK from it goes to COMMUNITY. */
  private linked: CommunityMap | null = null;
  private linking = false;
  /** Whatever the player is pressing buttons with, so PLAY hands them the same controls. */
  private device: DeviceId = "kb1";
  private next: Screen | null = null;

  private tab: MapTab = "mine";

  /** The maker's page this map was opened from, where BACK goes. */
  private fromMaker: (() => Screen) | null = null;

  /** `open`: one of the player's maps to open on its own page; `linked`, a map from COMMUNITY: a share link's, or one on its maker's page. */
  constructor(private nav: Nav, open?: string, linked?: string | FromMaker<{ map: CommunityMap }>) {
    if (open) this.selectedId = open;
    if (typeof linked === "object") {
      this.tab = "community";
      this.linked = linked.map;
      this.selectedId = linked.map.id;
      this.fromMaker = linked.back;
    } else if (linked) {
      this.tab = "community";
      this.selectedId = linked;
      this.linking = true;
      communityMapsApi.one(linked).then(
        ({ map }) => { this.linked = map; this.linking = false; },
        (error: unknown) => {
          console.error(`shared map ${linked} didn't load`, error);
          this.selectedId = null;
          this.linking = false;
          this.problem = "That map isn't here anymore.";
        },
      );
    }
  }

  enter(): void { void refreshMadeMaps(); void refreshSavedMaps(); void refreshMapFavorites(); void refreshBounties(); void refreshCommunityMaps(); }

  private get scroll(): ScrollView { return this.scrolls[this.tab]; }
  private get maps(): MapEntry[] { return myMadeMaps.maps ?? []; }
  /** The grid's maps on the tab it's on. */
  private get shown(): Shown[] {
    // your favorites first, the latest starred first
    const star = (s: Shown) => mapFavorites.at?.get(s.id) ?? 0;
    if (this.tab === "mine") return [...this.maps.map(shownMine), ...(savedMaps.maps ?? []).map(shownListed)].sort((a, b) => star(b) - star(a));
    return (communityMaps.maps ?? []).map(shownListed);
  }
  private get selected(): Shown | null {
    if (!this.selectedId) return null;
    if (this.linked?.id === this.selectedId) return shownListed(this.linked);
    return this.shown.find((m) => m.id === this.selectedId) ?? null;
  }
  /** Whether the tab's list has loaded, so a map missing from it is gone rather than not here yet. */
  private get loaded(): boolean {
    return this.tab === "mine" ? !!myMadeMaps.maps && !!savedMaps.maps : !!communityMaps.maps && !this.linking;
  }

  private cell(i: number): Rect {
    return { x: X0 + (i % COLS) * (W + GAP), y: GAP / 2 + Math.floor(i / COLS) * (H + GAP), w: W, h: H };
  }

  private gridButtons(): Button[] {
    const b: Button[] = this.shown.map((_, i) => this.scroll.button(`m${i}`, this.cell(i)));
    // with no map generation to send one, the way to earn one
    if (this.tab === "community") MAP_SORTS.forEach((s, i) => b.push({ id: s, x: X0 + COLS * W + (COLS - 1) * GAP - (MAP_SORTS.length - i) * SORT_W, y: SORTS_Y, w: SORT_W, h: SORTS_H, text: SORT_NAME[s], custom: true }));
    if (this.tab === "mine") b.push(canSendMap() ? { id: "new", ...NEW, text: "DRAW A MAP", size: 44 } : { id: "bounties", ...NEW, text: "BOUNTIES", size: 44 });
    b.push(small() ? { id: "back", ...backRect(), text: "BACK", size: 40 } : { id: "back", x: 40, y: VIEW_H - 130, w: 240, h: 90, text: "BACK", size: 40 });
    b.push(otherTabButton(TABS, this.tab));
    return b;
  }

  private detailButtons(s: Shown): Button[] {
    const { mine: m, listed: l } = s;
    const y = VIEW_H - 150, h = 110, gap = 24;
    const armed = this.deleteArmed >= 0 && this.t - this.deleteArmed < 3;
    const b: Button[] = [];
    if (s.bundleUrl) b.push({ id: "play", x: 0, y, w: 0, h, text: "PLAY", size: 44, disabled: this.busy });
    if (m?.retryable) b.push({ id: "retry", x: 0, y, w: 0, h, text: "TRY AGAIN", size: 44 });
    // in COMMUNITY, your own map is YOURS; in MINE, a saved one is UNSAVE in DELETE's place
    const yours = !!l && !m && this.ownsListed(l);
    if (l && this.tab === "community") b.push({ id: "save", x: 0, y, w: 0, h, text: yours ? "YOURS" : l.saved ? "SAVED" : "SAVE", size: 44, disabled: yours || this.busy });
    if (sharing.shown && (l || m?.shared)) b.push({ id: "share", x: 0, y, w: 0, h, text: SHARE_COPY.share, size: 44 });
    if (canSendMap()) b.push({ id: "copy", x: 0, y, w: 0, h, text: "COPY DRAWING", size: 34, disabled: this.busy });
    if (m) b.push({ id: "delete", x: 0, y, w: 0, h, text: armed ? "SURE?" : "DELETE", size: 44 });
    else if (l && this.tab === "mine") b.push({ id: "save", x: 0, y, w: 0, h, text: "UNSAVE", size: 44, disabled: this.busy });
    b.push({ id: "back", x: 0, y, w: 0, h, text: "BACK", size: 44 });
    if (l && this.tab === "community" && communityMaps.picker) b.push({ id: "best", x: 0, y, w: 0, h, text: l.best ? "TAKE OFF BEST" : "PUT IN BEST", size: 32, disabled: this.busy });
    const w = Math.min(320, (VIEW_W - 80 - (b.length - 1) * gap) / b.length);
    let x = (VIEW_W - (b.length * w + (b.length - 1) * gap)) / 2;
    for (const btn of b) { btn.w = w; btn.x = x; x += w + gap; }
    if (this.linksMaker(s)) b.push({ id: "maker", x: BY.x - 10, y: BY.y - 56, w: BY.w, h: small() ? 100 : 80, text: "", custom: true });
    // under the picture, in MINE: your own made map's sharing, then FAVORITE (yours or saved)
    if (this.tab === "mine" && (m?.status === "ready" || l)) {
      const top = DETAIL.y + DETAIL.h + 24, th = small() ? 100 : 80, half = (DETAIL.w - 20) / 2, size = small() ? 36 : 32;
      const own = m?.status === "ready";
      if (own) b.push({ id: "public", x: DETAIL.x, y: top, w: half, h: th, text: "SHARE WITH EVERYONE", size, checked: m.public, disabled: this.busy });
      b.push({ id: "favorite", x: own ? DETAIL.x + half + 20 : DETAIL.x, y: top, w: half, h: th, text: "FAVORITE", size, checked: mapFavorites.at?.has(s.id) ?? false, disabled: this.busy || !mapFavorites.at });
    }
    return b;
  }

  /** "by NAME" opens the maker's page, unless that's where this came from. */
  private linksMaker(s: Shown): boolean { return !!s.listed && !this.fromMaker; }

  private ownsListed(l: CommunityMap): boolean { return this.maps.some((x) => x.id === l.id); }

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
      if (!sel) { if (this.loaded) this.selectedId = null; return null; }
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
      else void refreshSavedMaps();
      return null;
    }
    const sort = MAP_SORTS.find((s) => s === pressed);
    if (sort) {
      if (sort !== communityMaps.sort) { sfx.menuConfirm(); communityMaps.maps = null; this.scroll.reveal(0, 0); void refreshCommunityMaps(sort); }
      return null;
    }
    if (pressed === "new") return this.nav.mapDraw();
    if (pressed === "bounties") { sfx.menuConfirm(); return new BountiesScreen(() => this.nav.maps()); }
    if (pressed === "back" || m.back) { sfx.menuBack(); return this.nav.title(); }
    if (pressed?.startsWith("m")) {
      const picked = this.shown[Number(pressed.slice(1))];
      const making = picked?.mine && (picked.mine.status === "queued" || picked.mine.status === "judging" || picked.mine.status === "making");
      if (making) { sfx.menuConfirm(); return this.nav.mapMaking(picked.id); }
      if (picked) { sfx.menuConfirm(); this.selectedId = picked.id; this.deleteArmed = -1; this.detailMenu.focus = 0; this.problem = ""; this.shareNote = null; }
    }
    return null;
  }

  private updateDetail(sel: Shown, m: MenuInput, taps: ReturnType<typeof consumeTaps>): Screen | null {
    const pressed = this.detailMenu.update(this.detailButtons(sel), m, taps);
    const id = sel.id;
    if (pressed === "play" && sel.bundleUrl) this.play(sel);
    if (pressed === "maker") return this.nav.maker({ kind: "map", id }, () => this);
    if (pressed === "copy") this.copy(id);
    if (pressed === "public" && sel.mine) this.flipPublic(sel.mine);
    if (pressed === "favorite") this.flipFavorite(id);
    if (pressed === "share") this.share(sel);
    if (pressed === "save" && sel.listed) this.toggleSave(sel.listed);
    if (pressed === "best" && sel.listed) this.toggleBest(sel.listed);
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
      if (this.fromMaker) return this.fromMaker();
      this.selectedId = null;
      this.linked = null;
      const i = this.shown.findIndex((x) => x.id === id);
      if (i >= 0) this.menu.focus = i;
    }
    return null;
  }

  /** VS BOTS with this map picked: FIGHT! starts on it. */
  private play(sel: Shown): void {
    sfx.menuConfirm();
    this.next = this.nav.bots(undefined, { id: sel.id, name: sel.name, bundleUrl: sel.bundleUrl! }, () => this);
  }

  private share(sel: Shown): void {
    shareMap(sel).then(
      (text) => { this.shareNote = text ? { text, at: this.t } : null; },
      (error: unknown) => { this.shareNote = null; this.problem = error instanceof Error ? error.message : String(error); },
    );
  }

  /** SAVE puts it in MINE (and in the rooms the player's in); SAVED and UNSAVE take it back out. */
  private toggleSave(l: CommunityMap): void {
    this.busy = true;
    communityMapsApi.save(l.id, !l.saved).then(
      async ({ saved }) => {
        l.saved = saved;
        await refreshSavedMaps();
        this.busy = false;
        if (saved) sfx.menuConfirm();
        else sfx.menuBack();
      },
      (error: unknown) => {
        console.error(`saving map ${l.id} failed`, error);
        this.problem = error instanceof Error ? error.message : String(error);
        this.busy = false;
      },
    );
  }

  private toggleBest(l: CommunityMap): void {
    this.busy = true;
    communityMapsApi.best(l.id, !l.best).then(
      ({ best }) => { l.best = best; this.busy = false; sfx.menuConfirm(); },
      (error: unknown) => {
        console.error(`picking map ${l.id} for BEST failed`, error);
        this.problem = error instanceof Error ? error.message : String(error);
        this.busy = false;
      },
    );
  }

  private flipPublic(m: MapEntry): void {
    this.busy = true;
    mapJobsApi.setPublic(m.id, !m.public).then(
      async () => { await refreshMadeMaps(); this.busy = false; sfx.menuConfirm(); },
      (error: unknown) => {
        console.error(`sharing map ${m.id} failed`, error);
        this.problem = error instanceof Error ? error.message : String(error);
        this.busy = false;
      },
    );
  }

  private flipFavorite(id: string): void {
    const on = !mapFavorites.at?.has(id);
    this.busy = true;
    communityMapsApi.favorite(id, on).then(
      async () => { await refreshMapFavorites(); this.busy = false; sfx.menuConfirm(); },
      (error: unknown) => {
        console.error(`favorite map ${id} failed`, error);
        this.problem = error instanceof Error ? error.message : String(error);
        this.busy = false;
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
    const error = this.problem || (this.tab === "mine" ? myMadeMaps.error || savedMaps.error : communityMaps.error);
    if (error) label(ctx, error, VIEW_W / 2, VIEW_H - 170, grow(24, 11), RED);
    else if (sel && this.shareNote && this.t - this.shareNote.at < 3) label(ctx, this.shareNote.text, VIEW_W / 2, VIEW_H - 170, grow(28, 12), INK);
  }

  private drawGrid(ctx: CanvasRenderingContext2D): void {
    const buttons = this.gridButtons();
    drawTabs(ctx, TABS, this.tab, buttons[this.menu.focus]?.id === "tab");
    if (this.tab === "mine") {
      if (!myMadeMaps.maps) label(ctx, "…", VIEW_W / 2, 500, 60, PENCIL);
      else if (!this.maps.length) label(ctx, canSendMap() ? "nothing here yet: draw your first map" : EARN, VIEW_W / 2, 480, 40, PENCIL);
      else if (!canSendMap() && !this.problem && !myMadeMaps.error) label(ctx, EARN, VIEW_W / 2, NEW.y - 24, grow(26, 12), PENCIL);
      drawMapBalance(ctx, NEW.x + NEW.w + 30, NEW.y + NEW.h / 2);
    } else if (!communityMaps.maps) label(ctx, "…", VIEW_W / 2, 560, 60, PENCIL);
    else if (!this.shown.length) label(ctx, "nobody's map is ready yet", VIEW_W / 2, 540, 40, PENCIL);
    const focus = this.menu.focus;
    this.scroll.draw(ctx, () => this.shown.forEach((m, i) => {
      const c = this.cell(i);
      if (!this.scroll.shows(c.y, H)) return;
      const y = this.scroll.at(c.y);
      drawMapCard(ctx, m, { ...c, y }, i === focus);
      const s = m.status;
      label(ctx, s.text, c.x + W / 2, y + H - 21, grow(22, 10), s.color, "center", 500, W - 30);
      if (this.tab === "mine" && mapFavorites.at?.has(m.id)) drawFavoriteStar(ctx, c.x + W - 34, y + 36, 24);
    }));
    for (const b of buttons) {
      if (!MAP_SORTS.some((s) => s === b.id)) continue;
      const on = b.id === communityMaps.sort, focused = buttons[focus] === b;
      const size = grow(on ? 36 : 32, 13);
      title(ctx, b.text, b.x + b.w / 2, b.y + b.h / 2 + 12 + (size - (on ? 36 : 32)) * 0.36, size, on || focused ? INK : PENCIL);
      if (on || focused) inkLine(ctx, b.x + 40, b.y + b.h - 8, b.x + b.w - 40, b.y + b.h - 11, INK, on ? 4 : 2.4);
    }
    this.menu.draw(ctx, buttons);
  }

  private drawDetail(ctx: CanvasRenderingContext2D, m: Shown): void {
    const { x, y, w, h } = DETAIL;
    card(ctx, x - 6, y - 6, w + 12, h + 12, INK, false);
    if (m.img) contain(ctx, m.img, x, y, w, h);
    const rx = BY.x, rw = BY.w;
    const buttons = this.detailButtons(m);
    title(ctx, m.name, rx, y + 70, 72, INK, "left", rw);
    const s = m.status;
    const size = grow(32, 13);
    let used = size * 1.15;
    if (m.listed) drawBy(ctx, m.listed.maker, rx, BY.y, size, rw, this.linksMaker(m) ? { focused: this.detailMenu.focused(buttons)?.id === "maker" } : null, s.color);
    else used = wrapped(ctx, s.text, rx, BY.y, rw, size, s.color, 4, "left");
    const description = m.description?.trim();
    if (description) wrapped(ctx, description, rx, BY.y + used + 40, rw, grow(28, 12), INK, 12, "left");
    this.detailMenu.draw(ctx, buttons);
  }
}

import { VIEW_H, VIEW_W } from "../render/camera";
import { PENCIL } from "../render/paper";
import type { DeviceId, MenuInput } from "../input/devices";
import { consumeTaps } from "../input/pointer";
import { sfx } from "../audio/audio";
import { library, playingAsGuest } from "../account";
import { libraryChoices, myLibrary, practiceDummy, refreshDummy, refreshLibrary } from "../fighters";
import type { LibraryEntry } from "../../../shared/account";
import { backRect, bg, grow, hover, label, small, title, type Screen, INK } from "./ui";
import { ButtonMenu, type Button } from "./buttons";
import { drawCharacterArt, drawCharacterCell, drawFavoriteStar, standingWords, preloadArt, PRELOAD_ROWS, RED } from "./character";
import { wrapped } from "./text";
import { CharacterDetail, DEMO, moveRows, type MoveRow } from "./charcard";
import { canShare, shareCharacter } from "../share";
import { SHARE_COPY } from "../../../shared/share";
import { roster } from "../../../shared/fighters/index";
import { hasOwnSounds } from "../../../shared/gen/load";
import { DrawPad } from "./pad";
import { picturePixels } from "./padtools";
import { PAD } from "./create";
import type { Nav } from "./nav";
import { drawCharTabs, otherCharTab } from "./chartabs";
import { ScrollView, type Rect } from "./scroll";

const COLS = 6, ART = 250, GAP = 50, ROW_H = 350, TOP = 160, BOTTOM = VIEW_H - 180;
const X0 = (VIEW_W - (COLS * ART + (COLS - 1) * GAP)) / 2;
/** Room above the first row for the drawing pinned to a fighter's corner. */
const PAD_TOP = 30;

/**
 * CHARACTERS, MINE tab: the library as a grid (yours, the ones you saved, the starters), favorites first and starred; one
 * of them big, with PRACTICE, SHARE and DELETE, FAVORITE, and on your own its sharing: listed in COMMUNITY.
 */
export class LibraryScreen implements Screen {
  t = 0;
  private menu = new ButtonMenu();
  private detailMenu = new ButtonMenu();
  private selected: LibraryEntry | null = null;
  private detail: CharacterDetail | null = null;
  private device: DeviceId = "kb1";
  /** Seconds since the library was last fetched: while anything is being made it's refetched every few. */
  private sinceFetch = 0;
  private scroll = new ScrollView({ x: X0, y: TOP, w: COLS * ART + (COLS - 1) * GAP, h: BOTTOM - TOP });
  /** The focus the scroll last followed: scrolling away from it leaves it be until it moves. */
  private followed = -1;
  private deleteArmed = -1;
  /** ADD SOUNDS is on its way to the server. */
  private asking = false;
  private problem = "";
  private next: Screen | null = null;
  /** What SHARE last said ("link copied"), and when. */
  private shareNote: { text: string; at: number } | null = null;

  constructor(private nav: Nav, focus?: string) {
    const i = focus ? this.entries.findIndex((e) => e.id === focus) : -1;
    if (i >= 0) this.menu.focus = i;
  }

  enter(): void {
    void refreshLibrary();
    void refreshDummy();
  }

  private get entries(): LibraryEntry[] {
    return myLibrary.entries ?? [];
  }

  /** Cell `i` in the scroll's content. */
  private cell(i: number): Rect {
    return { x: X0 + (i % COLS) * (ART + GAP), y: PAD_TOP + Math.floor(i / COLS) * ROW_H, w: ART, h: ART };
  }

  private gridButtons(): Button[] {
    const b: Button[] = this.entries.map((_, i) => this.scroll.button(`c${i}`, this.cell(i)));
    b.push({ id: "new", x: VIEW_W / 2 - 250, y: VIEW_H - 150, w: 500, h: 110, text: "DRAW A CHARACTER", size: 44 });
    b.push(small() ? { id: "back", ...backRect(), text: "BACK", size: 40 } : { id: "back", x: 40, y: VIEW_H - 130, w: 240, h: 90, text: "BACK", size: 40 });
    b.push(otherCharTab("mine"));
    return b;
  }

  private detailButtons(e: LibraryEntry): Button[] {
    const y = VIEW_H - 150, w = 320, gap = 24;
    const armed = this.deleteArmed >= 0 && this.t - this.deleteArmed < 3;
    const b: Button[] = [];
    if (e.status === "ready") b.push({ id: "practice", x: 0, y, w, h: 110, text: "PRACTICE", size: 44, disabled: !practiceDummy.choice });
    if (e.retryable) b.push({ id: "retry", x: 0, y, w, h: 110, text: "TRY AGAIN", size: 44 });
    if (this.canAddSounds(e)) b.push({ id: "sounds", x: 0, y, w, h: 110, text: "ADD SOUNDS", size: 40, disabled: this.asking });
    if (canShare(e)) b.push({ id: "share", x: 0, y, w, h: 110, text: SHARE_COPY.share, size: 44 });
    b.push({ id: "copy", x: 0, y, w, h: 110, text: "COPY DRAWING", size: 34 });
    if (!e.starter) b.push({ id: "delete", x: 0, y, w, h: 110, text: armed ? "SURE?" : e.saved ? "UNSAVE" : "DELETE", size: 44 });
    b.push({ id: "back", x: 0, y, w, h: 110, text: "BACK", size: 44 });
    const bw = Math.min(w, (VIEW_W - 80 - (b.length - 1) * gap) / b.length);
    const x0 = (VIEW_W - (b.length * bw + (b.length - 1) * gap)) / 2;
    b.forEach((btn, i) => { btn.x = x0 + i * (bw + gap); btn.w = bw; });
    // under the preview: your own character's sharing (in COMMUNITY or not), then FAVORITE
    if (this.detail) {
      const top = SHARING_Y + 30, h = small() ? 100 : 80, half = (DEMO.w - 20) / 2, size = small() ? 36 : 32;
      const sharing = ownReady(e) && !playingAsGuest();
      if (sharing) b.push({ id: "public", x: DEMO.x, y: top, w: half, h, text: "SHARE WITH EVERYONE", size, checked: !!e.public });
      b.push({ id: "favorite", x: sharing ? DEMO.x + half + 20 : DEMO.x, y: top, w: half, h, text: "FAVORITE", size, checked: e.favorite !== undefined });
    }
    // the moves come after the row, so focus starts on it and the preview starts out standing still
    for (const r of this.rows(e)) b.push({ id: `m${r.i}`, x: r.x, y: r.y, w: r.w, h: r.h, text: "", custom: true });
    return b;
  }

  private rows(e: LibraryEntry): MoveRow[] {
    return this.detail?.entry === e ? moveRows(e, this.detail.movesTop) : [];
  }

  /** Opens the creator with this character's drawing already on the pad, or on why it can't take one now. */
  private copyDrawing(e: LibraryEntry): void {
    if (myLibrary.standing && standingWords(myLibrary.standing).blocked) { this.next = this.nav.create(undefined, undefined, () => this.nav.library()); return; }
    fetch(e.drawingUrl).then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return picturePixels(await res.blob());
    }).then(
      (pixels) => {
        const pad = new DrawPad(PAD);
        pad.startFrom(pixels, e.id);
        this.next = this.nav.create(pad, { name: e.name ?? "", description: "" }, () => this.nav.library());
      },
      (error: unknown) => { this.problem = "couldn't load that drawing"; console.error(`copy drawing failed: ${e.drawingUrl}`, error); },
    );
  }

  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    if (m.from) this.device = m.from;
    this.sinceFetch += dt;
    if (this.sinceFetch >= 3 && !myLibrary.loading && this.entries.some((e) => e.status === "queued" || e.status === "generating")) {
      this.sinceFetch = 0;
      void refreshLibrary();
    }
    if (this.next) { const n = this.next; this.next = null; this.selected = null; return n; }
    // the generator's second pass landed a new bundle under the one open
    const fresh = this.selected && this.entries.find((x) => x.id === this.selected!.id);
    if (fresh && this.selected && (fresh.bundleUrl !== this.selected.bundleUrl || fresh.polishing !== this.selected.polishing)) {
      this.selected = fresh;
      if (this.detail) this.detail = new CharacterDetail(fresh);
    }
    const taps = consumeTaps();
    if (this.selected) return this.updateDetail(this.selected, m, taps);
    const buttons = this.gridButtons();
    const count = this.entries.length;
    const pressed = this.menu.update(buttons, this.menu.grid(m, COLS, count, buttons.length), taps);
    this.scroll.tick(dt, PAD_TOP + Math.ceil(count / COLS) * ROW_H);
    this.follow(m);
    if (pressed === "new") return this.nav.create(undefined, undefined, () => this.nav.library());
    if (pressed === "tab") { sfx.menuConfirm(); return this.nav.community(); }
    if (pressed === "back" || m.back) { sfx.menuBack(); return this.nav.title(); }
    if (pressed?.startsWith("c")) {
      const e = this.entries[Number(pressed.slice(1))];
      if (e.status === "queued" || e.status === "generating") return this.nav.generating(e);
      this.selected = e;
      this.detail = e.status === "ready" ? new CharacterDetail(e) : null;
      this.deleteArmed = -1;
      this.detailMenu.focus = 0;
    }
    return null;
  }

  private updateDetail(e: LibraryEntry, m: MenuInput, taps: ReturnType<typeof consumeTaps>): Screen | null {
    const pressed = this.detailMenu.update(this.detailButtons(e), m, taps);
    if (pressed === "practice") return this.nav.practice(libraryChoices([e])[0], this.device, () => this.nav.library());
    if (pressed === "copy") { sfx.menuConfirm(); this.copyDrawing(e); }
    if (pressed === "retry") this.retry(e);
    if (pressed === "sounds") this.addSounds(e);
    if (pressed === "public") this.flipPublic(e);
    if (pressed === "favorite") this.flipFavorite(e);
    if (pressed === "share") this.share(e);
    if (pressed === "delete") {
      if (this.deleteArmed >= 0 && this.t - this.deleteArmed < 3) this.remove(e);
      else this.deleteArmed = this.t;
    }
    if (pressed === "back" || m.back) {
      sfx.menuBack();
      this.selected = null;
      // starring moves it in the order: the highlight goes where it went
      const i = this.entries.findIndex((x) => x.id === e.id);
      if (i >= 0) this.menu.focus = i;
    }
    return null;
  }

  /** Brings the focused cell on screen when the focus moves or a direction is pressed. */
  private follow(m: MenuInput): void {
    const f = this.menu.focus;
    if (f === this.followed && !(m.up || m.down || m.left || m.right)) return;
    this.followed = f;
    if (f >= this.entries.length) return;
    const c = this.cell(f);
    this.scroll.reveal(c.y - PAD_TOP, c.y + ROW_H - GAP);
  }

  private flipPublic(e: LibraryEntry): void {
    library.setPublic(e.id, !e.public).then(
      ({ character }) => { e.public = character.public; void refreshLibrary(); },
      (error: unknown) => {
        console.error(`public ${e.id} failed`, error);
        this.problem = error instanceof Error ? error.message : String(error);
      },
    );
  }

  /** Stars it or takes the star off; the library comes back in its new order. */
  private flipFavorite(e: LibraryEntry): void {
    const on = e.favorite === undefined;
    library.favorite(e.id, on).then(
      () => { e.favorite = on ? Date.now() : undefined; void refreshLibrary(); },
      (error: unknown) => {
        console.error(`favorite ${e.id} failed`, error);
        this.problem = error instanceof Error ? error.message : String(error);
      },
    );
  }

  private share(e: LibraryEntry): void {
    shareCharacter(e, ownReady(e)).then(
      (text) => { this.shareNote = text ? { text, at: this.t } : null; },
      (error: unknown) => { this.shareNote = null; this.problem = error instanceof Error ? error.message : String(error); },
    );
  }

  /** A character of theirs, or one they saved, without its own sounds: from before the second pass, or its pass failed. */
  private canAddSounds(e: LibraryEntry): boolean {
    const def = roster[e.id];
    return (ownReady(e) || (!!e.saved && e.status === "ready")) && !e.polishing && !playingAsGuest() && !!def && !hasOwnSounds(def);
  }

  private addSounds(e: LibraryEntry): void {
    this.asking = true;
    library.addSounds(e.id).then(
      () => { sfx.menuConfirm(); return refreshLibrary(); },
      (error: unknown) => {
        console.error(`add sounds ${e.id} failed`, error);
        this.problem = error instanceof Error ? error.message : String(error);
      },
    ).finally(() => { this.asking = false; });
  }

  private retry(e: LibraryEntry): void {
    library.retry(e.id).then(
      ({ character, standing }) => { myLibrary.standing = standing; this.next = this.nav.generating(character); void refreshLibrary(); },
      (error: unknown) => {
        console.error(`retry ${e.id} failed`, error);
        this.problem = error instanceof Error ? error.message : String(error);
      },
    );
  }

  private remove(e: LibraryEntry): void {
    this.deleteArmed = -1;
    (e.saved ? library.unsave(e.id) : library.remove(e.id)).then(
      () => { sfx.menuBack(); this.selected = null; void refreshLibrary(); },
      (error: unknown) => {
        console.error(`delete ${e.id} failed`, error);
        this.problem = error instanceof Error ? error.message : String(error);
      },
    );
  }

  draw(ctx: CanvasRenderingContext2D, dt: number): void {
    bg(ctx, this.t);
    if (this.selected) this.drawDetail(ctx, this.selected, dt);
    else this.drawGrid(ctx);
    const error = this.problem || myLibrary.error;
    if (error) label(ctx, error, VIEW_W / 2, VIEW_H - 170, grow(24, 11), RED);
  }

  private drawGrid(ctx: CanvasRenderingContext2D): void {
    const buttons = this.gridButtons();
    drawCharTabs(ctx, "mine", buttons[this.menu.focus]?.id === "tab");
    const note = myLibrary.standing && standingWords(myLibrary.standing).short;
    if (note) label(ctx, note, VIEW_W / 2 + 280, VIEW_H - 84, grow(26, 12), PENCIL, "left", 700, VIEW_W / 2 - 320);
    if (!myLibrary.entries) label(ctx, "…", VIEW_W / 2, 500, 60, PENCIL);
    else if (!this.entries.length) label(ctx, "nothing here yet: draw your first fighter", VIEW_W / 2, 480, 40, PENCIL);
    const focus = this.menu.focus;
    this.scroll.draw(ctx, () => this.entries.forEach((e, i) => {
      const c = this.cell(i);
      if (this.scroll.shows(c.y - PAD_TOP, ROW_H)) {
        const y = this.scroll.at(c.y);
        drawCharacterCell(ctx, e, c.x, y, ART, this.t + i * 0.2, i === focus);
        if (e.favorite !== undefined) drawFavoriteStar(ctx, c.x + ART - 22, y + 22, 24);
      } else if (this.scroll.shows(c.y - PAD_TOP - PRELOAD_ROWS * ROW_H, (PRELOAD_ROWS + 1) * ROW_H)) preloadArt(e);
    }));
    this.menu.draw(ctx, buttons);
  }

  private drawDetail(ctx: CanvasRenderingContext2D, e: LibraryEntry, dt: number): void {
    if (this.detail) {
      const rows = this.rows(e);
      const focused = this.detailMenu.focused(this.detailButtons(e));
      const active = rows.find((r) => hover(r.x, r.y, r.w, r.h)) ?? rows.find((r) => focused?.id === `m${r.i}`) ?? null;
      this.detail.draw(ctx, rows, active, dt);
      if (ownReady(e) && canShare(e)) label(ctx, SHARE_COPY.ownNote, DEMO.x, SHARING_Y, grow(28, 12), INK, "left", 700, DEMO.w);
      if (ownReady(e) && playingAsGuest()) label(ctx, "sign in to share it with everyone", DEMO.x, SHARING_Y + 80, grow(28, 12), PENCIL, "left", 700, DEMO.w);
    } else {
      drawCharacterArt(ctx, e, 160, 110, 640, this.t);
      title(ctx, "FAILED", 870, 200, 96, RED, "left");
      const h = wrapped(ctx, e.error ?? "couldn't be made", 870, 280, 860, grow(32, 13), RED, 8, "left");
      if (e.retryable) wrapped(ctx, "TRY AGAIN is free: it doesn't count against today's characters", 870, 280 + h + 30, 860, grow(26, 12), PENCIL, 3, "left");
    }
    this.detailMenu.draw(ctx, this.detailButtons(e));
    if (this.shareNote && this.t - this.shareNote.at < 3) label(ctx, this.shareNote.text, VIEW_W / 2, VIEW_H - 170, grow(28, 12), INK);
  }
}

/** One of the player's own, finished: its sharing is theirs to set. */
const ownReady = (e: LibraryEntry): boolean => !e.starter && !e.saved && e.status === "ready";

/** Under the preview: what sharing does, then the two boxes. */
const SHARING_Y = 760;

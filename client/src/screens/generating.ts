import { VIEW_H, VIEW_W } from "../render/camera";
import type { MenuInput } from "../input/devices";
import { consumeTaps } from "../input/pointer";
import { fingers } from "../input/fingers";
import { sfx } from "../audio/audio";
import { library } from "../account";
import { libraryChoices, myLibrary, refreshLibrary } from "../fighters";
import type { LibraryEntry } from "../../../shared/account";
import { bg, grow, hover, label, type Screen } from "./ui";
import { ButtonMenu, type Button } from "./buttons";
import { characterStatus, drawCharacterArt, RED, restWords } from "./character";
import { etaWords, generationProgress } from "./generation-progress";
import { INK, PENCIL, hatch, inkLine, inkRect } from "../render/paper";
import { wrapped } from "./text";
import { CharacterDetail, moveRows } from "./charcard";
import type { Nav } from "./nav";

const POLL_S = 2;
const ART = 560;
/** Text and buttons: a mouse's, and a finger's (read on a phone). */
const DESK = { button: { h: 110, size: 36, big: 44 }, label: 34, below: 26, status: 38, error: 24 };
const TOUCH = { button: { h: 140, size: 46, big: 54 }, label: 50, below: 40, status: 46, error: 34 };

/** The character generator at work on one character: its stage while it runs, the fighter once it's done. */
export class GeneratingScreen implements Screen {
  t = 0;
  private detail: CharacterDetail | null = null;
  private menu = new ButtonMenu();
  private sincepoll = 0;
  private polling = false;
  private pollError = "";
  /** Where the bar is drawn up to; null until the first frame shows where the character generator already is. */
  private shown: number | null = null;

  private retrying = false;
  private readonly look = fingers() ? TOUCH : DESK;

  constructor(private nav: Nav, public entry: LibraryEntry) {}

  get done(): boolean {
    return this.entry.status === "ready" || this.entry.status === "failed";
  }

  private buttons(): Button[] {
    const { h, size, big } = this.look.button, y = VIEW_H - 40 - h, w = 520;
    const library: Button = { id: "back", x: VIEW_W / 2 + 20, y, w, h, text: "GO TO MY CHARACTERS", size };
    if (this.entry.status === "ready") return [
      { id: "battle", x: VIEW_W / 2 - w - 20, y, w, h, text: "BATTLE WITH IT", size: big },
      library,
    ];
    if (this.entry.retryable) return [
      { id: "retry", x: VIEW_W / 2 - w - 20, y, w, h, text: "TRY AGAIN", size: big, disabled: this.retrying },
      library,
    ];
    return [{ ...library, x: VIEW_W / 2 - w / 2 }];
  }

  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    this.sincepoll += dt;
    // once it's a fighter the library's fetches carry it on: the generator's second pass lands a new bundle
    const fresh = this.done ? myLibrary.entries?.find((x) => x.id === this.entry.id) : undefined;
    if (fresh && (fresh.bundleUrl !== this.entry.bundleUrl || fresh.polishing !== this.entry.polishing)) this.entry = fresh;
    if (!this.done && !this.polling && this.sincepoll >= POLL_S) this.poll();
    const pressed = this.menu.update(this.buttons(), m, consumeTaps());
    if (pressed === "battle") {
      const choice = libraryChoices([this.entry])[0];
      if (!choice) throw new Error(`ready character ${this.entry.id} has no bundle`);
      return this.nav.battle(choice);
    }
    if (pressed === "retry") this.retry();
    if (pressed === "back" || m.back) { sfx.menuBack(); return this.nav.library(); }
    return null;
  }

  draw(ctx: CanvasRenderingContext2D, dt: number): void {
    bg(ctx, this.t);
    const e = this.entry;
    if (e.status === "ready") {
      if (this.detail?.entry !== e) this.detail = new CharacterDetail(e);
      const rows = moveRows(e, this.detail.movesTop);
      this.detail.draw(ctx, rows, rows.find((r) => hover(r.x, r.y, r.w, r.h)) ?? null, dt);
    } else {
      const x = (VIEW_W - ART) / 2, y = 70;
      drawCharacterArt(ctx, e, x, y, ART, this.t);
      if (e.status === "failed") {
        const status = characterStatus(e, this.t);
        if (status) wrapped(ctx, status.text, VIEW_W / 2, y + ART + 60, 1200, this.look.status, status.color, 2);
      } else this.drawProgress(ctx, e, y + ART + 50, dt);
    }
    if (this.pollError) label(ctx, this.pollError, VIEW_W / 2, VIEW_H - 80 - this.look.button.h, this.look.error, RED);
    this.menu.draw(ctx, this.buttons());
  }

  /** How far along the character generator is. The bar glides to each new reading and never goes back. */
  private drawProgress(ctx: CanvasRenderingContext2D, e: LibraryEntry, y: number, dt: number): void {
    const p = generationProgress(e);
    this.shown = this.shown === null ? p.done : Math.max(this.shown, this.shown + (p.done - this.shown) * Math.min(1, dt * 3));
    // shaded in pencil, its edge still being drawn: alive even while a long step creeps
    const w = 760, h = 34, x = (VIEW_W - w) / 2, fill = w * this.shown;
    if (fill > 0) {
      ctx.save();
      ctx.beginPath(); ctx.rect(x, y, fill, h); ctx.clip();
      ctx.globalAlpha = 0.22; ctx.fillStyle = INK; ctx.fillRect(x, y, fill, h);
      ctx.globalAlpha = 1; hatch(ctx, x, y, fill, h, INK);
      ctx.restore();
      inkLine(ctx, x + fill, y + 2, x + fill, y + h - 2, INK, 3, 7, true);
    }
    inkRect(ctx, x, y, w, h, INK, 2);
    const dots = ".".repeat(1 + (Math.floor(this.t * 2) % 3));
    const resting = e.status === "queued" ? myLibrary.standing?.resting : null;
    const { label: big, below: small } = this.look;
    const rest = resting && restWords(resting);
    label(ctx, `${rest ? rest.queued : p.label}${dots}`, VIEW_W / 2, y + h + 16 + big, big, e.status === "queued" ? PENCIL : INK);
    const below = rest ? rest.below : p.etaS !== null ? etaWords(p.etaS) : "";
    if (below) label(ctx, below, VIEW_W / 2, y + h + big * 1.47 + small * 1.6, small, PENCIL);
  }

  private retry(): void {
    this.retrying = true;
    library.retry(this.entry.id).then(
      ({ character, standing }) => { this.entry = character; myLibrary.standing = standing; this.shown = 0; this.pollError = ""; void refreshLibrary(); },
      (error: unknown) => {
        console.error(`retry ${this.entry.id} failed`, error);
        this.pollError = error instanceof Error ? error.message : String(error);
      },
    ).finally(() => { this.retrying = false; });
  }

  private poll(): void {
    this.polling = true;
    library.get(this.entry.id).then(
      ({ character }) => {
        this.entry = character;
        this.pollError = "";
        if (this.done) { sfx.menuConfirm(); void refreshLibrary(); }
      },
      (error: unknown) => {
        console.error(`progress poll for ${this.entry.id} failed`, error);
        this.pollError = error instanceof Error ? error.message : String(error);
      },
    ).finally(() => { this.polling = false; this.sincepoll = 0; });
  }
}

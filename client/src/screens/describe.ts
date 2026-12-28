import { VIEW_H, VIEW_W } from "../render/camera";
import { PENCIL } from "../render/paper";
import type { MenuInput } from "../input/devices";
import { consumeTaps } from "../input/pointer";
import { fingers } from "../input/fingers";
import { uncoveredView } from "../input/keyboard";
import { sfx } from "../audio/audio";
import { HINT_DESCRIPTION_MAX, HINT_MOVE_MAX, HINT_MOVES, HINT_NAME_MAX, type CharacterHint, type HintMove } from "../../../shared/account";
import { library, playingAsGuest } from "../account";
import { bg, card, label, title, settings, saveSettings, type Screen, INK } from "./ui";
import { ButtonMenu, inside, type Button } from "./buttons";
import { RED, restWords } from "./character";
import { myLibrary } from "../fighters";
import type { DrawPad } from "./pad";
import { padPng } from "./padtools";
import { characterDraft } from "./create";
import { STROKES_MAX_BYTES } from "../../../shared/strokes";
import { TextField } from "./textfield";
import type { Nav } from "./nav";
import { tourBegin } from "./tour";
import { wrapped } from "./text";
import { ARROW } from "./movedemo";
import type { Dir } from "./demorun";

interface Rect { x: number; y: number; w: number; h: number }
interface Field extends Rect { font: number }
interface Layout {
  art: Rect;
  label: number;
  name: Field;
  desc: Field;
  /** ADVANCED: a box for each special, around the drawing. */
  moves?: Record<HintMove, Field>;
  /** "leave both empty…" under the description, when it's shown. */
  hint?: { x: number; y: number; size: number };
  /** The line about paused characters. */
  resting: { x: number; y: number; w: number; size: number };
  pub: Rect & { size: number };
  advanced: Rect & { size: number };
  send: Rect & { size: number };
  /** KEEP DRAWING's x; the rest as `send`. */
  backX: number;
}

const DESK: Layout = {
  art: { x: 120, y: 150, w: 720, h: 720 },
  label: 26,
  name: { x: 960, y: 200, w: 840, h: 96, font: 44 },
  desc: { x: 960, y: 380, w: 840, h: 250, font: 26 },
  hint: { x: 960, y: 668, size: 24 },
  resting: { x: 960, y: 960, w: 960, size: 24 },
  pub: { x: 960, y: 690, w: 480, h: 80, size: 32 },
  advanced: { x: 1460, y: 690, w: 340, h: 80, size: 30 },
  send: { x: 960, y: 800, w: 400, h: 110, size: 34 },
  backX: 1400,
};

/** A finger's: the form takes most of the screen, its words big enough to read on a phone. */
const TOUCH: Layout = {
  art: { x: 50, y: 160, w: 600, h: 600 },
  label: 40,
  name: { x: 720, y: 196, w: 1150, h: 130, font: 64 },
  desc: { x: 720, y: 426, w: 1150, h: 300, font: 46 },
  hint: { x: 720, y: 778, size: 34 },
  resting: { x: 50, y: 820, w: 600, size: 30 },
  pub: { x: 720, y: 800, w: 640, h: 100, size: 40 },
  advanced: { x: 1380, y: 800, w: 490, h: 100, size: 38 },
  send: { x: 720, y: 930, w: 560, h: 130, size: 46 },
  backX: 1310,
};

/**
 * ADVANCED, laid out like the drawing's own spec sheet: name over it, a special on each side of it (neutral and up on
 * the left, side and down on the right), the description across the bottom, every button in one row under that.
 */
function sheet(o: { label: number; nameFont: number; moveFont: number; descFont: number; button: number; resting: number }): Layout {
  const col = 540, left = 90, right = 1920 - 90 - col, top = 300, box = 200, rowGap = 90;
  const move = (x: number, row: number): Field => ({ x, y: top + row * (box + rowGap), w: col, h: box, font: o.moveFont });
  return {
    art: { x: 700, y: 250, w: 520, h: 520 },
    label: o.label,
    name: { x: 700, y: 150, w: 520, h: 76, font: o.nameFont },
    moves: { special: move(left, 0), up: move(left, 1), side: move(right, 0), down: move(right, 1) },
    desc: { x: left, y: 850, w: 1920 - 2 * left, h: 90, font: o.descFont },
    resting: { x: right, y: 120, w: col, size: o.resting },
    pub: { x: left, y: 970, w: 460, h: 90, size: o.button },
    advanced: { x: 570, y: 970, w: 320, h: 90, size: o.button },
    send: { x: 1050, y: 970, w: 380, h: 90, size: o.button },
    backX: 1450,
  };
}
const DESK_SHEET = sheet({ label: 26, nameFont: 40, moveFont: 28, descFont: 28, button: 32, resting: 22 });
const TOUCH_SHEET = sheet({ label: 34, nameFont: 52, moveFont: 38, descFont: 38, button: 38, resting: 28 });

const NAME_CAPTION = "NAME (optional)";
const DESC_CAPTION = "WHAT IS IT? WHAT DOES IT DO? (optional)";
const MOVES = Object.keys(HINT_MOVES) as HintMove[];

const MOVE_DIR: Record<HintMove, Dir> = { special: "n", side: "f", up: "u", down: "d" };
const moveCaption = (k: HintMove): string => `${ARROW[MOVE_DIR[k]]}  ${HINT_MOVES[k].toUpperCase()}`;

/**
 * Between the pad and creation: an optional name and a line or two about the character, so the
 * player can steer the design ("it's a tank, the barrel shoots", "the tail is a whip").
 */
export class DescribeScreen implements Screen {
  t = 0;
  private menu = new ButtonMenu();
  private name: TextField;
  private description: TextField;
  /** A box for each special, around the drawing while ADVANCED is on. */
  private moves: Record<HintMove, TextField>;
  private sending = false;
  /** Listed in COMMUNITY for anyone to save. */
  private pub = true;
  private problem = "";
  private next: Screen | null = null;
  private touch: boolean;
  private draft = characterDraft();

  constructor(private nav: Nav, private pad: DrawPad, hint: CharacterHint | undefined, private leavePad: () => Screen) {
    pad.locked = true;
    const touch = (this.touch = fingers());
    // on a phone the keyboard would cover the page before it's been seen: it comes up when a field is tapped
    this.name = new TextField({ maxLength: HINT_NAME_MAX, upper: true, quiet: touch, value: hint?.name, onSubmit: () => this.description.el.focus(), onCancel: () => this.back() });
    this.description = new TextField({ maxLength: HINT_DESCRIPTION_MAX, multiline: true, quiet: true, value: hint?.description, onSubmit: () => (settings.advanced ? this.moves[MOVES[0]].el.focus() : this.send()), onCancel: () => this.back() });
    this.moves = Object.fromEntries(MOVES.map((k, i) => [k, new TextField({
      maxLength: HINT_MOVE_MAX, multiline: true, quiet: true, value: hint?.moves?.[k],
      onSubmit: () => (i + 1 < MOVES.length ? this.moves[MOVES[i + 1]].el.focus() : this.send()), onCancel: () => this.back(),
    })])) as Record<HintMove, TextField>;
    this.menu.focus = playingAsGuest() ? 0 : 1;
  }

  private get L(): Layout {
    return settings.advanced ? (this.touch ? TOUCH_SHEET : DESK_SHEET) : this.touch ? TOUCH : DESK;
  }

  abandon(): void {
    this.dispose();
  }

  buttons(): Button[] {
    const { pub, send, backX } = this.L;
    return [
      // a guest's characters stay out of COMMUNITY until they sign in
      ...(playingAsGuest() ? [] : [{ id: "public", ...pub, text: "SHARE WITH EVERYONE", checked: this.pub, disabled: this.sending }]),
      { id: "send", ...send, text: this.sending ? "…" : "CREATE CHARACTER", disabled: this.sending },
      { id: "back", ...send, x: backX, text: "KEEP DRAWING", disabled: this.sending },
      // last, so focus still starts on CREATE CHARACTER
      { id: "advanced", ...this.L.advanced, text: "ADVANCED", checked: settings.advanced, disabled: this.sending },
    ];
  }

  /** The field being typed into while a phone's keyboard covers part of the screen, and where it goes instead. */
  private typing(): { field: TextField; at: Field; caption: string; open: Rect } | null {
    if (!this.touch) return null;
    const field = this.fields().find((f) => document.activeElement === f.el);
    const open = field && uncoveredView();
    if (!field || !open) return null;
    const move = MOVES.find((k) => this.moves[k] === field), long = field === this.description || !!move;
    const base = long ? TOUCH.desc : TOUCH.name;
    const w = Math.min(base.w, open.w - 80), y = open.y + Math.min(110, open.h * 0.2);
    const h = long ? Math.max(base.font * 2.4, Math.min(base.h, open.y + open.h - y - 30)) : base.h;
    const caption = move ? moveCaption(move) : field === this.description ? DESC_CAPTION : NAME_CAPTION;
    return { field, at: { x: open.x + (open.w - w) / 2, y, w, h, font: base.font }, caption, open };
  }

  private fields(): TextField[] {
    return [this.name, this.description, ...MOVES.map((k) => this.moves[k])];
  }

  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    if (this.next) { this.dispose(); return this.next; }
    const hint = this.hint();
    this.draft.keep(`${this.pad.revision} ${JSON.stringify(hint)}`, async () => ({ marks: await this.pad.saved(), hint }));
    const taps = consumeTaps();
    const typing = this.typing();
    if (typing) {
      // a tap off the field puts the keyboard away
      if (taps.some((p) => !inside(p, typing.at))) typing.field.el.blur();
      return null;
    }
    const pressed = this.menu.update(this.buttons(), m, taps);
    if (pressed === "public") this.pub = !this.pub;
    else if (pressed === "advanced") {
      (document.activeElement as HTMLElement | null)?.blur();
      settings.advanced = !settings.advanced;
      saveSettings();
    }
    else if (pressed === "send") this.send();
    else if (pressed === "back" || (m.back && !this.sending)) return this.back();
    return null;
  }

  draw(ctx: CanvasRenderingContext2D): void {
    bg(ctx, this.t);
    const L = this.L, typing = this.typing();
    for (const f of this.fields()) f.el.style.visibility = typing ? (f === typing.field ? "" : "hidden") : "";
    if (typing) {
      this.field(ctx, typing.field, typing.caption, typing.at);
      // the drawing, in what room is left under the field
      const { at, open } = typing, top = at.y + at.h + 40, size = Math.min(520, open.y + open.h - top - 30, open.w - 80);
      if (size >= 240) this.drawArt(ctx, { x: open.x + (open.w - size) / 2, y: top, w: size, h: size });
      return;
    }
    title(ctx, "WHO IS THIS?", VIEW_W / 2, settings.advanced ? 80 : 90, this.touch ? 64 : 56);
    this.drawArt(ctx, L.art);
    this.field(ctx, this.name, NAME_CAPTION, L.name);
    this.field(ctx, this.description, DESC_CAPTION, L.desc);
    for (const k of MOVES) {
      const at = L.moves?.[k];
      if (at) this.field(ctx, this.moves[k], moveCaption(k), at);
      else this.moves[k].el.style.visibility = "hidden";
    }
    if (L.hint && !this.name.value && !this.description.value) label(ctx, "leave both empty and it's all read from the drawing", L.hint.x, L.hint.y, L.hint.size, PENCIL, "left");
    const buttons = this.buttons();
    this.menu.draw(ctx, buttons);
    const resting = myLibrary.standing?.resting;
    if (resting) wrapped(ctx, restWords(resting).sent, L.resting.x, L.resting.y, L.resting.w, L.resting.size, PENCIL, 2, "left");
    if (this.problem) label(ctx, this.problem, VIEW_W / 2, VIEW_H - 40, this.touch ? 36 : 28, RED);
  }

  /** What's been typed so far, as it's sent: the specials only while they're shown. */
  private hint(): CharacterHint {
    const moves = settings.advanced ? Object.fromEntries(MOVES.map((k) => [k, this.moves[k].value.trim()]).filter(([, v]) => v)) : {};
    return { name: this.name.value.trim(), description: this.description.value.trim(), ...(Object.keys(moves).length ? { moves } : {}) };
  }

  private drawArt(ctx: CanvasRenderingContext2D, art: Rect): void {
    card(ctx, art.x - 6, art.y - 6, art.w + 12, art.h + 12, INK, false);
    this.pad.draw(ctx, art);
  }

  /** A field's caption and card, with its <input> laid over the card. */
  private field(ctx: CanvasRenderingContext2D, field: TextField, caption: string, at: Field): void {
    const pad = field === this.name ? 14 : 16;
    label(ctx, caption, at.x, at.y - 22, this.L.label, PENCIL, "left", 800);
    card(ctx, at.x, at.y, at.w, at.h, INK, document.activeElement === field.el);
    field.place(at.x + 20, at.y + pad, at.w - 40, at.h - pad * 2, at.font);
  }

  private back(): Screen {
    sfx.menuBack();
    const hint = this.hint();
    this.dispose();
    this.pad.locked = false;
    return this.nav.create(this.pad, hint, this.leavePad);
  }

  private dispose(): void {
    for (const f of this.fields()) f.remove();
  }

  private send(): void {
    if (this.sending) return;
    this.sending = true;
    this.problem = "";
    const hint = this.hint();
    (async () => {
      const out = await padPng(this.pad);
      if ("problem" in out) throw new Error(out.problem);
      const strokes = this.pad.strokes();
      const bytes = JSON.stringify(strokes).length;
      if (bytes > STROKES_MAX_BYTES) console.error(`the drawing's strokes are ${bytes} bytes, over ${STROKES_MAX_BYTES}: sent without them`);
      return library.create(out.png, bytes > STROKES_MAX_BYTES ? null : strokes, hint, this.pub);
    })().then(
      ({ character, standing }) => {
        const hadOwn = (myLibrary.entries ?? []).some((e) => !e.starter && !e.saved);
        myLibrary.standing = standing;
        if (myLibrary.entries) myLibrary.entries = [character, ...myLibrary.entries];
        this.draft.clear();
        sfx.menuConfirm();
        tourBegin(character, hadOwn);
        this.next = this.nav.library();
      },
      (error: unknown) => {
        console.error("character upload failed", error);
        this.problem = error instanceof Error ? error.message : String(error);
        this.sending = false;
      },
    );
  }
}

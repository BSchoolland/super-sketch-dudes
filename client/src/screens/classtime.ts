import { VIEW_H, VIEW_W } from "../render/camera";
import { PENCIL } from "../render/paper";
import type { MenuInput } from "../input/devices";
import { consumeTaps } from "../input/pointer";
import { sfx } from "../audio/audio";
import { api, signedIn } from "../account";
import { feedbackApi } from "../feedback";
import { FEEDBACK_MAX, type FeedbackItem } from "../../../shared/feedback";
import { classTime, tryClassPass } from "../classtime";
import { bg, card, grow, label, small, tapWord, title, type Screen, INK } from "./ui";
import { ButtonMenu, type Button } from "./buttons";
import { RED } from "./character";
import { TextField } from "./textfield";
import { wrapLines } from "./text";
import { DrawPad } from "./pad";
import { PadTools, padPng, picturePixels } from "./padtools";
import { FeedbackListScreen } from "./feedbacklist";

/** Ben's note: wider and bigger on a small screen. */
const noteLayout = (): { w: number; x: number; size: number; line: number; gap: number } => {
  const w = small() ? 1640 : 1240, size = grow(27, 11);
  return { w, x: (VIEW_W - w) / 2, size, line: size * 1.3, gap: small() ? 12 : 18 };
};

function note(characters: number | null): string[] {
  return [
    "Hey guys, Ben here.",
    `Awesome to see how much you're liking the game! There've been ${characters ?? "lots of"} characters created already. Very exciting! I have big plans to improve the game and add more cool stuff.`,
    "But… you really shouldn't be playing so much in class ;)",
    "So I've blocked the game during school (at least while you're at school on a Chromebook) before you get caught and it gets blocked anyway. You'll be able to play again at 3:00.",
    "In the meantime, I added this feedback system. You can use it to say anything you want about the game, your ideas for it, or things you want to see changed or added! I'll be reading these.",
    "Anyways, thanks for the support and for playing the game so much! I hope you all keep playing, just not in class :P",
    "Got the passcode? Type it in below.",
  ];
}

/** What a school Chromebook sees during class; it lets go when class time ends, or for the passcode. */
export class ClassScreen implements Screen {
  t = 0;
  private menu = new ButtonMenu();
  private bottomY = 0;
  private field: TextField | null = null;
  private trying = false;
  private wrong = false;
  constructor(private onDone: () => Screen) {}

  /** The passcode box's and its buttons' height. */
  private get boxH(): number {
    return small() ? 100 : 84;
  }

  abandon(): void {
    this.field?.remove();
  }

  private buttons(): Button[] {
    const y = this.bottomY;
    return [
      { id: "unlock", x: VIEW_W / 2 + 10, y, w: 300, h: this.boxH, text: this.trying ? "…" : "UNLOCK", size: 34, disabled: this.trying },
      { id: "feedback", x: VIEW_W / 2 + 330, y, w: 420, h: this.boxH, text: "SEND FEEDBACK", size: 34 },
    ];
  }

  private unlock(): void {
    const pass = this.field?.value.trim() ?? "";
    if (!pass || this.trying) return;
    this.trying = true; this.wrong = false;
    tryClassPass(pass).then(
      (ok) => { this.trying = false; this.wrong = !ok; if (ok) sfx.menuConfirm(); },
      (error: unknown) => { this.trying = false; this.wrong = true; console.error("passcode check failed", error); },
    );
  }

  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    if (!classTime.blocked) { this.field?.remove(); return this.onDone(); }
    if (!this.bottomY) return null;
    this.field ??= new TextField({ type: "password", maxLength: 40, quiet: true, onSubmit: () => this.unlock(), onCancel: () => {} });
    const pressed = this.menu.update(this.buttons(), m, consumeTaps());
    if (pressed === "unlock") this.unlock();
    if (pressed === "feedback") { this.field.remove(); this.field = null; return new FeedbackScreen(() => this); }
    return null;
  }

  draw(ctx: CanvasRenderingContext2D): void {
    bg(ctx, this.t);
    title(ctx, "To keep this site from getting banned…", VIEW_W / 2, 100, 56);
    let y = 170;
    const n = noteLayout();
    for (const para of note(classTime.characters)) {
      const lines = wrapLines(ctx, para, n.w, n.size, 6, 600);
      lines.forEach((l, i) => label(ctx, l, n.x, y + i * n.line, n.size, INK, "left", 600));
      y += lines.length * n.line + n.gap;
    }
    this.bottomY = Math.min(y + 4, VIEW_H - this.boxH - 26);
    const box = { x: VIEW_W / 2 - 430, y: this.bottomY, w: 420, h: this.boxH };
    card(ctx, box.x, box.y, box.w, box.h, INK, document.activeElement === this.field?.el);
    if (!this.field?.value) label(ctx, "passcode", box.x + box.w / 2, box.y + box.h / 2 + 10, grow(28, 12), PENCIL);
    this.field?.place(box.x + 16, box.y + 8, box.w - 32, box.h - 16, 32);
    if (this.wrong) label(ctx, "That's not it.", VIEW_W / 2, this.bottomY + 120, grow(28, 12), RED);
    this.menu.draw(ctx, this.buttons());
  }
}

const BOX = { x: 160, y: 240, w: 1040, h: 460 };
const THUMB = { x: 1260, y: 240, w: 460, h: 460 };

/**
 * Anything a player wants to tell Ben about the game, with an optional sketch; it lands in feedback.jsonl on the server.
 * A signed-in player with feedback on file gets PAST FEEDBACK; Ben gets his INBOX of everyone's.
 */
export class FeedbackScreen implements Screen {
  t = 0;
  private menu = new ButtonMenu();
  private field: TextField;
  private pad = new DrawPad(SKETCH_PAD);
  private sending = false;
  private sent = false;
  private problem = "";
  /** The PAST FEEDBACK or INBOX list, once fetched. */
  private past: { items: FeedbackItem[]; admin: boolean } | null = null;

  constructor(private onBack: () => Screen) {
    this.field = new TextField({ maxLength: FEEDBACK_MAX, multiline: true, onSubmit: () => this.send(), onCancel: () => this.field.el.blur() });
    if (signedIn()) void this.loadPast();
  }

  private async loadPast(): Promise<void> {
    try {
      const mine = await feedbackApi.mine();
      this.past = mine.admin ? { items: (await feedbackApi.all()).items, admin: true } : { items: mine.items, admin: false };
    } catch (e) {
      console.error("past feedback failed", e);
      this.problem = `past feedback failed: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  enter(): void { this.field.el.style.display = this.sent ? "none" : ""; }
  abandon(): void { this.field.remove(); }

  private pastButton(): Button[] {
    const p = this.past;
    if (!p?.items.length) return [];
    const waiting = p.admin ? p.items.filter((i) => i.player && !i.response).length : p.items.filter((i) => i.response && !i.response.seenAt).length;
    const text = p.admin ? `INBOX${waiting ? ` (${waiting})` : ""}` : `PAST FEEDBACK${waiting ? ` (${waiting} NEW)` : ""}`;
    return [{ id: "past", x: VIEW_W - 560, y: 50, w: 520, h: 90, text, size: 32, disabled: this.sending }];
  }

  private buttons(): Button[] {
    const y = BOX.y + BOX.h + 60;
    if (this.sent) return [{ id: "back", x: VIEW_W / 2 - 220, y, w: 440, h: 100, text: "DONE", size: 34 }, ...this.pastButton()];
    return [
      { id: "sketch", ...THUMB, text: "", custom: true, disabled: this.sending },
      { id: "send", x: VIEW_W / 2 - 460, y, w: 440, h: 100, text: this.sending ? "…" : "SEND", size: 34, disabled: this.sending || (!this.field.value.trim() && this.pad.blank) },
      { id: "back", x: VIEW_W / 2 + 20, y, w: 440, h: 100, text: "BACK", size: 34, disabled: this.sending },
      ...this.pastButton(),
    ];
  }

  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    const typing = document.activeElement === this.field.el;
    const pressed = this.menu.update(this.buttons(), typing ? { ...m, confirm: false, left: false, right: false, up: false, down: false } : m, consumeTaps());
    if (pressed === "send") this.send();
    if (pressed === "sketch") { this.field.el.style.display = "none"; return new SketchScreen(this.pad, () => this, { prompt: "sketch your idea" }); }
    if (pressed === "past" && this.past) { this.field.el.style.display = "none"; return new FeedbackListScreen(this.past.items, this.past.admin, () => this); }
    if (pressed === "back" || (m.back && !typing && !this.sending)) { sfx.menuBack(); this.field.remove(); return this.onBack(); }
    return null;
  }

  draw(ctx: CanvasRenderingContext2D): void {
    bg(ctx, this.t);
    title(ctx, "FEEDBACK", VIEW_W / 2, 100, 60);
    const buttons = this.buttons();
    if (this.sent) {
      label(ctx, "Thanks! Ben will read it.", VIEW_W / 2, BOX.y + BOX.h / 2, 40, INK, "center", 800);
    } else {
      label(ctx, "Anything about the game: ideas, bugs, what you want changed or added.", BOX.x, BOX.y - 30, grow(28, 12), PENCIL, "left", 700, BOX.w);
      card(ctx, BOX.x, BOX.y, BOX.w, BOX.h, INK, document.activeElement === this.field.el);
      this.field.place(BOX.x + 24, BOX.y + 20, BOX.w - 48, BOX.h - 40, grow(30, 14));
      label(ctx, `${this.field.value.length} / ${FEEDBACK_MAX}`, BOX.x + BOX.w, BOX.y + BOX.h + 32, grow(20, 10), PENCIL, "right", 600);
      label(ctx, "Draw what you mean (optional)", THUMB.x, THUMB.y - 30, grow(28, 12), PENCIL, "left", 700, THUMB.w);
      card(ctx, THUMB.x, THUMB.y, THUMB.w, THUMB.h, INK, this.menu.focused(buttons)?.id === "sketch");
      if (this.pad.blank) label(ctx, "+ ADD A SKETCH", THUMB.x + THUMB.w / 2, THUMB.y + THUMB.h / 2 + 12, 34, INK, "center", 900);
      else {
        this.pad.draw(ctx, THUMB);
        label(ctx, `${tapWord()} to change it`, THUMB.x + THUMB.w, THUMB.y + THUMB.h + 32, grow(20, 10), PENCIL, "right", 600);
      }
    }
    this.menu.draw(ctx, buttons);
    if (this.problem) label(ctx, this.problem, VIEW_W / 2, VIEW_H - 40, grow(28, 12), RED);
  }

  private send(): void {
    const text = this.field.value.trim();
    if (this.sending || this.sent || (!text && this.pad.blank)) return;
    this.sending = true;
    this.problem = "";
    (async () => {
      const out = this.pad.blank ? null : await padPng(this.pad);
      if (out && "problem" in out) throw new Error(out.problem);
      return api<void>("/feedback", { method: "POST", body: JSON.stringify({ text, png: out?.png }) });
    })().then(
      () => { this.sent = true; this.sending = false; this.field.el.style.display = "none"; this.menu.focus = 0; sfx.menuConfirm(); if (signedIn()) void this.loadPast(); },
      (e: unknown) => { console.error("feedback failed", e); this.problem = e instanceof Error ? e.message : String(e); this.sending = false; },
    );
  }
}

export const SKETCH_PAD = { x: 510, y: 90, w: 900, h: 900 };
const RIGHT = 1490, COL_W = 340;

interface SketchOptions {
  prompt: string;
  /** ATTACH IMAGE and Ctrl+V lay an image on the pad to draw over. */
  attach?: boolean;
}

/** The character creator's pad and tools, for a feedback sketch or Ben's response. */
export class SketchScreen implements Screen {
  t = 0;
  private tools: PadTools;
  private menu = new ButtonMenu();
  private problem = "";
  private readonly onPaste = (e: ClipboardEvent) => {
    const file = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith("image/"));
    if (file) { e.preventDefault(); this.lay(file); }
  };

  constructor(pad: DrawPad, private onDone: () => Screen, private opts: SketchOptions) {
    this.tools = new PadTools(pad);
  }

  enter(): void {
    this.tools.attach();
    if (this.opts.attach) window.addEventListener("paste", this.onPaste);
  }
  abandon(): void { this.leave(); }

  private leave(): void {
    this.tools.detach();
    window.removeEventListener("paste", this.onPaste);
  }

  private buttons(): Button[] {
    const b = [...this.tools.buttons(), { id: "done", x: RIGHT, y: 820, w: COL_W, h: 130, text: "DONE", size: 40 }];
    if (this.opts.attach) b.push({ id: "attach", x: RIGHT, y: 640, w: COL_W, h: 100, text: "ATTACH IMAGE", size: 32 });
    return b;
  }

  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    const pressed = this.menu.update(this.buttons(), m, consumeTaps());
    if (pressed === "done" || m.back) { sfx.menuConfirm(); this.leave(); return this.onDone(); }
    if (pressed === "attach") this.pick();
    else if (pressed) this.tools.press(pressed);
    return null;
  }

  private pick(): void {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = () => { if (input.files?.[0]) this.lay(input.files[0]); };
    input.click();
  }

  private lay(file: File): void {
    this.problem = "";
    picturePixels(file).then(
      (pixels) => this.tools.pad.startFrom(pixels, null),
      (e: unknown) => { console.error("attaching an image failed", e); this.problem = `couldn't use ${file.name}: ${e instanceof Error ? e.message : String(e)}`; },
    );
  }

  draw(ctx: CanvasRenderingContext2D): void {
    bg(ctx, this.t);
    card(ctx, SKETCH_PAD.x - 6, SKETCH_PAD.y - 6, SKETCH_PAD.w + 12, SKETCH_PAD.h + 12, INK, false);
    this.tools.pad.draw(ctx);
    label(ctx, this.opts.prompt, RIGHT + COL_W / 2, 160, 36, INK, "center", 900);
    if (this.opts.attach) label(ctx, "or paste one", RIGHT + COL_W / 2, 776, 22, PENCIL, "center", 600);
    const buttons = this.buttons();
    this.tools.draw(ctx, buttons, this.menu.focused(buttons)?.id);
    this.menu.draw(ctx, buttons);
    if (this.problem) label(ctx, this.problem, VIEW_W / 2, VIEW_H - 40, 28, RED);
  }
}

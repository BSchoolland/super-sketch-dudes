import { VIEW_H, VIEW_W } from "../render/camera";
import { PENCIL } from "../render/paper";
import type { MenuInput } from "../input/devices";
import { claimWheelZoom, consumeTaps, pointer, wheelScroll } from "../input/pointer";
import { sfx } from "../audio/audio";
import { MapPad, MAP_SIZES, TEXT_SIZES, type Layer, type MapTool } from "../mapgen/pad";
import { mapJobsApi, refreshMadeMaps, type MapSource } from "../mapgen/api";
import { refreshBounties } from "../bounties";
import { drawMapBalance } from "./status";
import { COLORS } from "./pad";
import { drawFillLeak } from "./padtools";
import { bg, card, label, saveSettings, settings, title, type Screen, INK } from "./ui";
import { ColorWheel } from "./colorwheel";
import { onPointer, type PointerStroke } from "../input/pointer";
import { ButtonMenu, inside, type Button } from "./buttons";
import { RED } from "./character";
import { TextField } from "./textfield";
import { MAP_NAME_MAX, type MapStrokes } from "../../../shared/map-strokes";
import { Draft } from "../draft";
import { ApiError } from "../account";
/** The server's MAP_DESCRIPTION_MAX. */
const DESCRIPTION_MAX = 2000;
import type { Nav } from "./nav";

/** The pad on the left; the tools in a column on the right. */
const PAD = { x: 40, y: 110, w: 1440, h: 900 };
const COL = { x: 1510, w: 380 };
/** ADVANCED (the same setting as the character pad's) adds the eyedropper and a color wheel. */
const TOOLS = (): { id: MapTool; text: string }[] => [
  { id: "pen", text: "PEN" }, { id: "eraser", text: "ERASER" }, { id: "fill", text: "FILL" }, { id: "text", text: "TEXT" }, { id: "hand", text: "MOVE" },
  ...(settings.advanced ? [{ id: "pick" as const, text: "PICK" }] : []),
];
/** The color wheel opens over the pad's bottom right corner. */
const WHEEL = { cx: PAD.x + PAD.w - 230, cy: PAD.y + PAD.h - 230, r: 170 };

/**
 * DRAW A MAP: the map pad with its two layers, DRAWING (the map itself) and NOTES (how it should work, in strokes and
 * words, for whoever builds it), the tools beside it, zoom by wheel, pinch or the buttons; DONE goes on to naming it
 * and sending it. BACK asks before throwing a drawing away.
 */
/** A map being made, as its draft keeps it. */
interface MapDraft { strokes: MapStrokes; name: string; description: string }

export class MapDrawScreen implements Screen {
  t = 0;
  private pad = new MapPad(PAD);
  private menu = new ButtonMenu();
  private step: "draw" | "name" | "leave" = "draw";
  private name: TextField | null = null;
  private description: TextField | null = null;
  private note: TextField | null = null;
  private problem = "";
  private sending = false;
  private next: Screen | null = null;
  private wheel = new ColorWheel(WHEEL.cx, WHEEL.cy, WHEEL.r);
  private draft = new Draft<MapDraft>("map");
  private wheelOpen = false;
  /** The last color picked on the wheel or with the eyedropper, kept for its swatch. */
  private custom: string | null = null;
  /** The tool the eyedropper hands back to once it has picked. */
  private beforePick: MapTool = "pen";
  private unsubscribe: (() => void) | null = null;
  private onKey = (e: KeyboardEvent): void => {
    if (this.step !== "draw" || this.note || !(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (k === "z" && !e.shiftKey) { e.preventDefault(); this.pad.undo(); }
    else if ((k === "z" && e.shiftKey) || k === "y") { e.preventDefault(); this.pad.redo(); }
  };

  /** `from`: a map to start from (COPY & EDIT): its drawing, notes, name and description. Sending makes a new map. */
  constructor(private nav: Nav, from?: MapSource) {
    if (from) {
      this.pad.load(from.strokes);
      this.kept = { name: from.name, description: from.description };
    } else {
      // what a closed tab (or a crash) left unsent
      const kept = this.draft.load();
      if (kept) {
        try {
          this.pad.load(kept.strokes);
          this.kept = { name: kept.name, description: kept.description };
        } catch (error) {
          console.error("the map draft couldn't be put back", error);
          this.problem = "couldn't bring back your last map";
          this.draft.clear();
          this.pad = new MapPad(PAD);
        }
      }
    }
    this.pad.onPick = (r, g, b) => {
      this.wheel.setRgb(r, g, b);
      this.choose(this.wheel.color);
      this.pad.tool = this.beforePick;
    };
  }

  enter(): void {
    this.pad.attach();
    window.addEventListener("keydown", this.onKey);
    this.unsubscribe = onPointer((e) => this.wheelPointer(e));
  }

  private wheelPointer(e: PointerStroke): void {
    if (this.wheelOpen && settings.advanced && this.wheel.pointer(e)) this.choose(this.wheel.color);
  }

  /** A color for whichever layer is being drawn on: the drawing's pen, or the notes' pen. */
  private choose(c: string): void {
    const p = this.pad;
    if (!COLORS.includes(c)) this.custom = c;
    if (p.layer === "markup") p.noteColor = c; else p.color = c;
    if (p.tool === "eraser" || p.tool === "hand" || p.tool === "pick") p.tool = "pen";
  }
  abandon(): void { this.close(); }

  private close(): void {
    this.pad.detach();
    claimWheelZoom(false);
    window.removeEventListener("keydown", this.onKey);
    this.unsubscribe?.(); this.unsubscribe = null;
    this.name?.remove(); this.name = null;
    this.description?.remove(); this.description = null;
    this.note?.remove(); this.note = null;
  }

  private buttons(): Button[] {
    const x = COL.x, w = COL.w, half = (w - 12) / 2, p = this.pad;
    if (this.step === "name") return [
      { id: "send", x: VIEW_W / 2 + 20, y: 850, w: 400, h: 110, text: this.sending ? "SENDING…" : "SEND IT", size: 44, disabled: this.sending },
      { id: "keep", x: VIEW_W / 2 - 420, y: 850, w: 400, h: 110, text: "KEEP DRAWING", size: 38 },
    ];
    if (this.step === "leave") return [
      { id: "keep", x: VIEW_W / 2 - 420, y: 640, w: 400, h: 120, text: "KEEP DRAWING", size: 38 },
      { id: "leave", x: VIEW_W / 2 + 20, y: 640, w: 400, h: 120, text: "THROW IT AWAY", size: 38 },
    ];
    const b: Button[] = [
      { id: "layer:drawing", x, y: 110, w: half, h: 70, text: "DRAWING", size: 28, checked: p.layer === "drawing" },
      { id: "layer:markup", x: x + half + 12, y: 110, w: half, h: 70, text: "NOTES", size: 28, checked: p.layer === "markup" },
    ];
    TOOLS().forEach((t, i) => b.push({ id: `tool:${t.id}`, x: x + (i % 3) * ((w - 16) / 3 + 8), y: 200 + Math.floor(i / 3) * 70, w: (w - 16) / 3, h: 60, text: t.text, size: 26, disabled: t.id === "text" && p.layer !== "markup" }));
    const cols = settings.advanced ? 5 : 4;
    COLORS.forEach((c, i) => b.push({ id: `color:${c}`, x: x + (i % cols) * (w / cols), y: 350 + Math.floor(i / cols) * 70, w: w / cols - 10, h: 60, text: "", custom: true }));
    if (settings.advanced) b.push({ id: "wheel", x: x + (COLORS.length % cols) * (w / cols), y: 350 + Math.floor(COLORS.length / cols) * 70, w: w / cols - 10, h: 60, text: "", custom: true });
    MAP_SIZES.forEach((_, i) => b.push({ id: `size:${i}`, x: x + (i % 5) * (w / 5), y: 500 + Math.floor(i / 5) * 70, w: w / 5 - 8, h: 60, text: "", custom: true }));
    b.push(
      { id: "undo", x, y: 650, w: half, h: 64, text: "UNDO", size: 28, disabled: !p.canUndo },
      { id: "redo", x: x + half + 12, y: 650, w: half, h: 64, text: "REDO", size: 28, disabled: !p.canRedo },
      { id: "zoomout", x, y: 730, w: (w - 16) / 3, h: 64, text: "−", size: 40 },
      { id: "fit", x: x + (w - 16) / 3 + 8, y: 730, w: (w - 16) / 3, h: 64, text: "FIT", size: 28 },
      { id: "zoomin", x: x + 2 * ((w - 16) / 3 + 8), y: 730, w: (w - 16) / 3, h: 64, text: "+", size: 40 },
      { id: "done", x, y: 830, w, h: 100, text: "DONE", size: 44, disabled: p.blank },
      { id: "back", x, y: 945, w: half, h: 70, text: "BACK", size: 32 },
      { id: "advanced", x: x + half + 12, y: 945, w: half, h: 70, text: "ADVANCED", size: 26, checked: settings.advanced },
    );
    return b;
  }

  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    if (this.next) { this.close(); return this.next; }
    const p = this.pad;
    const name = this.name?.value ?? this.kept.name, description = this.description?.value ?? this.kept.description;
    this.draft.keep(`${p.revision} ${JSON.stringify(p.texts)} ${name} ${description}`, () => (p.blank ? null : { strokes: p.finishedStrokes(), name, description }));
    if (!settings.advanced) this.wheelOpen = false;
    p.locked = this.step !== "draw" || !!this.note || this.wheelOpen;
    // a two-finger scroll or the wheel scrolls the pad (past an edge, the page grows); a pinch or ctrl+wheel zooms
    claimWheelZoom(this.step === "draw");
    const wheel = wheelScroll();
    if (this.step === "draw" && inside(pointer, PAD)) {
      if (wheel.zoom) p.zoomAt(Math.exp(-wheel.zoom / 200), pointer.x, pointer.y);
      if (wheel.dx || wheel.dy) p.scrollBy(wheel.dx, wheel.dy);
    }
    this.openNote();
    const taps = this.note ? [] : consumeTaps();
    // a tap away from the open wheel (and its swatch) closes it
    const wheelCard = { x: WHEEL.cx - WHEEL.r - 30, y: WHEEL.cy - WHEEL.r - 30, w: WHEEL.r * 2 + 60, h: WHEEL.r * 2 + 60 };
    if (this.wheelOpen && taps.some((t) => !inside(t, wheelCard) && !inside(t, this.buttons().find((b) => b.id === "wheel") ?? wheelCard))) this.wheelOpen = false;
    const pressed = this.note ? null : this.menu.update(this.buttons(), m, taps);
    if (this.step === "name") {
      if (pressed === "send") this.send();
      if (pressed === "keep" || m.back) this.backToDrawing();
      return null;
    }
    if (this.step === "leave") {
      if (pressed === "leave") { this.draft.clear(); this.close(); return this.nav.maps(); }
      if (pressed === "keep" || m.back) this.step = "draw";
      return null;
    }
    if (!pressed) {
      if (m.back && !this.note) { if (p.blank) { this.close(); return this.nav.maps(); } this.step = "leave"; }
      return null;
    }
    const [kind, value] = pressed.split(":");
    if (kind === "layer") { p.layer = value as Layer; if (p.layer === "drawing" && p.tool === "text") p.tool = "pen"; }
    else if (kind === "tool") { if (value === "pick" && p.tool !== "pick") this.beforePick = p.tool; p.tool = value as MapTool; }
    else if (kind === "color") { this.wheelOpen = false; this.choose(value); }
    else if (pressed === "wheel") { this.wheelOpen = !this.wheelOpen; this.choose(this.custom ?? this.wheel.color); }
    else if (pressed === "advanced") { settings.advanced = !settings.advanced; saveSettings(); if (!settings.advanced && p.tool === "pick") p.tool = this.beforePick; }
    else if (kind === "size") p.size = Number(value);
    else if (pressed === "undo") p.undo();
    else if (pressed === "redo") p.redo();
    else if (pressed === "zoomin") p.zoomAt(1.5);
    else if (pressed === "zoomout") p.zoomAt(1 / 1.5);
    else if (pressed === "fit") p.fit();
    else if (pressed === "done") {
      this.step = "name";
      this.name = new TextField({ maxLength: MAP_NAME_MAX, upper: true, value: this.kept.name, onSubmit: () => this.description?.el.focus(), onCancel: () => this.backToDrawing() });
      this.description = new TextField({ maxLength: DESCRIPTION_MAX, multiline: true, quiet: true, value: this.kept.description, onSubmit: () => this.send(), onCancel: () => this.backToDrawing() });
    }
    else if (pressed === "back") { if (p.blank) { this.close(); return this.nav.maps(); } this.step = "leave"; }
    sfx.menuMove();
    return null;
  }

  /** The text tool tapped the notes: a field over the spot, to write a new note or change one (empty removes it). */
  private openNote(): void {
    const e = this.pad.editing;
    if (!e || this.note) return;
    const old = e.index === null ? null : this.pad.texts[e.index];
    const finish = (value: string | null) => {
      if (value !== null) {
        const size = old?.size ?? TEXT_SIZES[this.pad.size];
        this.pad.setText(e.index, { x: e.x, y: e.y, text: value.trim(), size, color: old?.color ?? this.pad.noteColor });
      }
      this.note?.remove(); this.note = null; this.pad.editing = null;
    };
    this.note = new TextField({ maxLength: 200, value: old?.text ?? "", onSubmit: (v) => finish(v), onCancel: () => finish(null) });
  }

  /** What was typed, kept for when they come back from more drawing. */
  private kept = { name: "", description: "" };
  private backToDrawing(): void {
    this.kept = { name: this.name?.value ?? "", description: this.description?.value ?? "" };
    this.name?.remove(); this.name = null;
    this.description?.remove(); this.description = null;
    this.step = "draw";
  }

  private send(): void {
    const name = (this.name?.value ?? "").trim();
    if (!name || this.sending) { this.problem = name ? "" : "Give your map a name first."; return; }
    this.sending = true; this.problem = "";
    const p = this.pad;
    p.drawingPng().then((drawing) => mapJobsApi.submit({ name, description: (this.description?.value ?? "").trim(), drawing, markup: p.markupPng(), strokes: p.strokes() })).then(
      ({ id }) => { this.draft.clear(); sfx.menuConfirm(); void refreshMadeMaps(); void refreshBounties(); this.next = this.nav.mapMaking(id); },
      (error: unknown) => {
        this.sending = false;
        console.error("map submit failed", error);
        // spent elsewhere meanwhile (another tab)
        const none = error instanceof ApiError && error.status === 429;
        if (none) void refreshBounties();
        // a refusal written for the player (a name the filter caught, too long a description) says why
        const said = error instanceof ApiError && error.status < 500 && error.said ? `${error.said[0].toUpperCase()}${error.said.slice(1)}.` : null;
        this.problem = none ? "No map generations left: bounties earn them." : said ?? "That didn't send. Try again in a moment.";
      },
    );
  }

  draw(ctx: CanvasRenderingContext2D): void {
    bg(ctx, this.t);
    const p = this.pad, buttons = this.buttons();
    card(ctx, PAD.x - 6, PAD.y - 6, PAD.w + 12, PAD.h + 12, INK, false);
    p.draw(ctx);
    // a refused fill says so in the title's place, over the pad, big enough to read on a phone
    if (!drawFillLeak(ctx, p.leakedAt, PAD.x + PAD.w / 2, 70, 40)) label(ctx, p.layer === "drawing" ? "draw your map" : "write how it works", PAD.x + PAD.w / 2, 70, 40, INK, "center", 900);
    if (this.step === "draw") {
      this.menu.draw(ctx, buttons);
      for (const b of buttons) {
        if (b.id.startsWith("color:")) {
          const c = b.id.slice(6), on = (p.layer === "markup" ? p.noteColor : p.color) === c && p.tool !== "eraser" && p.tool !== "pick";
          ctx.fillStyle = c; ctx.fillRect(b.x + 6, b.y + 6, b.w - 12, b.h - 12);
          if (on) { ctx.strokeStyle = INK; ctx.lineWidth = 5; ctx.strokeRect(b.x + 1, b.y + 1, b.w - 2, b.h - 2); }
        } else if (b.id === "wheel") {
          // the last custom color, under a rainbow edge so it reads as "any color"
          const g = ctx.createConicGradient(0, b.x + b.w / 2, b.y + b.h / 2);
          ["#f00", "#ff0", "#0f0", "#0ff", "#00f", "#f0f", "#f00"].forEach((c, i) => g.addColorStop(i / 6, c));
          ctx.fillStyle = g; ctx.fillRect(b.x + 2, b.y + 2, b.w - 4, b.h - 4);
          ctx.fillStyle = this.custom ?? this.wheel.color; ctx.fillRect(b.x + 12, b.y + 12, b.w - 24, b.h - 24);
          const cur = p.layer === "markup" ? p.noteColor : p.color;
          if (this.wheelOpen || (this.custom === cur && !COLORS.includes(cur))) { ctx.strokeStyle = INK; ctx.lineWidth = 5; ctx.strokeRect(b.x + 1, b.y + 1, b.w - 2, b.h - 2); }
        } else if (b.id === `tool:${p.tool}`) {
          ctx.strokeStyle = INK; ctx.lineWidth = 5; ctx.strokeRect(b.x - 3, b.y - 3, b.w + 6, b.h + 6);
        } else if (b.id.startsWith("size:")) {
          const i = Number(b.id.slice(5)), r = Math.max(1.5, Math.min(b.h / 2 - 6, MAP_SIZES[i] / 2.6));
          ctx.fillStyle = INK; ctx.beginPath(); ctx.arc(b.x + b.w / 2, b.y + b.h / 2, r, 0, Math.PI * 2); ctx.fill();
          if (p.size === i) { ctx.strokeStyle = INK; ctx.lineWidth = 4; ctx.strokeRect(b.x + 1, b.y + 1, b.w - 2, b.h - 2); }
        }
      }
      label(ctx, `${Math.round(p.zoom * 100)}% · page ${p.page.w} × ${p.page.h}`, COL.x + COL.w / 2, 815, 22, PENCIL);
    }
    if (this.wheelOpen && this.step === "draw") {
      card(ctx, WHEEL.cx - WHEEL.r - 30, WHEEL.cy - WHEEL.r - 30, WHEEL.r * 2 + 60, WHEEL.r * 2 + 60, INK, true);
      this.wheel.draw(ctx);
    }
    if (this.note && p.editing) {
      const at = p.toView(p.editing.x, p.editing.y), w = 620, h = 70;
      const x = Math.min(PAD.x + PAD.w - w, Math.max(PAD.x, at.x - 20)), y = Math.min(PAD.y + PAD.h - h, Math.max(PAD.y, at.y - h));
      card(ctx, x, y, w, h, RED, true);
      this.note.place(x + 16, y + 10, w - 32, h - 20, 34);
    }
    if (this.step !== "draw") {
      ctx.save(); ctx.fillStyle = "rgba(244,239,228,0.82)"; ctx.fillRect(0, 0, VIEW_W, VIEW_H); ctx.restore();
      if (this.step === "name") {
        card(ctx, VIEW_W / 2 - 560, 130, 1120, 880, INK, false);
        title(ctx, "NAME AND DESCRIBE IT", VIEW_W / 2, 220, 60);
        drawMapBalance(ctx, VIEW_W / 2 + 400, 200, 40);
        label(ctx, "NAME", VIEW_W / 2 - 480, 285, 26, PENCIL, "left", 800);
        card(ctx, VIEW_W / 2 - 480, 300, 960, 100, INK, document.activeElement === this.name?.el);
        this.name?.place(VIEW_W / 2 - 460, 312, 920, 76, 48);
        label(ctx, "WHAT IS IT? WHAT HAPPENS ON IT? (optional)", VIEW_W / 2 - 480, 455, 26, PENCIL, "left", 800);
        card(ctx, VIEW_W / 2 - 480, 470, 960, 340, INK, document.activeElement === this.description?.el);
        this.description?.place(VIEW_W / 2 - 460, 486, 920, 308, 34);
      } else {
        card(ctx, VIEW_W / 2 - 520, 300, 1040, 560, INK, false);
        title(ctx, "THROW IT AWAY?", VIEW_W / 2, 420, 64);
        label(ctx, "Going back now loses this map.", VIEW_W / 2, 520, 34, INK);
      }
      this.menu.draw(ctx, buttons);
    }
    if (this.problem) label(ctx, this.problem, VIEW_W / 2, VIEW_H - 30, 30, RED);
  }
}

import { VIEW_H, VIEW_W } from "../render/camera";
import { hatch, ICE, inkLine, inkRect, PAD, PAPER, PENCIL } from "../render/paper";
import { platformMotion } from "../../../shared/physics";
import type { MenuInput } from "../input/devices";
import { sfx } from "../audio/audio";
import { bg, card, grow, keyHint, label, small, title, hover, clicked, arrows, button, backButton, goTo, type Screen, INK, settings, saveSettings } from "./ui";
import { ART_THEMES, drawStageArtThumb, stageArt, stageArtThumb } from "../render/stageart";
import { ScrollView } from "./scroll";
import { mapLoad, PICKABLE_MAPS, pickable, SHIPPED_AS, shippedThumb } from "../mapgen/load";
import { roomThumb } from "../mapgen/api";
import { rollStage, type RoomMap } from "../../../shared/lobby";
import { drawStageDecor } from "../render/stagedecor";
import { stageList, stages } from "../../../shared/stages/index";
import type { Stage } from "../../../shared/types";

/** `time` is in frames; 0 is no limit. `mapBundle`: the made map's bundle, if `stage` is one of those. */
export interface MatchSetup { stage: string; stocks: number; time: number; mapBundle?: string }

export type PickerAction = "fight" | "back" | null;

/** The last card: a shipped stage rolled when the match starts (`StagePicker.rolled`). */
export const RANDOM = "random";

const COLS = 4, GAP = 30, TOP = 150;
const PICKED = "#c8402c";
const CARD_W = (VIEW_W - 2 * 160 - (COLS - 1) * GAP) / COLS;

/** A stage someone can pick: a built-in or shipped one, or one of the room's members' maps (`map`), loaded when picked. */
interface StageChoice { id: string; name: string; stage?: Stage; map?: RoomMap }

/**
 * The generated maps (the shipped ones, then the room's members'), and with `legacy` the built-in stages after them;
 * `art`: those drawn from art too (the EXTRA STAGES setting, or someone else's pick being shown).
 */
function stageChoices(legacy: boolean, art: boolean, maps: readonly RoomMap[]): StageChoice[] {
  const out: StageChoice[] = [];
  for (const id of PICKABLE_MAPS) if (pickable(id)) out.push({ id, name: stages[id].name, stage: stages[id] });
  const shipped = new Set(Object.values(SHIPPED_AS));
  for (const map of maps) if (!shipped.has(map.id)) out.push({ id: map.id, name: map.name, map });
  if (legacy) for (const stage of stageList) if (art || !ART_THEMES.has(stage.theme)) out.push({ id: stage.id, name: stage.name, stage });
  return out;
}

/**
 * A stage drawn small inside a card. An art stage is its art framed by its camera box; a pencil stage
 * is a diagram of its platforms framed by the platforms themselves, with each moving platform's path dashed.
 */
export function drawStageThumb(ctx: CanvasRenderingContext2D, stage: Stage, x: number, y: number, w: number, h: number): void {
  ctx.save();
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 10); ctx.clip();
  const drawn = shippedThumb(stage.id);
  const art = stageArtThumb(stage);
  if (drawn) {
    // the maker's drawing, filling the card
    const sc = Math.max(w / drawn.width, h / drawn.height);
    ctx.drawImage(drawn, x + (w - drawn.width * sc) / 2, y + (h - drawn.height * sc) / 2, drawn.width * sc, drawn.height * sc);
  } else if (art) {
    const sc = Math.min((w - 40) / (stage.camera.right - stage.camera.left), (h - 24) / (stage.camera.bottom - stage.camera.top));
    const cx = (stage.camera.left + stage.camera.right) / 2, cy = (stage.camera.top + stage.camera.bottom) / 2;
    ctx.translate(x + w / 2, y + h / 2);
    ctx.scale(sc, sc);
    ctx.translate(-cx, -cy);
    drawStageArtThumb(ctx, art, stage, [cx - w / sc / 2, cy - h / sc / 2, cx + w / sc / 2, cy + h / sc / 2]);
  } else drawPlatformDiagram(ctx, stage, x, y, w, h);
  ctx.restore();
}

function drawPlatformDiagram(ctx: CanvasRenderingContext2D, stage: Stage, x: number, y: number, w: number, h: number): void {
  const shown = stage.platforms.filter((p) => !p.hidden);
  const paths = shown.map((p) => Array.from({ length: p.motion ? 25 : 1 }, (_, i) => platformMotion(p, p.motion ? (i * p.motion.period) / 24 : 0)));
  let x1 = Infinity, x2 = -Infinity, top = Infinity;
  shown.forEach((p, i) => {
    for (const o of paths[i]) { x1 = Math.min(x1, p.x1 + o.dx); x2 = Math.max(x2, p.x2 + o.dx); top = Math.min(top, p.y + o.dy); }
  });
  // headroom over the highest platform; the solid bodies run off the card's bottom edge
  top -= 120;
  const sc = Math.min((w - 36) / (x2 - x1), (h - 30) / (Math.max(0, ...shown.map((p) => p.y)) - top + 60));
  const sx = (wx: number) => x + w / 2 + (wx - (x1 + x2) / 2) * sc;
  const sy = (wy: number) => y + 15 + (wy - top) * sc;
  // the scenery under it (the lander, the ship's mast, the trampoline), as at the start of a match
  ctx.save();
  ctx.translate(sx(0), sy(0));
  ctx.scale(sc, sc);
  drawStageDecor(ctx, { frame: 0, platOffsets: stage.platforms.map((p) => platformMotion(p, 0)) }, stage);
  ctx.restore();
  shown.forEach((p, i) => {
    const o = paths[i][0], px = sx(p.x1 + o.dx), py = sy(p.y + o.dy), pw = (p.x2 - p.x1) * sc;
    const ph = p.solid ? y + h - py + 10 : 7;
    if (paths[i].length > 1) {
      ctx.save();
      ctx.strokeStyle = PENCIL; ctx.lineWidth = 2; ctx.setLineDash([5, 6]);
      ctx.beginPath();
      paths[i].forEach((q, k) => ctx[k ? "lineTo" : "moveTo"](sx((p.x1 + p.x2) / 2 + q.dx), sy(p.y + q.dy) + 3));
      ctx.stroke();
      ctx.restore();
    }
    ctx.fillStyle = PAPER; ctx.fillRect(px, py, pw, ph);
    hatch(ctx, px, py, pw, ph, PENCIL, 0.36);
    if (p.grip) { ctx.fillStyle = ICE; ctx.fillRect(px, py, pw, 7); }
    if (p.bounce) {
      ctx.fillStyle = PAD; ctx.fillRect(px, py, pw, Math.min(ph, 7));
      ctx.save();
      ctx.strokeStyle = PENCIL; ctx.lineWidth = 1.2;
      ctx.beginPath();
      const top = p.solid ? py + 2 : py + ph;
      for (let zx = px + 4; zx <= px + pw - 4; zx += 7) { ctx.moveTo(zx, top); ctx.lineTo(zx + 2, top + 2); ctx.lineTo(zx - 2, top + 4); ctx.lineTo(zx, top + 6); }
      ctx.stroke();
      ctx.restore();
    }
    inkRect(ctx, px, py, pw, ph, PENCIL, 1.5);
    inkLine(ctx, px, py, px + pw, py, INK, 3, i);
  });
}

/**
 * Stage, stocks and time before a match. Whoever owns it edits it (and it remembers their last
 * picks); a read-only picker shows someone else's choice as it changes, like an online guest's.
 * The stages on offer are the game's and the room's members' maps (`maps`), each with its maker's name.
 */
export class StagePicker {
  /** The picked stage's id, or RANDOM: the room's maps can come and go under it. */
  private picked = "";
  private stocks = settings.stocks;
  private minutes = settings.time;
  private row = 0; // 0 stage, 1 stocks, 2 time, 3 the LEGACY MAPS toggle (above the stages)
  private scroll = new ScrollView({ x: 0, y: TOP, w: 0, h: 0 });
  /** The selection the scroll last followed: scrolling can take it out of view until it moves again. */
  private scrolledTo = -1;
  private drawnAt = -1;
  private artSel = "";
  private artSince = 0;

  constructor(private readOnly: boolean, private onChange: (setup: MatchSetup) => void = () => {}, private maps: () => readonly RoomMap[] = () => []) {}

  private get choices(): StageChoice[] {
    // someone else's pick can be any of them
    return stageChoices(this.readOnly || settings.legacyMaps, this.readOnly || settings.extraStages, this.maps());
  }

  /** Where the pick is among `choices` (their length is RANDOM); one that's gone moves the owner's pick to the first. */
  private index(choices: StageChoice[]): number {
    if (this.picked === RANDOM) return choices.length;
    const i = choices.findIndex((c) => c.id === this.picked);
    if (i >= 0 || this.readOnly) return i;
    const was = this.picked;
    this.picked = choices[0]?.id ?? RANDOM;
    if (was) this.onChange(this.setup);
    return 0;
  }

  /** What's picked so far, RANDOM included; mirrored to anyone watching. */
  get setup(): MatchSetup {
    const choices = this.choices;
    const c = choices[this.index(choices)];
    return { stage: c ? c.id : RANDOM, stocks: this.stocks, time: this.minutes * 60 * 60, ...(c?.map ? { mapBundle: c.map.bundleUrl } : {}) };
  }

  /** Whether there's a stage to fight on: the shipped maps load in the background. */
  private get ready(): boolean { return this.choices.length > 0; }

  /** The setup to start a match with: RANDOM becomes one of the stages on offer. */
  rolled(): MatchSetup {
    const setup = this.setup;
    if (setup.stage !== RANDOM) return setup;
    const choices = this.choices;
    if (!choices.length) throw new Error("no stage to roll: FIGHT waits for one");
    const c = rollStage(choices, Math.random);
    return { ...setup, stage: c.id, ...(c.map ? { mapBundle: c.map.bundleUrl } : {}) };
  }

  /** Mirror a pick made elsewhere; a room's map not here yet shows once the room's next word lists it. */
  show(setup: MatchSetup): void {
    if (setup.stage !== RANDOM && !setup.mapBundle && !this.choices.some((c) => c.id === setup.stage)) throw new Error(`unknown stage ${setup.stage}`);
    this.picked = setup.stage;
    this.stocks = setup.stocks;
    this.minutes = Math.round(setup.time / 3600);
  }

  private changed(): void {
    settings.stocks = this.stocks;
    settings.time = this.minutes;
    saveSettings();
    sfx.menuMove();
    this.onChange(this.setup);
  }

  private toggleLegacy(): void {
    settings.legacyMaps = !settings.legacyMaps;
    saveSettings();
    sfx.menuMove();
    this.scrolledTo = -1;
    // their pick can go with the stages it hid: index() moves it to the first
    this.onChange(this.setup);
  }

  private step(row: number, d: number): void {
    if (row === 3) { this.toggleLegacy(); return; }
    const choices = this.choices, n = choices.length + 1;
    if (row === 0) { const i = (Math.max(0, this.index(choices)) + d + n) % n; this.picked = choices[i]?.id ?? RANDOM; }
    if (row === 1) this.stocks = Math.max(1, Math.min(10, this.stocks + d));
    if (row === 2) this.minutes = Math.max(0, Math.min(10, this.minutes + d));
    this.changed();
  }

  update(m: MenuInput): PickerAction {
    if (m.back) { sfx.menuBack(); return "back"; }
    if (this.readOnly) return null;
    const order = [3, 0, 1, 2], at = order.indexOf(this.row);
    if (m.up) { this.row = order[(at + 3) % 4]; sfx.menuMove(); }
    if (m.down) { this.row = order[(at + 1) % 4]; sfx.menuMove(); }
    if (m.left || m.right) this.step(this.row, m.right ? 1 : -1);
    if (m.confirm && this.row === 3) { this.toggleLegacy(); return null; }
    if ((m.confirm || m.start) && this.ready) { sfx.go(); return "fight"; }
    return null;
  }

  /** `note` replaces the FIGHT button on a read-only picker (who's choosing). */
  draw(ctx: CanvasRenderingContext2D, t: number, note = ""): PickerAction {
    bg(ctx, t);
    title(ctx, "STAGE", VIEW_W / 2, 90, 64);
    const edit = !this.readOnly;
    if (edit) {
      const w = small() ? 400 : 300, h = small() ? 100 : 70, x = VIEW_W - 160 - w, y = small() ? 20 : 40;
      const over = hover(x, y, w, h), size = grow(28, 13), box = size * 0.9, bx = x + 24, by = y + (h - box) / 2;
      if (over) { this.row = 3; document.body.style.cursor = "pointer"; }
      card(ctx, x, y, w, h, INK, this.row === 3);
      inkRect(ctx, bx, by, box, box, INK, 2.5);
      if (settings.legacyMaps) { inkLine(ctx, bx + box * 0.2, by + box * 0.5, bx + box * 0.45, by + box * 0.78, PICKED, 4, 1); inkLine(ctx, bx + box * 0.45, by + box * 0.78, bx + box * 0.85, by + box * 0.15, PICKED, 4, 2); }
      label(ctx, "LEGACY MAPS", bx + box + 18, y + h / 2 + size * 0.36, size, INK, "left", 900);
      if (clicked(x, y, w, h)) this.toggleLegacy();
    }
    const choices = this.choices;
    const cards = choices.length + 1;
    const sel = this.index(choices);
    // the chosen stage's full art (or a room's map) loads while they decide, so the match opens on it; not while they scroll past
    if (this.picked !== this.artSel) { this.artSel = this.picked; this.artSince = t; }
    const chosen = choices[sel];
    if (t - this.artSince > 0.4 && chosen) {
      if (chosen.map) mapLoad(chosen.id, chosen.map.bundleUrl);
      else if (chosen.stage) stageArt(chosen.stage);
    }
    const rowsShown = cards > COLS ? 2 : 1;
    const h = rowsShown === 1 ? 300 : 230;
    const rows = Math.ceil(cards / COLS);
    const shown = Math.min(cards, COLS);
    const x0 = (VIEW_W - (shown * CARD_W + (shown - 1) * GAP)) / 2;
    const scroll = this.scroll, rowTop = (i: number) => GAP / 2 + Math.floor(i / COLS) * (h + GAP);
    scroll.view = { x: x0, y: TOP - GAP / 2, w: shown * CARD_W + (shown - 1) * GAP, h: rowsShown * (h + GAP) };
    scroll.tick(this.drawnAt < 0 ? 0 : Math.min(0.1, t - this.drawnAt), rows * (h + GAP));
    this.drawnAt = t;
    if (sel >= 0 && sel !== this.scrolledTo) {
      this.scrolledTo = sel;
      scroll.reveal(rowTop(sel), rowTop(sel) + h, GAP / 2);
    }
    scroll.draw(ctx, () => [...choices, null].forEach((c, i) => {
      if (!scroll.shows(rowTop(i), h)) return;
      const x = x0 + (i % COLS) * (CARD_W + GAP), y = scroll.at(rowTop(i));
      const hit = scroll.button("", { x, y: rowTop(i), w: CARD_W, h });
      if (edit && hover(hit.x, hit.y, hit.w, hit.h)) { this.row = 0; document.body.style.cursor = "pointer"; }
      if (edit && clicked(hit.x, hit.y, hit.w, hit.h) && i !== sel) { this.picked = c ? c.id : RANDOM; this.scrolledTo = i; this.artSel = this.picked; this.artSince = -Infinity; this.changed(); }
      const picked = i === sel;
      card(ctx, x, y, CARD_W, h, INK, picked && (this.row === 0 || !edit), picked ? 1 : edit && this.row === 0 ? 0.75 : 0.5);
      const nameInk = picked ? PICKED : INK;
      if (!c) {
        title(ctx, "?", x + CARD_W / 2, y + (h - 70) / 2 + 48, Math.min(150, h - 90), INK);
        title(ctx, "RANDOM", x + CARD_W / 2, y + h - 18, grow(30, 12), nameInk, "center", CARD_W - 30);
        return;
      }
      if (c.map) drawMapThumb(ctx, c.map, x + 12, y + 12, CARD_W - 24, h - 70);
      else if (c.stage) drawStageThumb(ctx, c.stage, x + 12, y + 12, CARD_W - 24, h - 70);
      title(ctx, c.name, x + CARD_W / 2, y + h - 18, grow(30, 12), nameInk, "center", CARD_W - 30);
      if (c.map) makerTag(ctx, c.map.maker, x + CARD_W - 18, y + 22, CARD_W - 60);
    }));
    const rowY = TOP + rowsShown * (h + GAP) + 20;
    // a small screen sets the two side by side, taller, each arrow's target its half of the value
    const big = small();
    const rowCard = (r: number, x: number, y: number, w: number, rh: number, text: string, value: string) => {
      const sel = edit && this.row === r, size = grow(30, 13), vx = x + w - (big ? 170 : 110), base = y + rh / 2 + 12 + (size - 30) * 0.36;
      if (edit && hover(x, y, w, rh)) this.row = r;
      card(ctx, x, y, w, rh, INK, sel);
      if (edit) { const d = big ? arrows(ctx, vx, base, 90, 40, { w: 170, h: rh }) : arrows(ctx, vx, base, 70, 26); if (d) this.step(r, d); }
      label(ctx, text, x + 30, base, size, INK, "left", 900);
      label(ctx, value, vx, base, size, INK, "center", 900);
    };
    const stocks = `${this.stocks}`, time = this.minutes ? `${this.minutes}:00` : "none";
    if (big) {
      rowCard(1, VIEW_W / 2 - 660, rowY, 640, 120, "STOCKS", stocks);
      rowCard(2, VIEW_W / 2 + 20, rowY, 640, 120, "TIME", time);
    } else {
      rowCard(1, VIEW_W / 2 - 300, rowY, 600, 80, "STOCKS", stocks);
      rowCard(2, VIEW_W / 2 - 300, rowY + 100, 600, 80, "TIME", time);
    }
    let out: PickerAction = null;
    const fight = big ? { y: rowY + 140, h: 120, size: 48 } : { y: VIEW_H - 180, h: 84, size: 36 };
    if (edit) { if (button(ctx, VIEW_W / 2 - 160, fight.y, 320, fight.h, "FIGHT", { key: "Enter", size: fight.size, disabled: !this.ready })) { sfx.go(); out = "fight"; } }
    else label(ctx, note, VIEW_W / 2, fight.y + 50, grow(32, 13), PENCIL);
    if (backButton(ctx, edit ? "BACK" : "LEAVE")) { sfx.menuBack(); out = "back"; }
    keyHint(ctx, edit ? "click a stage, then FIGHT · keyboard: up/down, left/right, Enter · Esc: back" : "");
    return out;
  }
}

/** A room's map on its card: the maker's drawing, filling it, once it has loaded. */
function drawMapThumb(ctx: CanvasRenderingContext2D, map: RoomMap, x: number, y: number, w: number, h: number): void {
  const img = roomThumb(map);
  if (!img) return;
  ctx.save();
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 10); ctx.clip();
  const sc = Math.max(w / img.width, h / img.height);
  ctx.drawImage(img, x + (w - img.width * sc) / 2, y + (h - img.height * sc) / 2, img.width * sc, img.height * sc);
  ctx.restore();
}

/** Whose map it is, over the drawing's top right corner on a scrap of paper so it reads on any drawing. */
function makerTag(ctx: CanvasRenderingContext2D, maker: string, right: number, top: number, maxW: number): void {
  const size = grow(20, 10);
  ctx.save();
  ctx.font = `${size}px "Patrick Hand", sans-serif`;
  const w = Math.min(maxW, ctx.measureText(maker).width + 20), h = size + 10;
  ctx.fillStyle = PAPER;
  ctx.globalAlpha = 0.9;
  ctx.beginPath(); ctx.roundRect(right - w, top, w, h, 6); ctx.fill();
  ctx.restore();
  label(ctx, maker, right - 10, top + h - 8, size, PENCIL, "right", 500, maxW - 20);
}

/** The stage pick as its own screen, for matches on this device. */
export class StageScreen implements Screen {
  t = 0;
  private picker = new StagePicker(false);

  constructor(private onStart: (setup: MatchSetup) => Screen, private onBack: () => Screen) {}

  private act(action: PickerAction): Screen | null {
    if (action === "fight") return this.onStart(this.picker.rolled());
    if (action === "back") return this.onBack();
    return null;
  }

  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    return this.act(this.picker.update(m));
  }

  draw(ctx: CanvasRenderingContext2D): void {
    const next = this.act(this.picker.draw(ctx, this.t));
    if (next) goTo(next);
  }
}

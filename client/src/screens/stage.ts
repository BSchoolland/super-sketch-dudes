import { VIEW_H, VIEW_W } from "../render/camera";
import { hatch, ICE, inkLine, inkRect, PAD, PAPER, PENCIL } from "../render/paper";
import { platformMotion } from "../../../shared/physics";
import type { MenuInput } from "../input/devices";
import { sfx } from "../audio/audio";
import { account } from "../account";
import { bg, card, grow, keyHint, label, small, title, hover, clicked, arrows, button, backButton, goTo, type Screen, INK, settings, saveSettings } from "./ui";
import { ART_THEMES, drawStageArtThumb, stageArt, stageArtThumb } from "../render/stageart";
import { ScrollView } from "./scroll";
import { madeMapReady, PICKABLE_MAPS, pickable, shippedThumb } from "../mapforge/load";
import { madeThumb, myForgedMaps, refreshForgedMaps } from "../mapforge/api";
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

/**
 * A stage someone can pick. `bundle`: a made map's bundle (the maker's favorite or the host's pick), which every
 * client in the match loads.
 */
interface StageChoice { stage: Stage; bundle?: string }

/**
 * `art`: the stages drawn from art too (the EXTRA STAGES setting, or someone else's pick being shown). `made`: a made
 * map a host picked, which this player may not have.
 */
function stageChoices(art: boolean, made: { stage: string; bundle: string } | null): StageChoice[] {
  const out: StageChoice[] = stageList.filter((stage) => art || !ART_THEMES.has(stage.theme)).map((stage) => ({ stage }));
  for (const id of PICKABLE_MAPS) if (pickable(id)) out.push({ stage: stages[id] });
  // the maker's favorites, once loaded
  for (const m of myForgedMaps.maps ?? []) {
    if (m.favorite && m.bundleUrl && madeMapReady(m.id, m.bundleUrl)) out.push({ stage: stages[m.id], bundle: m.bundleUrl });
  }
  if (made && !out.some((c) => c.stage.id === made.stage) && madeMapReady(made.stage, made.bundle)) out.push({ stage: stages[made.stage], bundle: made.bundle });
  return out;
}

/**
 * A stage drawn small inside a card. An art stage is its art framed by its camera box; a pencil stage
 * is a diagram of its platforms framed by the platforms themselves, with each moving platform's path dashed.
 */
export function drawStageThumb(ctx: CanvasRenderingContext2D, stage: Stage, x: number, y: number, w: number, h: number): void {
  ctx.save();
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 10); ctx.clip();
  const drawn = shippedThumb(stage.id) ?? madeThumb(stage.id);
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
 * The stages on offer are the shipped ones and the player's favorite maps; a guest also sees the
 * map the host is showing them.
 */
export class StagePicker {
  private sel = 0;
  private stocks = settings.stocks;
  private minutes = settings.time;
  private row = 0; // 0 stage, 1 stocks, 2 time
  private scroll = new ScrollView({ x: 0, y: TOP, w: 0, h: 0 });
  /** The selection the scroll last followed: scrolling can take it out of view until it moves again. */
  private scrolledTo = -1;
  private drawnAt = -1;
  private artSel = -1;
  private artSince = 0;
  /** A made map a host picked, and the pick waiting for it to load. */
  private made: { stage: string; bundle: string } | null = null;
  private pending: MatchSetup | null = null;

  constructor(private readOnly: boolean, private onChange: (setup: MatchSetup) => void = () => {}) {
    // a maker's favorites come from their maps
    if (account.player && myForgedMaps.maps === null) void refreshForgedMaps();
  }

  private get choices(): StageChoice[] {
    return stageChoices(this.readOnly || settings.extraStages, this.made);
  }

  /** What's picked so far, RANDOM included; mirrored to anyone watching. */
  get setup(): MatchSetup {
    const choices = this.choices;
    const c = choices[this.sel];
    return { stage: c ? c.stage.id : RANDOM, stocks: this.stocks, time: this.minutes * 60 * 60, ...(c?.bundle ? { mapBundle: c.bundle } : {}) };
  }

  /** The setup to start a match with: RANDOM becomes one of the stages on offer. */
  rolled(): MatchSetup {
    const setup = this.setup;
    if (setup.stage !== RANDOM) return setup;
    const choices = this.choices;
    const c = choices[Math.floor(Math.random() * choices.length)];
    return { ...setup, stage: c.stage.id, ...(c.bundle ? { mapBundle: c.bundle } : {}) };
  }

  /** Mirror a pick made elsewhere. */
  show(setup: MatchSetup): void {
    if (setup.mapBundle) this.made = { stage: setup.stage, bundle: setup.mapBundle };
    const i = setup.stage === RANDOM ? this.choices.length : this.choices.findIndex((c) => c.stage.id === setup.stage);
    this.pending = null;
    // a made map still loading here: shown once it has
    if (i < 0 && setup.mapBundle) this.pending = setup;
    else if (i < 0) throw new Error(`unknown stage ${setup.stage}`);
    else this.sel = i;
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

  private step(row: number, d: number): void {
    const n = this.choices.length + 1;
    if (row === 0) this.sel = (this.sel + d + n) % n;
    if (row === 1) this.stocks = Math.max(1, Math.min(10, this.stocks + d));
    if (row === 2) this.minutes = Math.max(0, Math.min(10, this.minutes + d));
    this.changed();
  }

  update(m: MenuInput): PickerAction {
    if (m.back) { sfx.menuBack(); return "back"; }
    if (this.readOnly) return null;
    if (m.up) { this.row = (this.row + 2) % 3; sfx.menuMove(); }
    if (m.down) { this.row = (this.row + 1) % 3; sfx.menuMove(); }
    if (m.left || m.right) this.step(this.row, m.right ? 1 : -1);
    if (m.confirm || m.start) { sfx.go(); return "fight"; }
    return null;
  }

  /** `note` replaces the FIGHT button on a read-only picker (who's choosing). */
  draw(ctx: CanvasRenderingContext2D, t: number, note = ""): PickerAction {
    bg(ctx, t);
    title(ctx, "STAGE", VIEW_W / 2, 90, 64);
    const edit = !this.readOnly;
    if (this.pending) this.show(this.pending);
    const choices = this.choices;
    const cards = choices.length + 1;
    if (this.sel >= cards) this.sel = 0;
    // the chosen stage's full art loads while they decide, so the match opens on it; not while they scroll past
    if (this.sel !== this.artSel) { this.artSel = this.sel; this.artSince = t; }
    if (t - this.artSince > 0.4 && choices[this.sel]) stageArt(choices[this.sel].stage);
    const rowsShown = cards > COLS ? 2 : 1;
    const h = rowsShown === 1 ? 300 : 230;
    const rows = Math.ceil(cards / COLS);
    const shown = Math.min(cards, COLS);
    const x0 = (VIEW_W - (shown * CARD_W + (shown - 1) * GAP)) / 2;
    const scroll = this.scroll, rowTop = (i: number) => GAP / 2 + Math.floor(i / COLS) * (h + GAP);
    scroll.view = { x: x0, y: TOP - GAP / 2, w: shown * CARD_W + (shown - 1) * GAP, h: rowsShown * (h + GAP) };
    scroll.tick(this.drawnAt < 0 ? 0 : Math.min(0.1, t - this.drawnAt), rows * (h + GAP));
    this.drawnAt = t;
    if (this.sel !== this.scrolledTo) {
      this.scrolledTo = this.sel;
      scroll.reveal(rowTop(this.sel), rowTop(this.sel) + h, GAP / 2);
    }
    scroll.draw(ctx, () => [...choices, null].forEach((c, i) => {
      if (!scroll.shows(rowTop(i), h)) return;
      const x = x0 + (i % COLS) * (CARD_W + GAP), y = scroll.at(rowTop(i));
      const hit = scroll.button("", { x, y: rowTop(i), w: CARD_W, h });
      if (edit && hover(hit.x, hit.y, hit.w, hit.h)) { this.row = 0; document.body.style.cursor = "pointer"; }
      if (edit && clicked(hit.x, hit.y, hit.w, hit.h) && i !== this.sel) { this.sel = this.scrolledTo = i; this.artSel = i; this.artSince = -Infinity; this.changed(); }
      const picked = i === this.sel;
      card(ctx, x, y, CARD_W, h, INK, picked && (this.row === 0 || !edit), picked ? 1 : edit && this.row === 0 ? 0.75 : 0.5);
      const nameInk = picked ? PICKED : INK;
      if (!c) {
        title(ctx, "?", x + CARD_W / 2, y + (h - 70) / 2 + 48, Math.min(150, h - 90), INK);
        title(ctx, "RANDOM", x + CARD_W / 2, y + h - 18, grow(30, 12), nameInk, "center", CARD_W - 30);
        return;
      }
      drawStageThumb(ctx, c.stage, x + 12, y + 12, CARD_W - 24, h - 70);
      title(ctx, c.stage.name, x + CARD_W / 2, y + h - 18, grow(30, 12), nameInk, "center", CARD_W - 30);
      if (c.bundle) label(ctx, myForgedMaps.maps?.some((m) => m.id === c.stage.id) ? "your map" : "host's map", x + CARD_W - 14, y + 30, grow(18, 10), PENCIL, "right");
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
    if (edit) { if (button(ctx, VIEW_W / 2 - 160, fight.y, 320, fight.h, "FIGHT", { key: "Enter", size: fight.size })) { sfx.go(); out = "fight"; } }
    else label(ctx, note, VIEW_W / 2, fight.y + 50, grow(32, 13), PENCIL);
    if (backButton(ctx, edit ? "BACK" : "LEAVE")) { sfx.menuBack(); out = "back"; }
    keyHint(ctx, edit ? "click a stage, then FIGHT · keyboard: up/down, left/right, Enter · Esc: back" : "");
    return out;
  }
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

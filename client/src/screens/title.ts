import { FONT, PAPER, PENCIL, inkLine, inkPath } from "../render/paper";
import { VIEW_H, VIEW_W } from "../render/camera";
import type { MenuInput } from "../input/devices";
import { sfx } from "../audio/audio";
import { account, isNew, playingAsGuest, seeNews, unseenReleases } from "../account";
import { site } from "../base";
import { activity } from "../activity";
import { crazyGames } from "../crazygames";
import { myLibrary, refreshLibrary } from "../fighters";
import { standingWords } from "./character";
import { myBounties, refreshBounties, seeMapNudge } from "../bounties";
import { drawLevelBadge, drawStatus, drawXpRing } from "./status";
import { myMadeMaps, refreshMadeMaps } from "../mapgen/api";
import { bg, card, grow, keyHint, keysInHand, label, small, title, hover, clicked, goTo, type Screen, INK } from "./ui";
import { pointer } from "../input/pointer";
import { drawAvatar } from "./images";
import { MenuBrawl } from "./brawl";
import { drawBetaSticker, drawNewSticker } from "./sticker";
import { UpdateCard } from "./updatecard";
import { leaving } from "../telemetry/events";
import { FeedbackResponseCard } from "./feedbackcard";
import { MapNudgeCard } from "./mapnudge";
import { unseenResponses } from "../feedback";
import { unseenNotes } from "../notes";
import { NoteCard } from "./notecard";
import { MENU_CARD } from "../../../shared/stages/menu";
import { HOME_COPY } from "../../../server/home-copy";
import { aboutOpen, hasAbout, openAbout } from "../about";

const MENU_Y = MENU_CARD.y0;
/** The bottom the menu's cards stay above: the brawl's floor. */
const MENU_FLOOR = 990;

/** The menu's cards, `n` of them: taller on a small screen, as far as the room above the floor allows. */
function menuCards(n: number): { x: number; w: number; h: number; step: number } {
  const gap = MENU_CARD.step - MENU_CARD.h;
  const h = Math.min(grow(MENU_CARD.h, 42), (MENU_FLOOR - MENU_Y - gap * (n - 1)) / n);
  return { x: MENU_CARD.x, w: MENU_CARD.w, h, step: h + gap };
}

export type Mode = "battle" | "library" | "create" | "bounties" | "maps" | "mapdraw" | "settings" | "feedback";

const NOTE = { x: 36, y: 24, w: 290, h: 120 };
/** `sel` for the FEEDBACK note in the top left, above the menu, and a guest's SIGN IN in the top right. */
const FEEDBACK = -1, SIGN_IN = -2, BOUNTIES = -3;
const signInBox = (): { x: number; y: number; w: number; h: number } => (small() ? { x: VIEW_W - 40 - 280, y: 24, w: 280, h: 110 } : { x: VIEW_W - 40 - 220, y: 30, w: 220, h: 76 });

/** The corner's rows: who's playing on top, the BOUNTIES card under it, both this tall with right edges lined up. */
const cornerH = (): number => (small() ? 110 : 76);
const cornerTop = (): number => (small() ? 24 : 30);

function drawFeedbackNote(ctx: CanvasRenderingContext2D, sel: boolean): void {
  const { x, y, w, h } = NOTE;
  ctx.save();
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate(-0.05);
  ctx.translate(-w / 2, -h / 2);
  inkPath(ctx, [[0, 0], [w, 0], [w, h - 22], [w - 22, h], [0, h]], true, 7);
  ctx.fillStyle = "#f6e27a";
  ctx.fill();
  ctx.lineWidth = sel ? 4.5 : 2.4; ctx.strokeStyle = INK; ctx.stroke();
  title(ctx, "FEEDBACK", w / 2, h / 2 + 16, 46, INK);
  ctx.restore();
}

/** The tab on the bottom edge that opens the page's about sections. */
const ABOUT = { x: VIEW_W - 430, y: VIEW_H - 46, w: 168, h: 50 };
/** How much bigger the tab is drawn on a small screen, grown from the middle of its bottom edge. */
const aboutZoom = (): number => (small() ? 1.5 : 1);
function aboutRect(): { x: number; y: number; w: number; h: number } {
  const k = aboutZoom(), { x, y, w, h } = ABOUT;
  return { x: x + (w - w * k) / 2, y: y + h - h * k, w: w * k, h: h * k };
}

function drawAboutTab(ctx: CanvasRenderingContext2D, over: boolean): void {
  const { x, y, w, h } = ABOUT, k = aboutZoom();
  ctx.save();
  if (k !== 1) { ctx.translate(x + w / 2, y + h); ctx.scale(k, k); ctx.translate(-(x + w / 2), -(y + h)); }
  ctx.translate(x, y);
  inkPath(ctx, [[0, h], [2, 9], [12, 0], [w - 12, 0], [w - 2, 9], [w, h]], false, 11);
  ctx.fillStyle = PAPER;
  ctx.fill();
  ctx.lineWidth = over ? 3 : 1.6; ctx.strokeStyle = INK; ctx.stroke();
  label(ctx, HOME_COPY.tab, w / 2 - 14, 34, 32, INK, "center", 700);
  inkPath(ctx, [[w - 46, 18], [w - 36, 28], [w - 26, 18]], false, 3);
  ctx.lineWidth = 2.2; ctx.stroke();
  ctx.restore();
}

export function drawLogo(ctx: CanvasRenderingContext2D, y: number): void {
  ctx.save();
  ctx.translate(VIEW_W / 2, y);
  ctx.rotate(-0.04);
  title(ctx, "SUPER", 0, -78, 64, INK);
  title(ctx, "SKETCH DUDES", 0, 40, 150, INK);
  inkLine(ctx, -410, 70, 410, 59, INK, 5);
  inkLine(ctx, -375, 82, 365, 75, INK, 2);
  ctx.restore();
}

/** A guest can sign in: anywhere but a site CrazyGames sends the game to that has no CrazyGames accounts. */
const offerSignIn = (): boolean => playingAsGuest() && (!crazyGames || crazyGames.accounts);

/** Who's signed in, top right: the Discord avatar in a circle and the name. A guest has SIGN IN there, beside the name they play under. */
function drawPlayerBadge(ctx: CanvasRenderingContext2D, signInFocused: boolean): void {
  const p = account.player;
  if (!p) return;
  if (offerSignIn()) {
    const b = signInBox(), size = grow(38, 15);
    card(ctx, b.x, b.y, b.w, b.h, "", signInFocused);
    title(ctx, "SIGN IN", b.x + b.w / 2, b.y + b.h / 2 + 14 + (size - 38) * 0.37, size, INK);
    const nameSize = grow(28, 12), cy = b.y + b.h / 2;
    label(ctx, p.name, b.x - 18, cy + 12, nameSize, PENCIL, "right", 700);
    const lv = myBounties.board?.level;
    if (lv) {
      ctx.save();
      ctx.font = `700 ${nameSize}px ${FONT}`;
      const rx = b.x - 18 - Math.min(ctx.measureText(p.name).width, 700) - 22 - 24;
      ctx.restore();
      drawXpRing(ctx, rx, cy, 24, (lv.xp - lv.from) / (lv.to - lv.from));
      drawLevelBadge(ctx, rx, cy, 16, lv.level);
    }
    return;
  }
  const r = cornerH() * 0.4, cx = VIEW_W - 40 - r - 7, cy = cornerTop() + cornerH() / 2;
  drawAvatar(ctx, p, cx, cy, r);
  const lv = myBounties.board?.level;
  if (lv) {
    drawXpRing(ctx, cx, cy, r + 7, (lv.xp - lv.from) / (lv.to - lv.from));
    drawLevelBadge(ctx, cx + r * 0.85, cy + r * 0.85, 15, lv.level);
  }
  label(ctx, p.name, cx - r - 16, cy + 10, grow(30, 13), INK, "right", 800);
}

/** The privacy notice and terms, small in the bottom left; a click opens one in place of the game (inside CrazyGames, in a new tab). */
export function drawLegalLinks(ctx: CanvasRenderingContext2D, live: boolean): void {
  const y = VIEW_H - 14, size = grow(22, 12);
  // on a small screen the target reaches past the word, up and to the sides
  const pad = small() ? size * 0.6 : 4, above = small() ? size * 2 : size, below = small() ? 14 : 10;
  ctx.save();
  ctx.font = `700 ${size}px ${FONT}`;
  let x = 22;
  for (const [text, page] of [["privacy", "privacy"], ["terms", "terms"]] as const) {
    const w = ctx.measureText(text).width;
    const hit = { x: x - pad, y: y - above, w: w + pad * 2, h: above + below };
    const over = live && hover(hit.x, hit.y, hit.w, hit.h);
    label(ctx, text, x, y, size, over ? INK : "rgba(41,39,34,0.5)", "left", 700);
    if (over) { inkLine(ctx, x, y + 4, x + w, y + 4, INK, 1.2); document.body.style.cursor = "pointer"; }
    if (live && clicked(hit.x, hit.y, hit.w, hit.h)) {
      if (crazyGames) window.open(`${site.base}${page}?from=crazygames`, "_blank", "noopener");
      else { leaving(page); location.href = `${site.base}${page}`; }
    }
    x += w + (small() ? size * 1.4 : 22);
  }
  ctx.restore();
}

export class TitleScreen implements Screen {
  t = 0;
  /** A menu row, or FEEDBACK. */
  sel = 0;
  get items(): { id: Mode; name: string; desc: string }[] {
    return [
      { id: "battle", name: "BATTLE", desc: "Fight the CPU, a friend here, or someone online" },
      { id: "create", name: "DRAW A CHARACTER", desc: this.createNote || "Draw your own fighter" },
      { id: "library", name: "CHARACTERS", desc: "Browse your characters and the community’s" },
      { id: "maps", name: "MAPS", desc: "Draw a stage to fight on" },
      { id: "settings", name: "SETTINGS", desc: "Change settings" },
    ];
  }
  /** Where menu row `i` is drawn and tapped. */
  rowRect(i: number): { x: number; y: number; w: number; h: number } {
    const { x, w, h, step } = menuCards(this.items.length);
    return { x, y: MENU_Y + i * step, w, h };
  }
  /** How many drawings are left, or why there are none, from the library fetch. */
  private get createNote(): string {
    return myLibrary.standing ? standingWords(myLibrary.standing).short : "";
  }
  private get bountyNote(): string {
    const b = myBounties.board;
    if (!b) return "Play to earn new characters and maps";
    const left = b.cards.filter((c) => !c.done).length;
    return left ? `${left} left today: they earn new characters and maps` : "All done today: new ones at midnight";
  }
  brawl: MenuBrawl | null = null;
  /** What's new since this player last played, over the menu until they close it. */
  private whatsNew: UpdateCard | null = unseenReleases.length ? new UpdateCard(unseenReleases.splice(0)) : null;
  /** Ben's responses to their feedback they haven't seen, after what's new. */
  private responses: FeedbackResponseCard | null = null;
  /** Ben's notes to them they haven't seen, after those. */
  private notes: NoteCard | null = null;
  /** Their first map generation and what it's for, after those. */
  private nudge: MapNudgeCard | null = null;
  /** `onInspect`: a player's character clicked in the brawl, to see and save; `onSignIn`: a guest's SIGN IN. */
  constructor(private onPick: (m: Mode) => Screen, private onInspect: (id: string) => Screen, private onSignIn: () => Screen) {}
  enter(): void {
    void refreshLibrary();
    void refreshBounties();
    void refreshMadeMaps();
    unseenResponses().then(
      (items) => { if (items.length) this.responses = new FeedbackResponseCard(items); },
      (error: unknown) => console.error("feedback responses failed", error),
    );
    unseenNotes().then(
      (notes) => { if (notes.length) this.notes = new NoteCard(notes); },
      (error: unknown) => console.error("notes failed", error),
    );
    this.brawl = new MenuBrawl();
  }
  private pick(mode: Mode): Screen {
    sfx.menuConfirm();
    if (mode === "library") seeNews("characters");
    if (mode === "bounties" || mode === "maps") seeNews(mode);
    if (mode === "maps") seeMapNudge();
    return this.onPick(mode);
  }
  update(dt: number, m: MenuInput): Screen | null {
    if (aboutOpen()) return null;
    if (this.whatsNew) {
      if (this.whatsNew.update(dt, m)) this.whatsNew = null;
      return null;
    }
    if (this.responses) {
      if (this.responses.update(dt, m)) this.responses = null;
      return null;
    }
    if (this.notes) {
      if (this.notes.update(dt, m)) this.notes = null;
      return null;
    }
    if (!this.nudge && myBounties.board?.mapNudge) this.nudge = new MapNudgeCard();
    if (this.nudge) {
      const picked = this.nudge.update(dt, m);
      if (!picked) return null;
      this.nudge = null;
      return picked === "draw" ? this.onPick("mapdraw") : null;
    }
    const n = this.items.length;
    if ((this.sel === SIGN_IN && !offerSignIn()) || (this.sel === BOUNTIES && !myBounties.board)) this.sel = 0;
    if (m.up) { this.sel = this.sel < 0 ? n - 1 : this.sel === 0 ? FEEDBACK : this.sel - 1; sfx.menuMove(); }
    if (m.down) { this.sel = this.sel < 0 ? 0 : (this.sel + 1) % n; sfx.menuMove(); }
    if ((m.left || m.right) && this.sel < 0) {
      const top = [FEEDBACK, ...(myBounties.board ? [BOUNTIES] : []), ...(offerSignIn() ? [SIGN_IN] : [])];
      const i = top.indexOf(this.sel);
      this.sel = top[(i + (m.right ? 1 : top.length - 1)) % top.length];
      sfx.menuMove();
    }
    if (m.confirm || m.start) {
      if (this.sel === SIGN_IN) { sfx.menuConfirm(); return this.onSignIn(); }
      return this.pick(this.sel === FEEDBACK ? "feedback" : this.sel === BOUNTIES ? "bounties" : this.items[this.sel].id);
    }
    return null;
  }
  draw(ctx: CanvasRenderingContext2D, dt: number): void {
    this.t += dt;
    bg(ctx, this.t);
    drawLogo(ctx, 170);
    const live = !this.whatsNew && !this.responses && !this.notes && !this.nudge && !aboutOpen();
    // a fighter in the brawl is on top of the cards it stands on: it takes the hover and the click
    const under = live && pointer.present && this.brawl ? this.brawl.at(pointer.x, pointer.y) : null;
    const tapped = live && pointer.clicked && this.brawl ? this.brawl.at(pointer.tapX, pointer.tapY) : null;
    if (tapped) { sfx.menuConfirm(); goTo(this.onInspect(tapped.id)); }
    const size = grow(42, 16);
    this.items.forEach((it, i) => {
      const { x, y, w, h } = this.rowRect(i);
      if (live && !under && hover(x, y, w, h)) { this.sel = i; document.body.style.cursor = "pointer"; }
      if (live && !tapped && clicked(x, y, w, h)) goTo(this.pick(it.id));
      card(ctx, x, y, w, h, "", i === this.sel);
      title(ctx, it.name, x + w / 2, y + h / 2 + 16 + (size - 42) * 0.38, size, INK, "center", w - 40);
      const fresh = it.id === "library" ? "characters" : it.id === "maps" ? it.id : null;
      if (fresh && isNew(fresh)) drawNewSticker(ctx, x + w + 14, y + h / 2 - 4);
      if (it.id === "maps") drawBetaSticker(ctx, x - 14, y + h / 2 - 4, 0.85);
    });
    // the brawl plays over the menu: fighters stand on the cards and the logo
    if (this.brawl) { this.brawl.update(dt); this.brawl.draw(ctx, dt); }
    if (live && hover(NOTE.x, NOTE.y, NOTE.w, NOTE.h)) { this.sel = FEEDBACK; document.body.style.cursor = "pointer"; }
    if (live && clicked(NOTE.x, NOTE.y, NOTE.w, NOTE.h)) goTo(this.pick("feedback"));
    drawFeedbackNote(ctx, this.sel === FEEDBACK);
    if (offerSignIn()) {
      const b = signInBox();
      if (live && !under && hover(b.x, b.y, b.w, b.h)) { this.sel = SIGN_IN; document.body.style.cursor = "pointer"; }
      if (live && !tapped && clicked(b.x, b.y, b.w, b.h)) { sfx.menuConfirm(); goTo(this.onSignIn()); }
    }
    drawPlayerBadge(ctx, this.sel === SIGN_IN);
    const h = cornerH();
    const status = drawStatus(ctx, VIEW_W - 40, cornerTop() + h + (small() ? 20 : 16) + h / 2, h, dt, this.sel === BOUNTIES, { bonus: myLibrary.standing?.bonus ?? 0, madeMaps: myMadeMaps.maps?.length ?? 0 });
    if (status) {
      if (live && !under && hover(status.box.x, status.box.y, status.box.w, status.box.h)) this.sel = BOUNTIES;
      if (live && !under && !tapped && status.clicked) goTo(this.pick("bounties"));
      if (isNew("bounties")) drawNewSticker(ctx, status.box.x - 14, status.box.y + status.box.h / 2 - 4);
    }
    const desc = this.sel === FEEDBACK ? "Ideas, bugs, anything: Ben reads these" : this.sel === BOUNTIES ? this.bountyNote : this.sel === SIGN_IN ? (crazyGames ? "Keep your characters with your CrazyGames account" : "Keep your characters on any device, with Discord or Google") : this.items[this.sel].desc;
    // what the picked row does: on a touchscreen nothing is picked before it's tapped, and a small screen has no room
    if (keysInHand() && !small()) label(ctx, desc, VIEW_W / 2, this.rowRect(this.items.length).y + 30, 26, INK, "center");
    keyHint(ctx, "click, or arrows + Enter · gamepad: stick + A");
    label(ctx, `build ${__BUILD__}`, VIEW_W - 20, VIEW_H - 16, 14, "rgba(41,39,34,0.5)", "right", 400);
    if (!activity) drawLegalLinks(ctx, live && !under && !tapped);
    // the website's landing page, with links out of the game
    if (hasAbout() && !activity && !crazyGames) {
      const b = aboutRect(), over = live && !under && hover(b.x, b.y, b.w, b.h);
      if (over) document.body.style.cursor = "pointer";
      if (live && !tapped && clicked(b.x, b.y, b.w, b.h)) openAbout();
      drawAboutTab(ctx, over);
    }
    if (under) { this.brawl!.drawHover(ctx, under); document.body.style.cursor = "pointer"; }
    if (this.whatsNew) this.whatsNew.draw(ctx, dt);
    else if (this.responses) this.responses.draw(ctx);
    else if (this.notes) this.notes.draw(ctx);
    else this.nudge?.draw(ctx);
  }
}

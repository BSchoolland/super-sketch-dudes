import { VIEW_H, VIEW_W } from "../render/camera";
import type { PreviewApi } from "../preview";
import type { MenuInput } from "../input/devices";
import { rumble } from "../input/devices";
import { armTouch, pad, touchLive, touchShown } from "../input/touch";
import { drawTouchControls } from "../render/touchcontrols";
import { consumeTaps, viewBleed, viewScale } from "../input/pointer";
import { noteTouchMatch } from "../telemetry/events";
import { LocalMatch, type MatchDriver, type SlotSource } from "../match";
import { PracticeKey } from "../input/practicekey";
import { Renderer } from "../render/render";
import { drawBanner, TEAM_COLORS, TEAM_NAMES } from "../render/hud";
import { music, StateSounds, playEvents, sfx } from "../audio/audio";
import { prepareFighterSounds } from "../audio/fighter-sounds";
import { label, title, button, goTo, small, type Screen, INK, settings } from "./ui";
import { spawnFor, type MatchConfig } from "../../../shared/sim";
import { stages } from "../../../shared/stages/index";
import type { Fighter, GameEvent } from "../../../shared/types";
import { B } from "../../../shared/input";
import { roster } from "../../../shared/fighters/index";
import { currentMove } from "../../../shared/fighter";
import { knockback } from "../../../shared/hits";
import { DEFAULT_TIER } from "../../../shared/cpu-skill";
import type { LocalMatchRecord } from "../telemetry/localmatch";
import type { State } from "../../../shared/types";
import type { Payout } from "../../../shared/bounties";
import { drawPayout, payoutSize } from "./payout";
import { drawResults } from "./results";
import { drawPaper } from "../render/paper";
import { Celebration } from "../render/celebration";
import { celebrantsOf } from "../render/celebration-plan";
import { cellImages } from "../render/sprite";

type Rect = { x: number; y: number; w: number; h: number };

const STEP = 1000 / 60;
/** On touch, the HUD's percent and names are drawn at least this many CSS pixels per view pixel's worth. */
const HUD_CSS = 0.48;
/** Seconds after the result screen comes up before the touch REMATCH / MENU take a tap. */
const END_TAPS_AFTER = 0.8;
/** Seconds after it comes up before a key or a click on it counts. */
const END_KEYS_AFTER = 0.4;
/** Seconds of GAME! before the winner's celebration. */
const CELEBRATE_AT = 1.2;
/** Seconds into the celebration before a press skips it: a thumb still mashing from the last hit isn't a skip. */
const SKIP_AFTER = 0.35;

export class VersusScreen implements Screen {
  match: MatchDriver;
  renderer: Renderer;
  stateSounds = new StateSounds();
  acc = 0;
  countdown = 3.2;
  bannerT = 0;
  endedFor = 0;
  pauseSel = 0;
  training: boolean;
  suddenT = 0;
  dummyToggled = false;
  /** A generated fighter's hook threw: shown for a few seconds. */
  hookErr: { text: string; detail: string; t: number } | null = null;
  /** Preview tooling: the clock doesn't tick; frames advance only through debugStep. */
  frozen = false;
  /** Preview tooling: off, the app's frame loop doesn't draw this screen; only the tool's shots do (paint). */
  painted = true;
  preview: PreviewApi | null = null;
  /** Only the fight: no HUD, markers, countdown, banners, results or touch controls (promo clips, ?clean=1). */
  clean = false;
  /** REMATCH / MENU on the result screen; a mode that moves on by itself turns them off. */
  endButtons = true;
  private touchNoted = false;
  /** A local match's record (localmatch.ts): told when it ends. */
  record: LocalMatchRecord | null = null;
  /** Counts the match toward the player's bounties and XP when it ends (bounties.ts), handing back what it paid. */
  reportEnd: ((st: State, paid: (p: Payout) => void) => void) | null = null;
  private reported = false;
  /** What the match paid, once the server says, and how long it has been up. */
  private payout: { p: Payout; t: number } | null = null;
  /** This match shows the touch controls (keyboard 1 plays in it and is on the touchscreen). */
  protected touchView = false;
  /** The winner's celebration, between GAME! and the result screen; null before and after it. */
  celebration: Celebration | null = null;
  private celebrated = false;
  /** How long the result screen has been up; null before it is. */
  private resultFor: number | null = null;
  /** How long the result screen has been drawn, the celebration's fade off it included. */
  private resultsT = 0;
  constructor(cfg: MatchConfig, sources: SlotSource[], private onExit: () => Screen, private onRematch: () => Screen, training = false, driver?: MatchDriver) {
    this.match = driver ?? new LocalMatch(cfg, sources);
    prepareFighterSounds(this.match.state.fighters.map((f) => f.id));
    this.training = training;
    const names = sources.map((s, i) => (s.cpu ? "CPU" : `P${i + 1}`));
    this.renderer = new Renderer(this.match.state, names);
    this.renderer.showHitboxes = training;
    // the celebration's taunt drawing, which a fighter that never taunted hasn't loaded
    for (const f of this.match.state.fighters) { const taunt = roster[f.id].sprite.cells.taunt; if (taunt) cellImages(taunt); }
    if (training) {
      if (!(this.match instanceof LocalMatch)) throw new Error("practice is a local match");
      this.match.practiceKey = new PracticeKey();
      this.match.state.fighters.forEach((f) => (f.stocks = 99));
      if (this.match.sources[1]) { this.match.sources[1].cpu = 0; this.match.state.fighters[1].cpu = 0; this.renderer.names[1] = "DUMMY"; }
      this.resetTraining();
    }
  }
  /** Whether the match is running for this client: online adds the connection's say. */
  protected running(): boolean {
    return !this.match.paused && !this.match.state.ended;
  }

  /** The touch controls for this tick, before update: up while the match runs, for keyboard 1 (whom they play as). */
  armControls(): void {
    this.touchView = touchShown() && this.match.sources.some((s) => s.device === "kb1");
    armTouch(this.touchView && this.running(), this.match instanceof LocalMatch);
    // the controls sit at the screen's edges, so the fight fills it too
    this.renderer.cam.bleed = this.touchView ? viewBleed() : { x: 0, y: 0 };
  }

  update(dt: number, m: MenuInput): Screen | null {
    let st = this.match.state;
    if (!this.touchNoted && touchLive() && pad.touched) { this.touchNoted = true; noteTouchMatch(); }
    if (this.countdown > 0) {
      const before = Math.ceil(this.countdown);
      this.countdown -= dt;
      if (Math.ceil(this.countdown) !== before && this.countdown > 0) sfx.countdown();
      if (this.countdown <= 0) sfx.go();
      // let players move during the countdown? No: hold them, but keep the renderer alive.
      this.renderer.fx.update(dt);
      return null;
    }
    if (st.ended) {
      this.record?.ended(st);
      if (!this.reported && this.reportEnd) { this.reported = true; this.reportEnd(st, (p) => (this.payout = { p, t: 0 })); }
      this.endedFor += dt;
      if (!this.celebrated && this.endedFor >= CELEBRATE_AT) { this.celebrated = true; this.celebration = this.celebrate(st); }
      const c = this.celebration;
      if (c) {
        c.update(dt);
        const taps = consumeTaps().length > 0;
        if (c.t > SKIP_AFTER && (m.any || taps)) c.skip();
        if (c.done) this.celebration = null;
      } else if (this.celebrated) {
        this.resultFor = (this.resultFor ?? 0) + dt;
        if (this.resultFor > END_KEYS_AFTER && (m.confirm || m.start)) { return this.onRematch(); }
        if (this.resultFor > END_KEYS_AFTER && m.back) { return this.onExit(); }
      }
    }
    if (this.match.paused) {
      const items = this.pauseItems();
      if (m.up || m.down) { this.pauseSel = (this.pauseSel + (m.up ? items.length - 1 : 1)) % items.length; sfx.menuMove(); }
      if (m.confirm) { const next = items[this.pauseSel].act(); if (next) return next; }
      if (m.back) this.match.paused = false;
    }
    const slow = st.slowmo > 0 ? 0.25 : 1;
    this.acc += dt * 1000 * slow;
    let n = 0;
    // after a hitch the sim catches up, to a quarter second: dropped sim time would put an online client behind the match
    while (!this.frozen && this.acc >= STEP && n < 15) {
      const ticked = this.match.tick();
      const corrections = this.match.takeCorrections?.();
      if (corrections?.length) this.renderer.correct(corrections);
      if (ticked) {
        this.renderer.snapshot(this.match.state);
        this.acc -= STEP;
        n++;
      } else if (this.match.stalled) {
        // waiting on a remote: keep the owed time (bounded) so the sim catches up to the shared clock once it arrives
        this.acc = Math.min(this.acc, 15 * STEP);
        break;
      } else {
        this.acc -= STEP;
        n++;
      }
    }
    st = this.match.state;
    // training helpers: reset with taunt+shield, dummy CPU toggles with taunt+special
    if (this.training) {
      const inp = this.match.lastInputs[0];
      if ((inp.b & B.TAUNT) && (inp.b & B.SHIELD)) this.resetTraining();
      const d = st.fighters[1];
      if (d && (inp.b & B.TAUNT) && !(inp.b & B.SHIELD)) {
        if (inp.y <= -60) d.percent = Math.min(999, d.percent + 1);
        if (inp.y >= 60) d.percent = Math.max(0, d.percent - 1);
      }
      if (d && (inp.b & B.TAUNT) && (inp.b & B.SPECIAL) && !this.dummyToggled) { this.toggleDummy(); this.dummyToggled = true; }
      if (!((inp.b & B.TAUNT) && (inp.b & B.SPECIAL))) this.dummyToggled = false;
    }
    const events = this.match.takeEvents();
    if (events.some((e) => e.t === "suddenDeath")) this.suddenT = 2.5;
    for (const e of events) if (e.t === "hookError") {
      console.error(`hook error in ${roster[st.fighters[e.slot].id].name}.${e.move}: ${e.error}`);
      this.hookErr = { text: `${roster[st.fighters[e.slot].id].name}'S ${e.move.toUpperCase()} EXPLODED`, detail: e.error.slice(0, 90), t: 0 };
    }
    if (this.hookErr) { this.hookErr.t += dt; if (this.hookErr.t > 4) this.hookErr = null; }
    this.suddenT = Math.max(0, this.suddenT - dt);
    this.renderer.fx.consume(st, events, this.renderer.cam);
    playEvents(st, events);
    if (!this.match.paused) this.stateSounds.update(dt, st);
    if (settings.rumble) for (const e of events) {
      if (e.t === "hit") {
        // victim -1: the attacker batted a projectile back
        const v = e.victim >= 0 ? this.match.sources[e.victim] : null;
        if (v?.device) rumble(v.device, Math.min(1, e.damage / 20), 0.5, 80 + e.damage * 8);
        // attacker -1: the stage itself
        const a = e.attacker >= 0 ? this.match.sources[e.attacker] : null;
        if (a?.device) rumble(a.device, 0.2, 0.6, 60);
      }
      if (e.t === "ko") for (const s of this.match.sources) if (s.device) rumble(s.device, 1, 1, 400);
    }
    music.muffle(this.match.paused || st.ended);
    return null;
  }
  /** The winner (or winning team) celebrating; null for a draw. Only a picture: nothing of it reaches the match. `tall`: laid out for a portrait page (a Short). */
  celebrate(st: State, audio = true, tall = false): Celebration | null {
    const who = celebrantsOf(st);
    if (!who) return null;
    const defs = who.slots.map((slot) => roster[st.fighters[slot].id]);
    const team = who.team;
    return new Celebration({
      fighters: defs,
      title: team === null ? defs[0].name : `${TEAM_NAMES[team]} TEAM`,
      sub: team === null ? this.renderer.names[who.voice] : defs.map((d) => d.name).join(" & "),
      ring: team === null ? null : TEAM_COLORS[team],
      inkOnly: this.renderer.colors[who.voice],
      voice: roster[st.fighters[who.voice].id],
    }, audio, tall);
  }

  /**
   * The pause menu. On touch, practice's helpers live here: there is no practice key on a touchscreen.
   * An item's act returns the screen to go to, if it leaves.
   */
  private pauseItems(): { text: string; act: () => Screen | null }[] {
    const resume = { text: "RESUME", act: () => { this.match.paused = false; return null; } };
    const quit = { text: "QUIT TO MENU", act: () => this.onExit() };
    if (!(this.training && this.touchView)) return [resume, quit];
    const dummy = this.match.sources[1];
    return [
      resume,
      { text: "RESET POSITIONS", act: () => { this.resetTraining(); this.match.paused = false; return null; } },
      { text: dummy.cpu ? "DUMMY: FIGHTS BACK" : "DUMMY: STANDS STILL", act: () => { this.toggleDummy(); return null; } },
      quit,
    ];
  }
  private toggleDummy(): void {
    const on = !this.match.sources[1].cpu, d = this.match.state.fighters[1];
    this.match.sources[1].cpu = on ? DEFAULT_TIER : 0;
    d.cpu = on ? DEFAULT_TIER : 0;
    this.renderer.names[1] = on ? "CPU" : "DUMMY";
  }
  resetTraining(): void {
    const st = this.match.state;
    // where the match started them: in the air over their spawns, landing on the next tick
    st.fighters.forEach((f, i) => { const sp = spawnFor(stages[st.stage], i); f.percent = 0; f.x = sp.x; f.y = sp.y; f.vx = 0; f.vy = 0; f.action = "air"; f.frame = 0; f.grounded = false; f.platform = -1; f.hitlag = 0; f.pending = null; f.hitstun = 0; f.move = null; f.ledge = -1; f.grabbing = -1; f.grabbedBy = -1; f.facing = sp.facing; });
    st.projectiles = [];
  }
  private drawTrainingOverlay(ctx: CanvasRenderingContext2D): void {
    const st = this.match.state;
    const f = st.fighters[0], d = st.fighters[1];
    if (!f || !d) return;
    const mv = f.action === "attack" ? currentMove(f) : null;
    const lines = [
      `${roster[f.id].name}  ${f.action}${f.move ? ` · ${f.move}` : ""}  frame ${f.frame}${mv ? `/${mv.total}` : ""}`,
      mv ? `active ${mv.hitboxes.filter((h) => !h.grab).map((h) => `${h.frames[0]}-${h.frames[1]}`).join(", ") || "none"} · iasa ${mv.iasa ?? mv.total + 1}${mv.landingLag ? ` · landing lag ${mv.landingLag}` : ""}` : `vx ${f.vx.toFixed(1)} vy ${f.vy.toFixed(1)}${f.grounded ? " grounded" : " airborne"}${f.hitlag ? ` hitlag ${f.hitlag}` : ""}`,
      `dummy ${roster[d.id].name} ${d.percent}%  ${d.action}${d.hitstun && (d.action === "hitstun" || d.action === "tumble") ? ` hitstun ${d.hitstun - d.frame}` : ""}${d.shieldHeld ? ` shield ${d.shield.toFixed(0)}` : ""}`,
      mv && mv.hitboxes.length && !mv.hitboxes[0].grab ? `${mv.hitboxes[0].damage} dmg · kb at ${d.percent}%: ${knockback(d.percent + mv.hitboxes[0].damage, mv.hitboxes[0].damage, roster[d.id].stats.weight, mv.hitboxes[0].growth, mv.hitboxes[0].base).toFixed(0)}` : "",
    ];
    ctx.save();
    ctx.fillStyle = "rgba(244,239,228,0.95)";
    ctx.beginPath(); ctx.roundRect(20, 20, 620, 26 + lines.length * 26, 10); ctx.fill();
    lines.forEach((t, i) => label(ctx, t, 36, 46 + i * 26, 18, INK, "left", 600));
    ctx.restore();
  }
  /** Advance n sim frames right now, feeding the events to the renderer, regardless of the frame clock. Returns the events. */
  debugStep(n: number): GameEvent[] {
    for (let i = 0; i < n; i++) if (this.match.tick()) this.renderer.snapshot(this.match.state);
    this.acc = STEP;
    const st = this.match.state;
    const events = this.match.takeEvents();
    for (const e of events) if (e.t === "hookError") this.hookErr = { text: `${roster[st.fighters[e.slot].id].name}'S ${e.move.toUpperCase()} EXPLODED`, detail: e.error.slice(0, 90), t: 0 };
    this.renderer.fx.consume(st, events, this.renderer.cam);
    return events;
  }

  draw(ctx: CanvasRenderingContext2D, dt: number): void {
    if (this.painted) this.paint(ctx, dt);
  }

  /** Where the sim is between its last two frames, as drawn. */
  alpha(): number {
    return this.match.paused || this.countdown > 0 ? 1 : Math.min(1, this.acc / STEP);
  }

  paint(ctx: CanvasRenderingContext2D, dt: number): void {
    const st = this.match.state;
    const c = this.celebration;
    if (c && c.cover >= 1) { c.draw(ctx, { x: 0, y: 0, w: VIEW_W, h: VIEW_H }, this.renderer.cam.seen(), true); return; }
    if (st.ended && this.celebrated) {
      this.paintResults(ctx, dt);
      c?.draw(ctx, { x: 0, y: 0, w: VIEW_W, h: VIEW_H }, this.renderer.cam.seen(), true);
      return;
    }
    const alpha = this.alpha();
    const touch = touchLive();
    // on touch the HUD keeps between the controls, paused too, and is drawn up to a readable size on a small screen
    this.renderer.hudBand = this.touchView ? pad.layout.free : null;
    this.renderer.hudScale = this.touchView ? Math.max(1, HUD_CSS / viewScale()) : 1;
    this.renderer.ui = this.renderer.headBars = !this.clean;
    this.renderer.draw(ctx, st, alpha, dt);
    if (this.clean) return;
    if (touch) drawTouchControls(ctx, { layout: pad.layout, stick: pad.stickView(), held: (b) => pad.held(b), pause: pad.pauseable ? pad.pauseHeld : null });
    if (this.countdown > 0) {
      const n = Math.ceil(this.countdown - 0.2);
      const text = n >= 1 ? `${n}` : "GO!";
      const frac = 1 - ((this.countdown - 0.2) % 1);
      ctx.save();
      ctx.translate(VIEW_W / 2, VIEW_H / 2 - 60);
      const s = 1.6 - frac * 0.5;
      ctx.scale(s, s);
      title(ctx, text, 0, 40, 140, INK);
      ctx.restore();
    } else if (this.training && this.renderer.showHitboxes) {
      this.drawTrainingOverlay(ctx);
    }
    if (this.training && !this.touchView && !this.match.paused && !st.ended && button(ctx, 40, VIEW_H - 100, 200, 64, "BACK", { size: 26 })) { sfx.menuBack(); goTo(this.onExit()); }
    if (this.suddenT > 0 && !st.ended) drawBanner(ctx, "SUDDEN DEATH", "300% · one stock · first hit wins", "#ff3b3b", Math.min(1, (2.5 - this.suddenT) * 2 + 0.2));
    if (this.hookErr && !st.ended) drawBanner(ctx, this.hookErr.text, this.hookErr.detail, "#ff4d2e", Math.min(1, this.hookErr.t * 2 + 0.2));
    if (st.ended) {
      this.bannerT += dt;
      const w = st.winner, teams = st.rules.teams;
      const who = teams ? `${TEAM_NAMES[w]} TEAM` : this.renderer.names[w];
      drawBanner(ctx, w >= 0 ? "GAME!" : "DRAW", w >= 0 ? `${who} wins` : "", w >= 0 ? (teams ? TEAM_COLORS[w] : this.renderer.colors[w]) : INK, this.bannerT);
    } else if (this.match.paused) {
      const items = this.pauseItems();
      drawBanner(ctx, "PAUSED", "", INK, 1);
      if (this.touchView) {
        // finger-sized, two to a row past two
        const cols = items.length > 2 ? 2 : 1, h = 112, gap = 18, w = cols > 1 ? 600 : 640, top = VIEW_H / 2 + 80;
        items.forEach((item, i) => {
          const x = VIEW_W / 2 - (cols * w + (cols - 1) * gap) / 2 + (i % cols) * (w + gap), y = top + Math.floor(i / cols) * (h + gap);
          if (button(ctx, x, y, w, h, item.text, { focused: this.pauseSel === i, size: 40 })) { const next = item.act(); if (next) goTo(next); }
        });
      } else {
        const y = VIEW_H / 2 + 80;
        items.forEach((item, i) => {
          if (button(ctx, VIEW_W / 2 - 200, y + i * 80, 400, 64, item.text, { focused: this.pauseSel === i, size: 26, key: i === 0 ? "Esc" : undefined })) { const next = item.act(); if (next) goTo(next); }
        });
      }
    }
  }

  /** The result screen in place of the stage: the players' columns, what the match paid, REMATCH and MENU. */
  private paintResults(ctx: CanvasRenderingContext2D, dt: number): void {
    const st = this.match.state, seen = this.renderer.cam.seen();
    this.resultsT += dt;
    ctx.save();
    ctx.translate(seen.x1, seen.y1);
    drawPaper(ctx, seen.x2 - seen.x1, seen.y2 - seen.y1);
    ctx.restore();
    const { rematch, menu } = this.endButtonRects();
    const bottom = this.touchView ? Math.min(rematch.y, menu.y) - 28 : VIEW_H - (small() ? 230 : 190);
    drawResults(ctx, { state: st, names: this.renderer.names, colors: this.renderer.colors, t: this.resultsT, bottom });
    if (this.payout) {
      this.payout.t += dt;
      // between the thumbs on touch, left of the buttons otherwise
      const lo = this.touchView ? menu.x + menu.w : 60, hi = rematch.x;
      const rowBottom = Math.max(rematch.y + rematch.h, menu.y + menu.h), size = payoutSize(this.payout.p);
      const k = Math.min(1, (hi - lo - 40) / size.w, (rowBottom - bottom - 16) / size.h), cx = (lo + hi) / 2;
      ctx.save();
      ctx.translate(cx, rowBottom); ctx.scale(k, k); ctx.translate(-cx, -rowBottom);
      drawPayout(ctx, this.payout.p, cx, rowBottom, this.payout.t);
      ctx.restore();
    }
    if (this.endButtons && !this.celebration) this.drawEndButtons(ctx);
  }

  /**
   * REMATCH and MENU. On touch they're where the thumbs already are, MENU under the stick and REMATCH under ATTACK,
   * finger-sized, with no keys written on them, and they take a tap only once the result has been up a moment: a
   * thumb still mashing ATTACK as the last stock goes is no vote for a rematch.
   */
  private drawEndButtons(ctx: CanvasRenderingContext2D): void {
    const { rematch, menu } = this.endButtonRects();
    if (!this.touchView) {
      const size = small() ? 44 : 30;
      if (button(ctx, rematch.x, rematch.y, rematch.w, rematch.h, "REMATCH", { key: "Enter", size, focused: true })) goTo(this.onRematch());
      if (button(ctx, menu.x, menu.y, menu.w, menu.h, "MENU", { key: "Esc", size })) goTo(this.onExit());
      return;
    }
    const disabled = (this.resultFor ?? 0) < END_TAPS_AFTER;
    if (button(ctx, rematch.x, rematch.y, rematch.w, rematch.h, "REMATCH", { size: 52, disabled })) goTo(this.onRematch());
    if (button(ctx, menu.x, menu.y, menu.w, menu.h, "MENU", { size: 52, disabled })) goTo(this.onExit());
  }

  /** Where REMATCH and MENU are on the result screen, in view pixels. */
  endButtonRects(): { rematch: Rect; menu: Rect } {
    if (!this.touchView) {
      // to the right when a payout note will take the left
      const big = small(), w = big ? 380 : 300, h = big ? 120 : 76, y = VIEW_H - (big ? 40 : 50) - h;
      const right = this.reportEnd ? VIEW_W - 60 : VIEW_W / 2 + w + 12;
      return { rematch: { x: right - w * 2 - 24, y, w, h }, menu: { x: right - w, y, w, h } };
    }
    const l = pad.layout, w = 440, h = 150, y = l.buttons.attack.y - h / 2;
    return {
      menu: { x: Math.max(l.stick.x - l.stick.r, l.stick.x - w / 2), y, w, h },
      rematch: { x: Math.min(l.buttons.attack.x + l.buttons.attack.r, l.buttons.attack.x + w / 2) - w, y, w, h },
    };
  }
}

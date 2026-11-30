import { VIEW_H, VIEW_W } from "../render/camera";
import { ensureStage, loadForgedMap, SHIPPED_MAPS } from "../mapforge/load";
import { hatch, inkLine, inkRect, paperCard, PENCIL } from "../render/paper";
import type { MenuInput } from "../input/devices";
import { consumeTaps } from "../input/pointer";
import { sfx } from "../audio/audio";
import { api } from "../account";
import type { Actives, MatchSpan, PlayerStats, Returned } from "../../../shared/stats";
import { backButton, bg, button, clicked, goTo, hover, label, title, type Screen, INK } from "./ui";
import { RED } from "./character";
import { drawTabs, otherTabButton, type Tabs } from "./tabs";
import { LoadingScreen } from "./loading";
import { ReplayScreen } from "./replay";
import type { Replay } from "../../../shared/replay";

type StatsTab = "players" | "matches";
const TABS: Tabs<StatsTab> = { left: { id: "players", text: "PLAYERS" }, right: { id: "matches", text: "MATCHES" } };

/** Signed-in players are solid ink; guests are pencil hatching, everywhere on the page. */
const SIGNED = "rgba(41,39,34,0.82)";
const MARGIN = 110, GAP = 40;
const TOP = { y: 175, h: 160 };
const MID = { y: 390, h: 320 };
const LOW = { y: 750, h: 200 };
const CHART_W = 1060;

const pct = (v: number, of: number): string => (of ? `${Math.round((100 * v) / of)}%` : "–");
const monthDay = (day: string): string => new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

/** A bar of `v` out of `max` from (x, y), `w` long: the signed-in share solid, the guests' hatched after it. */
function splitBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, signed: number, guests: number, max: number): void {
  if (!max) return;
  const sw = (w * signed) / max, gw = (w * guests) / max;
  ctx.fillStyle = SIGNED;
  ctx.fillRect(x, y, sw, h);
  hatch(ctx, x + sw, y, gw, h);
  if (sw + gw > 0) inkRect(ctx, x, y, sw + gw, h, INK, 1.2);
}

function legend(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  ctx.fillStyle = SIGNED;
  ctx.fillRect(x, y - 16, 22, 18);
  label(ctx, "signed in", x + 32, y, 22, INK, "left", 600);
  hatch(ctx, x + 150, y - 16, 22, 18);
  inkRect(ctx, x + 150, y - 16, 22, 18, INK, 1);
  label(ctx, "guest", x + 182, y, 22, INK, "left", 600);
}

/** Staff only (Settings): who's playing, from GET /api/stats. */
export class StatsScreen implements Screen {
  t = 0;
  private stats: PlayerStats | null = null;
  private error = "";
  private loading = false;
  private tab: StatsTab = "players";
  /** A replay that wouldn't load, said under the timeline. */
  private notice = "";

  constructor(private onBack: () => Screen) {}

  enter(): void { this.load(false); }

  private load(fresh: boolean): void {
    this.loading = true;
    this.error = "";
    api<PlayerStats>(`/stats${fresh ? "?fresh=1" : ""}`).then(
      (s) => { this.stats = s; this.loading = false; },
      (error: Error) => { console.error("stats failed", error); this.error = error.message; this.loading = false; },
    );
  }

  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    consumeTaps();
    if (m.back) { sfx.menuBack(); return this.onBack(); }
    if (m.left || m.right) { sfx.menuMove(); this.switchTab(); }
    return null;
  }

  /** Fetches a match's replay and plays it, back to this screen after. */
  private watch(id: string): void {
    sfx.menuConfirm();
    api<Replay>(`/replays/${id}`).then(async (replay) => {
      // a match on a drawn map needs the map before it can be replayed
      if (replay.config.mapBundle) await loadForgedMap(replay.config.mapBundle, replay.config.stage);
      else if (SHIPPED_MAPS[replay.config.stage]) await ensureStage(replay.config.stage);
      return replay;
    }).then(
      (replay) => goTo(new LoadingScreen(replay.bundles, () => new ReplayScreen(replay, () => this), () => this)),
      (error: Error) => { console.error("replay failed", error); this.notice = `Couldn't load that replay: ${error.message}`; },
    );
  }

  private switchTab(): void {
    this.tab = this.tab === "players" ? "matches" : "players";
  }

  draw(ctx: CanvasRenderingContext2D): void {
    bg(ctx, this.t);
    const tab = otherTabButton(TABS, this.tab), overTab = hover(tab.x, tab.y, tab.w, tab.h);
    drawTabs(ctx, TABS, this.tab, overTab);
    if (overTab) document.body.style.cursor = "pointer";
    if (clicked(tab.x, tab.y, tab.w, tab.h)) { sfx.menuConfirm(); this.switchTab(); }
    const s = this.stats;
    if (s) {
      const at = new Date(s.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
      const zone = s.timeZone.split("/").pop()!.replace(/_/g, " ");
      if (this.tab === "players") {
        label(ctx, `as of ${at} · days in ${zone} time · a guest who signs in counts once · bots and staff left out`, VIEW_W / 2, 152, 22, PENCIL, "center", 600);
        this.drawTotals(ctx, s);
        this.drawDays(ctx, s);
        this.drawFunnel(ctx, s.week);
        this.drawReturns(ctx, s);
        this.drawCohorts(ctx, s);
      } else {
        label(ctx, `as of ${at} · ${zone} time · matches with at least one player in them (staff on their own don't count)`, VIEW_W / 2, 152, 22, PENCIL, "center", 600);
        this.drawTimeline(ctx, s);
        if (this.notice) label(ctx, this.notice, VIEW_W / 2, VIEW_H - 140, 24, RED, "center", 800, VIEW_W - 600);
      }
    } else {
      label(ctx, this.error ? `Couldn't load the stats: ${this.error}` : "Counting players…", VIEW_W / 2, VIEW_H / 2, 34, this.error ? RED : PENCIL, "center", 700, VIEW_W - 300);
    }
    if (!this.loading && button(ctx, VIEW_W - 280, VIEW_H - 100, 240, 64, "REFRESH", { size: 26 })) { sfx.menuConfirm(); this.load(true); }
    if (backButton(ctx)) { sfx.menuBack(); goTo(this.onBack()); }
  }

  private drawTotals(ctx: CanvasRenderingContext2D, s: PlayerStats): void {
    const yesterday = s.days[s.days.length - 2], today = s.days[s.days.length - 1];
    const cards: [string, Actives][] = [["TODAY SO FAR", today], ["YESTERDAY", yesterday], ["LAST 7 DAYS", s.week], ["LAST 30 DAYS", s.month]];
    const w = (VIEW_W - 2 * MARGIN - 3 * GAP) / 4;
    cards.forEach(([name, a], i) => {
      const x = MARGIN + i * (w + GAP);
      paperCard(ctx, x, TOP.y, w, TOP.h);
      label(ctx, name, x + w / 2, TOP.y + 36, 24, PENCIL, "center", 700);
      title(ctx, String(a.active), x + w / 2, TOP.y + 108, 72);
      label(ctx, `${a.accounts} signed in · ${a.guests} guest${a.guests === 1 ? "" : "s"}`, x + w / 2, TOP.y + 148, 22, INK, "center", 600);
    });
  }

  /** Players each day, the last 30: signed in solid, guests hatched on top. */
  private drawDays(ctx: CanvasRenderingContext2D, s: PlayerStats): void {
    const x0 = MARGIN, w = CHART_W;
    label(ctx, "Players each day", x0, MID.y, 30, INK, "left", 900);
    legend(ctx, x0 + w - 230, MID.y);
    const days = s.days.filter((d) => d.day >= s.firstDay);
    const top = MID.y + 30, base = MID.y + MID.h - 34, h = base - top;
    const max = Math.max(4, ...days.map((d) => d.active));
    // a round scale: gridlines every 5 or 10 players
    const step = max > 40 ? 20 : max > 20 ? 10 : 5, ceil = Math.ceil(max / step) * step;
    for (let v = step; v <= ceil; v += step) {
      const y = base - (h * v) / ceil;
      inkLine(ctx, x0 + 40, y, x0 + w, y, "rgba(41,39,34,0.15)", 1, v);
      label(ctx, String(v), x0 + 30, y + 7, 18, PENCIL, "right", 600);
    }
    inkLine(ctx, x0 + 40, base, x0 + w, base, INK, 1.6);
    const slot = (w - 50) / s.days.length, bw = slot * 0.68;
    s.days.forEach((d, i) => {
      const x = x0 + 50 + i * slot;
      if (d.day >= s.firstDay && d.active) {
        const bh = (h * d.active) / ceil, sh = (h * d.accounts) / ceil;
        ctx.fillStyle = SIGNED;
        ctx.fillRect(x, base - sh, bw, sh);
        hatch(ctx, x, base - bh, bw, bh - sh);
        inkRect(ctx, x, base - bh, bw, bh, INK, 1.1);
        // the busiest day and today get their number
        if (d.active === max || d.day === s.today) label(ctx, String(d.active), x + bw / 2, base - bh - 8, 20, INK, "center", 800);
      }
      if (i % 7 === (s.days.length - 1) % 7) label(ctx, d.day === s.today ? "today" : monthDay(d.day), x + bw / 2, base + 26, 18, PENCIL, "center", 600);
    });
  }

  /** This week's players: who drew (opened the pad, finished), who played a match (online, or only the CPU). */
  private drawFunnel(ctx: CanvasRenderingContext2D, a: Actives): void {
    const x0 = MARGIN + CHART_W + 70, w = VIEW_W - MARGIN - x0;
    label(ctx, "This week, of the players", x0, MID.y, 30, INK, "left", 900);
    const barX = x0 + 120, barW = w - 120 - 70;
    const len = (v: number): number => (a.active ? (barW * v) / a.active : 0);
    const rows: { name: string; whole: number; solid: number; caption: string }[] = [
      { name: "players", whole: a.active, solid: 0, caption: "" },
      { name: "drew", whole: a.startedDrawing, solid: a.drew, caption: `${a.drew} finished a drawing · ${a.startedDrawing - a.drew} only started one` },
      { name: "fought", whole: a.matched, solid: a.online, caption: `${a.online} played people online · ${a.bots} played bots` },
    ];
    rows.forEach((r, i) => {
      const y = MID.y + 36 + i * 96;
      label(ctx, r.name, x0, y + 32, 28, INK, "left", 800);
      if (i === 0) { ctx.fillStyle = "rgba(41,39,34,0.12)"; ctx.fillRect(barX, y, len(r.whole), 44); }
      else {
        ctx.fillStyle = SIGNED;
        ctx.fillRect(barX, y, len(r.solid), 44);
        hatch(ctx, barX + len(r.solid), y, len(r.whole) - len(r.solid), 44);
      }
      inkRect(ctx, barX, y, len(r.whole), 44, INK, 1.2);
      label(ctx, String(r.whole), barX + len(r.whole) + 12, y + 33, 28, INK, "left", 900);
      if (r.caption) label(ctx, r.caption, barX, y + 72, 20, PENCIL, "left", 700, w - 120);
    });
  }

  /** New players in the last 30 days: who came back, guests against those who signed in. */
  private drawReturns(ctx: CanvasRenderingContext2D, s: PlayerStats): void {
    const x0 = MARGIN, w = 900;
    label(ctx, "Do new players come back?", x0, LOW.y, 30, INK, "left", 900);
    label(ctx, "new in the last 30 days, came back another day", x0, LOW.y + 30, 20, PENCIL, "left", 600);
    const rows: [string, Returned, boolean][] = [["guests", s.returning.guests, false], ["signed in", s.returning.signedIn, true]];
    const barX = x0 + 150, barW = w - 150 - 230;
    rows.forEach(([name, r, signed], i) => {
      const y = LOW.y + 60 + i * 72;
      label(ctx, name, x0, y + 36, 28, INK, "left", 800);
      inkRect(ctx, barX, y, barW, 50, "rgba(41,39,34,0.3)", 1);
      if (signed) splitBar(ctx, barX, y, barW, 50, r.back, 0, r.of);
      else splitBar(ctx, barX, y, barW, 50, 0, r.back, r.of);
      label(ctx, pct(r.back, r.of), barX + barW + 16, y + 38, 40, INK, "left", 900);
      label(ctx, `${r.back} of ${r.of}`, barX + barW + 120, y + 36, 22, PENCIL, "left", 600);
    });
  }

  /** Weekly cohorts by first day seen: how many came back the next day, within a week, ever. */
  private drawCohorts(ctx: CanvasRenderingContext2D, s: PlayerStats): void {
    const x0 = MARGIN + 1000, w = VIEW_W - MARGIN - x0;
    label(ctx, "By week first seen", x0, LOW.y, 30, INK, "left", 900);
    const cols: [string, number][] = [["week of", 0], ["new", 210], ["next day", 330], ["in a week", 470], ["ever", w - 20]];
    cols.forEach(([h, dx], i) => label(ctx, h, x0 + dx, LOW.y + 34, 20, PENCIL, i === 0 ? "left" : "right", 700));
    const cell = (r: Returned): string => (r.of ? pct(r.back, r.of) : "");
    // the weeks the last 30 days touch, newest 4
    const from = new Date(Date.parse(`${s.days[0].day}T12:00:00Z`) - 6 * 864e5).toISOString().slice(0, 10);
    s.cohorts.filter((c) => c.week >= from).slice(-4).forEach((c, i) => {
      const y = LOW.y + 72 + i * 36;
      inkLine(ctx, x0, y - 26, x0 + w, y - 26, "rgba(41,39,34,0.12)", 1, i);
      label(ctx, monthDay(c.week), x0, y, 24, INK, "left", 700);
      [String(c.players), cell(c.returned.d1), cell(c.returned.w1), cell(c.returned.ever)].forEach((v, j) => label(ctx, v, x0 + cols[j + 1][1], y, 24, INK, "right", 800));
    });
  }

  /**
   * Today's matches: a lane per group of people online (solid blocks, top half hatched when CPU players were in it), then
   * a lane per person playing locally (hatched blocks), each block from the match's start to its end.
   */
  private drawTimeline(ctx: CanvasRenderingContext2D, s: PlayerStats): void {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: s.timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const local = (t: number): { day: string; hour: number } => {
      const p = Object.fromEntries(parts.formatToParts(t).map((x) => [x.type, x.value]));
      return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) + Number(p.minute) / 60 };
    };
    const today = s.matches.filter((m) => local(m.t0).day === s.today).sort((a, b) => Number(b.online) - Number(a.online) || a.t0 - b.t0);
    const lanes = new Map<string, { online: boolean; list: MatchSpan[] }>();
    for (const m of today) {
      const key = `${m.online ? "online" : "local"} ${[...m.people].sort().join(", ")}`;
      const lane = lanes.get(key) ?? { online: m.online, list: [] };
      lane.list.push(m);
      lanes.set(key, lane);
    }
    const online = today.filter((m) => m.online).length, people = new Set(today.flatMap((m) => m.people)).size;
    const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : word.endsWith("h") ? "es" : "s"}`;
    title(ctx, today.length ? `${plural(online, "online match")} · ${plural(today.length - online, "match")} vs bots · ${plural(people, "player")}` : "No matches yet today", VIEW_W / 2, 230, 44);
    if (!today.length) return;

    // midnight to the end of this hour
    const end = Math.min(24, Math.ceil(local(s.at).hour + 0.01));
    const x0 = 560, w = VIEW_W - MARGIN - x0, xOf = (hour: number): number => x0 + (w * Math.min(end, hour)) / end;
    const laneH = Math.min(90, 600 / lanes.size), top = 330, bottom = top + lanes.size * laneH;
    const every = end > 12 ? 2 : 1;
    for (let h = 0; h <= end; h += every) {
      inkLine(ctx, xOf(h), top - 10, xOf(h), bottom, h % 6 ? "rgba(41,39,34,0.12)" : "rgba(41,39,34,0.3)", 1, h);
      if (h < end) label(ctx, h === 0 ? "midnight" : h === 12 ? "noon" : `${h % 12}${h < 12 ? "am" : "pm"}`, xOf(h) + 4, top - 18, 20, PENCIL, "left", 700);
    }
    const nowX = xOf(local(s.at).hour);
    inkLine(ctx, nowX, top - 10, nowX, bottom, RED, 2, 1);
    label(ctx, "now", nowX, bottom + 26, 20, RED, "center", 800);
    const big = laneH >= 60, nameSize = big ? 24 : Math.max(16, laneH * 0.42);
    [...lanes.values()].forEach(({ online: net, list }, i) => {
      const y = top + i * laneH, mid = y + laneH / 2;
      inkLine(ctx, x0, y + laneH, x0 + w, y + laneH, "rgba(41,39,34,0.15)", 1, i);
      const names = `${list[0].people.join(", ")}${net ? "" : " vs bots"}`;
      label(ctx, big ? names : `${names} · ${list.length}`, x0 - 24, big ? mid - 2 : mid + nameSize * 0.36, nameSize, INK, "right", 800, x0 - MARGIN - 24);
      if (big) label(ctx, plural(list.length, "match"), x0 - 24, mid + 24, 20, PENCIL, "right", 700);
      const bh = Math.min(44, laneH - 12);
      for (const m of list) {
        const a = xOf(local(m.t0).hour), b = Math.max(a + 5, xOf(local(m.t0).hour + (m.t1 - m.t0) / 36e5));
        if (net) {
          ctx.fillStyle = SIGNED;
          ctx.fillRect(a, mid - bh / 2, b - a, bh);
          if (m.bots) hatch(ctx, a, mid - bh / 2, b - a, bh / 2, PENCIL, 1);
        } else hatch(ctx, a, mid - bh / 2, b - a, bh);
        // a match with a replay is watched by clicking it
        const over = m.replay && hover(a - 2, mid - bh / 2 - 4, b - a + 4, bh + 8);
        inkRect(ctx, a, mid - bh / 2, b - a, bh, m.replay ? RED : INK, over ? 3 : m.replay ? 1.6 : 1);
        if (over) document.body.style.cursor = "pointer";
        if (m.replay && clicked(a - 2, mid - bh / 2 - 4, b - a + 4, bh + 8)) this.watch(m.id);
      }
    });
    const key = (x: number, fill: (x: number, y: number) => void, text: string): void => {
      fill(x, bottom + 54);
      inkRect(ctx, x, bottom + 54, 22, 18, INK, 1);
      label(ctx, text, x + 32, bottom + 70, 20, INK, "left", 600);
    };
    key(x0, (x, y) => { ctx.fillStyle = SIGNED; ctx.fillRect(x, y, 22, 18); }, "online, people only");
    key(x0 + 260, (x, y) => { ctx.fillStyle = SIGNED; ctx.fillRect(x, y, 22, 18); hatch(ctx, x, y, 22, 9, PENCIL, 1); }, "online, with bots");
    key(x0 + 520, (x, y) => hatch(ctx, x, y, 22, 18), "on their own vs bots (or a friend at the keyboard)");
    label(ctx, "red outline: click to watch the replay", x0, bottom + 104, 20, RED, "left", 700);
  }
}

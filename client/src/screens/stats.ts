import { VIEW_H, VIEW_W } from "../render/camera";
import { hatch, inkLine, inkRect, paperCard, PENCIL } from "../render/paper";
import type { MenuInput } from "../input/devices";
import { consumeTaps } from "../input/pointer";
import { sfx } from "../audio/audio";
import { api } from "../account";
import type { Actives, MatchSpan, PlayerStats, Returned } from "../../../shared/stats";
import { backButton, bg, button, clicked, goTo, hover, label, title, type Screen, INK } from "./ui";
import { RED } from "./character";
import { drawTabs, otherTabButton, type Tabs } from "./tabs";

type StatsTab = "players" | "matches";
const TABS: Tabs<StatsTab> = { left: { id: "players", text: "PLAYERS" }, right: { id: "matches", text: "MATCHES" } };

/** Signed-in players are solid ink; guests are pencil hatching, everywhere on the page. */
const SIGNED = "rgba(41,39,34,0.82)";
const MARGIN = 110, GAP = 40;
const TOP = { y: 175, h: 160 };
const MID = { y: 390, h: 320 };
const LOW = { y: 750, h: 200 };
/** The matches timeline: a row per day, the day's 24 hours across. */
const LINE = { x: 330, w: VIEW_W - 330 - 230, top: 240, rowH: 46 };
const MAX_FIGHTERS = 6;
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
        label(ctx, `as of ${at} · ${zone} time · online matches with at least one player in them (not staff alone)`, VIEW_W / 2, 152, 22, PENCIL, "center", 600);
        this.drawTimeline(ctx, s);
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

  /** This week's players: how many finished a drawing, played the CPU, played other people online. */
  private drawFunnel(ctx: CanvasRenderingContext2D, a: Actives): void {
    const x0 = MARGIN + CHART_W + 70, w = VIEW_W - MARGIN - x0;
    label(ctx, "This week, of the players", x0, MID.y, 30, INK, "left", 900);
    const rows: [string, number][] = [["played", a.active], ["drew", a.drew], ["vs bots", a.bots], ["vs players", a.online]];
    const barX = x0 + 150, barW = w - 150 - 160;
    rows.forEach(([name, v], i) => {
      const y = MID.y + 40 + i * 68;
      label(ctx, name, x0, y + 32, 26, INK, "left", 800);
      const bw = a.active ? (barW * v) / a.active : 0;
      ctx.fillStyle = i === 0 ? "rgba(41,39,34,0.12)" : SIGNED;
      ctx.fillRect(barX, y, bw, 44);
      inkRect(ctx, barX, y, bw, 44, INK, 1.2);
      label(ctx, i ? `${v} · ${pct(v, a.active)}` : String(v), barX + bw + 12, y + 32, 26, INK, "left", 900);
    });
    label(ctx, "drew: sent a drawing to the forge · vs bots: a match against the CPU", x0, MID.y + MID.h - 16, 18, PENCIL, "left", 600, w);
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

  /** The last 14 days, newest on top: each online match from its start to its end, its people solid and its CPU players hatched above. */
  private drawTimeline(ctx: CanvasRenderingContext2D, s: PlayerStats): void {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: s.timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const local = (t: number): { day: string; hour: number } => {
      const p = Object.fromEntries(parts.formatToParts(t).map((x) => [x.type, x.value]));
      return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) + Number(p.minute) / 60 };
    };
    const days = s.days.slice(-14).reverse();
    const byDay = new Map<string, MatchSpan[]>();
    for (const m of s.matches) {
      const d = local(m.t0).day;
      byDay.set(d, [...(byDay.get(d) ?? []), m]);
    }
    const xOf = (hour: number): number => LINE.x + (LINE.w * Math.min(24, hour)) / 24;
    const bottom = LINE.top + days.length * LINE.rowH;
    for (let h = 0; h <= 24; h += 3) {
      inkLine(ctx, xOf(h), LINE.top - 8, xOf(h), bottom, h % 12 ? "rgba(41,39,34,0.12)" : "rgba(41,39,34,0.3)", 1, h);
      if (h < 24) label(ctx, h === 0 ? "midnight" : h === 12 ? "noon" : `${h % 12}${h < 12 ? "am" : "pm"}`, xOf(h), LINE.top - 18, 20, PENCIL, "center", 700);
    }
    label(ctx, "matches", VIEW_W - MARGIN, LINE.top - 18, 20, PENCIL, "right", 700);
    const unit = (LINE.rowH - 10) / MAX_FIGHTERS;
    days.forEach((d, i) => {
      const y = LINE.top + i * LINE.rowH, base = y + LINE.rowH - 4;
      inkLine(ctx, LINE.x, base, LINE.x + LINE.w, base, "rgba(41,39,34,0.25)", 1, i);
      const name = d.day === s.today ? "today" : new Date(`${d.day}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
      label(ctx, name, LINE.x - 20, base - 10, 22, INK, "right", 700);
      const list = byDay.get(d.day) ?? [];
      for (const m of list) {
        const start = local(m.t0), x = xOf(start.hour), w = Math.max(4, xOf(start.hour + (m.t1 - m.t0) / 36e5) - x);
        const ph = unit * m.people, bh = unit * Math.min(m.bots, MAX_FIGHTERS - m.people);
        ctx.fillStyle = SIGNED;
        ctx.fillRect(x, base - ph, w, ph);
        if (bh) hatch(ctx, x, base - ph - bh, w, bh);
        inkRect(ctx, x, base - ph - bh, w, ph + bh, INK, 0.8);
      }
      label(ctx, list.length ? String(list.length) : "", VIEW_W - MARGIN, base - 10, 24, INK, "right", 800);
    });
    const shown = days.flatMap((d) => byDay.get(d.day) ?? []);
    const people = shown.reduce((n, m) => n + m.people, 0);
    label(ctx, `${shown.length} matches · ${shown.length ? (people / shown.length).toFixed(1) : 0} people per match on average · taller = more fighters`, LINE.x, bottom + 44, 22, INK, "left", 700);
    ctx.fillStyle = SIGNED;
    ctx.fillRect(VIEW_W - MARGIN - 330, bottom + 28, 22, 18);
    label(ctx, "person", VIEW_W - MARGIN - 298, bottom + 44, 22, INK, "left", 600);
    hatch(ctx, VIEW_W - MARGIN - 180, bottom + 28, 22, 18);
    inkRect(ctx, VIEW_W - MARGIN - 180, bottom + 28, 22, 18, INK, 1);
    label(ctx, "CPU player", VIEW_W - MARGIN - 148, bottom + 44, 22, INK, "left", 600);
  }
}

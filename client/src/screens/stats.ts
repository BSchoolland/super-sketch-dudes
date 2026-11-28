import { VIEW_H, VIEW_W } from "../render/camera";
import { hatch, inkLine, inkRect, paperCard, PENCIL } from "../render/paper";
import type { MenuInput } from "../input/devices";
import { consumeTaps } from "../input/pointer";
import { sfx } from "../audio/audio";
import { api } from "../account";
import type { Actives, PlayerStats, Returned } from "../../../shared/stats";
import { backButton, bg, button, goTo, label, title, type Screen, INK } from "./ui";
import { RED } from "./character";

/** Signed-in players are solid ink; guests are pencil hatching, everywhere on the page. */
const SIGNED = "rgba(41,39,34,0.82)";
const MARGIN = 110, GAP = 40;
const TOP = { y: 150, h: 170 };
const MID = { y: 370, h: 330 };
const LOW = { y: 740, h: 210 };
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
    return null;
  }

  draw(ctx: CanvasRenderingContext2D): void {
    bg(ctx, this.t);
    title(ctx, "STATS", VIEW_W / 2, 95, 60);
    const s = this.stats;
    if (s) {
      const at = new Date(s.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
      label(ctx, `as of ${at} · days in ${s.timeZone.split("/").pop()!.replace(/_/g, " ")} time · a guest who signs in counts once · bots and staff left out`, VIEW_W / 2, 132, 22, PENCIL, "center", 600);
      this.drawTotals(ctx, s);
      this.drawDays(ctx, s);
      this.drawFunnel(ctx, s.week);
      this.drawReturns(ctx, s);
      this.drawCohorts(ctx, s);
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

  /** This week's players, how many drew, how many forged. */
  private drawFunnel(ctx: CanvasRenderingContext2D, a: Actives): void {
    const x0 = MARGIN + CHART_W + 70, w = VIEW_W - MARGIN - x0;
    label(ctx, "This week, of the players", x0, MID.y, 30, INK, "left", 900);
    const rows: [string, number, string][] = [
      ["played", a.active, ""],
      ["drew", a.drew, pct(a.drew, a.active)],
      ["forged", a.forged, pct(a.forged, a.active)],
    ];
    const barX = x0 + 120, barW = w - 120 - 160;
    rows.forEach(([name, v, share], i) => {
      const y = MID.y + 50 + i * 78;
      label(ctx, name, x0, y + 34, 28, INK, "left", 800);
      const bw = a.active ? (barW * v) / a.active : 0;
      ctx.fillStyle = i === 0 ? "rgba(41,39,34,0.12)" : SIGNED;
      ctx.fillRect(barX, y, bw, 48);
      inkRect(ctx, barX, y, bw, 48, INK, 1.2);
      label(ctx, share ? `${v} · ${share}` : String(v), barX + bw + 12, y + 34, 28, INK, "left", 900);
    });
    label(ctx, `${a.wasGuest} of ${a.accounts} signed-in players started as guests`, x0, MID.y + MID.h - 20, 22, PENCIL, "left", 600, w);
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
}

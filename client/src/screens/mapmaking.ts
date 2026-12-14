import { VIEW_H, VIEW_W } from "../render/camera";
import { INK, PENCIL } from "../render/paper";
import type { MenuInput } from "../input/devices";
import { consumeTaps } from "../input/pointer";
import { fingers } from "../input/fingers";
import { sfx } from "../audio/audio";
import { serverNow } from "../account";
import { myMadeMaps, refreshMadeMaps, thumbOf, type MapEntry } from "../mapgen/api";
import { bg, card, label, title, type Screen } from "./ui";
import { ButtonMenu, type Button } from "./buttons";
import { RED } from "./character";
import { etaWords, filled, PencilBar } from "./generation-progress";
import { contain } from "./maps";
import type { Nav } from "./nav";

const POLL_S = 2;
const ART = { w: 960, h: 600 };
const DESK = { button: { h: 110, size: 36 }, label: 34, below: 26, error: 24 };
const TOUCH = { button: { h: 140, size: 46 }, label: 50, below: 40, error: 34 };

/** How far along a map in line or being made is, from the server's estimate of when it'll be ready. */
function mapProgress(m: MapEntry): { label: string; done: number; below: string } {
  const now = serverNow();
  const left = m.readyAt ? etaWords(Math.max(0, (m.readyAt - now) / 1000)) : "";
  if (m.status === "queued") return { label: "waiting in line", done: 0, below: left };
  if (m.status === "judging") return { label: "being checked", done: 0.03, below: left };
  if (m.startedAt === null || m.readyAt === null) throw new Error(`map ${m.id} is being made with no startedAt or readyAt`);
  const x = Math.max(0, (now - m.startedAt) / (m.readyAt - m.startedAt));
  return { label: m.stage ?? "being made", done: 0.03 + 0.97 * filled(x), below: left };
}

/** The map generator at work on one map: its drawing and how far along it is; once it's made (or fails), the map's page in MAPS. */
export class MapMakingScreen implements Screen {
  t = 0;
  private menu = new ButtonMenu();
  private sincePoll = 0;
  private polling = false;
  private bar = new PencilBar();
  private readonly look = fingers() ? TOUCH : DESK;

  constructor(private nav: Nav, private id: string) {}

  enter(): void { void this.poll(); }

  private get map(): MapEntry | undefined { return myMadeMaps.maps?.find((m) => m.id === this.id); }

  private buttons(): Button[] {
    const { h, size } = this.look.button, w = 520;
    return [{ id: "back", x: (VIEW_W - w) / 2, y: VIEW_H - 40 - h, w, h, text: "GO TO MY MAPS", size }];
  }

  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    this.sincePoll += dt;
    if (!this.polling && this.sincePoll >= POLL_S) void this.poll();
    const map = this.map;
    // deleted meanwhile (another tab)
    if (!map && myMadeMaps.maps) return this.nav.maps();
    if (map && map.status !== "queued" && map.status !== "judging" && map.status !== "making") {
      if (map.status === "ready") sfx.menuConfirm();
      return this.nav.maps(map.id);
    }
    const pressed = this.menu.update(this.buttons(), m, consumeTaps());
    if (pressed === "back" || m.back) { sfx.menuBack(); return this.nav.maps(); }
    return null;
  }

  private async poll(): Promise<void> {
    this.polling = true;
    await refreshMadeMaps();
    this.polling = false;
    this.sincePoll = 0;
  }

  draw(ctx: CanvasRenderingContext2D, dt: number): void {
    bg(ctx, this.t);
    const map = this.map;
    const x = (VIEW_W - ART.w) / 2, y = 60;
    if (map) {
      card(ctx, x - 6, y - 6, ART.w + 12, ART.h + 12, INK, false);
      const img = thumbOf(map);
      if (img) contain(ctx, img, x, y, ART.w, ART.h);
      title(ctx, map.name, VIEW_W / 2, y + ART.h + 70, 56, INK, "center", ART.w);
      const p = mapProgress(map);
      const bw = 760, bh = 34, by = y + ART.h + 110;
      this.bar.draw(ctx, p.done, (VIEW_W - bw) / 2, by, bw, bh, dt);
      const dots = ".".repeat(1 + (Math.floor(this.t * 2) % 3));
      const { label: big, below: small } = this.look;
      label(ctx, `${p.label}${dots}`, VIEW_W / 2, by + bh + 16 + big, big, map.status === "queued" ? PENCIL : INK);
      if (p.below) label(ctx, p.below, VIEW_W / 2, by + bh + big * 1.47 + small * 1.6, small, PENCIL);
    } else label(ctx, "…", VIEW_W / 2, 400, 60, PENCIL);
    if (myMadeMaps.error) label(ctx, myMadeMaps.error, VIEW_W / 2, VIEW_H - 80 - this.look.button.h, this.look.error, RED);
    this.menu.draw(ctx, this.buttons());
  }
}

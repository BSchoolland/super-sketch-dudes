import { VIEW_H, VIEW_W } from "../render/camera";
import { inkLine, PENCIL } from "../render/paper";
import type { MenuInput } from "../input/devices";
import { consumeTaps } from "../input/pointer";
import { sfx } from "../audio/audio";
import { makerPage, type MakerOf } from "../account";
import { thumbOf } from "../mapgen/api";
import type { MakerPage } from "../../../shared/account";
import { backRect, bg, grow, label, small, title, type Screen, INK } from "./ui";
import { ButtonMenu, type Button } from "./buttons";
import { drawCharacterCell, preloadArt, PRELOAD_ROWS, RED } from "./character";
import { drawMapCard } from "./maps";
import type { Nav } from "./nav";
import { ScrollView, type Rect } from "./scroll";

type Kind = "characters" | "maps";
const KINDS: readonly Kind[] = ["characters", "maps"];
const KIND_W = 300, KIND_Y = 136, KIND_H = 80, TOP = 230, BOTTOM = VIEW_H - 180;
/** How each kind is laid out: `rowH` from one row's top to the next, `pad` above the first. */
const GRID = {
  characters: { cols: 6, w: 250, h: 250, gap: 50, rowH: 350, pad: 30 },
  maps: { cols: 4, w: 400, h: 310, gap: 40, rowH: 350, pad: 20 },
} as const;
const width = (k: Kind): number => GRID[k].cols * GRID[k].w + (GRID[k].cols - 1) * GRID[k].gap;
const left = (k: Kind): number => (VIEW_W - width(k)) / 2;
const scrollOf = (k: Kind): ScrollView => new ScrollView({ x: left(k), y: TOP, w: width(k), h: BOTTOM - TOP });

/** Everything one player shares: their characters and their maps, the newest first, each opening on its own page. */
export class MakerScreen implements Screen {
  t = 0;
  private menu = new ButtonMenu();
  private page: MakerPage | null = null;
  private problem = "";
  private kind: Kind;
  private scrolls: Record<Kind, ScrollView> = { characters: scrollOf("characters"), maps: scrollOf("maps") };
  /** The focus the scroll last followed: scrolling away from it leaves it be until it moves. */
  private followed = -1;

  /** `of`: the character or map whose maker this is; its kind is the one shown first. */
  constructor(private nav: Nav, private of: MakerOf, private back: () => Screen) {
    this.kind = of.kind === "map" ? "maps" : "characters";
  }

  enter(): void {
    if (this.page) return;
    makerPage(this.of).then(
      (page) => { this.page = page; },
      (error: unknown) => {
        console.error(`the maker of ${this.of.kind} ${this.of.id} didn't load`, error);
        this.problem = "that player's page didn't load";
      },
    );
  }

  private get count(): number { return this.page?.[this.kind].length ?? 0; }

  private cell(i: number): Rect {
    const g = GRID[this.kind];
    return { x: left(this.kind) + (i % g.cols) * (g.w + g.gap), y: g.pad + Math.floor(i / g.cols) * g.rowH, w: g.w, h: g.h };
  }

  private buttons(): Button[] {
    const b: Button[] = Array.from({ length: this.count }, (_, i) => this.scrolls[this.kind].button(`c${i}`, this.cell(i)));
    if (this.page?.characters.length && this.page.maps.length) {
      KINDS.forEach((k, i) => b.push({ id: k, x: VIEW_W / 2 + (i - 1) * KIND_W, y: KIND_Y, w: KIND_W, h: KIND_H, text: k.toUpperCase(), custom: true }));
    }
    b.push(small() ? { id: "back", ...backRect(), text: "BACK", size: 40 } : { id: "back", x: 40, y: VIEW_H - 130, w: 240, h: 90, text: "BACK", size: 40 });
    return b;
  }

  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    const buttons = this.buttons(), g = GRID[this.kind], scroll = this.scrolls[this.kind];
    const pressed = this.menu.update(buttons, this.menu.grid(m, g.cols, this.count, buttons.length), consumeTaps());
    scroll.tick(dt, g.pad + Math.ceil(this.count / g.cols) * g.rowH);
    if (pressed === "back" || m.back) { sfx.menuBack(); return this.back(); }
    const kind = KINDS.find((k) => k === pressed);
    if (kind) { this.kind = kind; this.menu.focus = this.count + KINDS.indexOf(kind); return null; }
    if (this.page && pressed?.startsWith("c")) {
      const i = Number(pressed.slice(1));
      // BACK from it finds the list where it was
      this.followed = i;
      return this.kind === "characters"
        ? this.nav.community({ character: this.page.characters[i], back: () => this })
        : this.nav.maps(undefined, { map: this.page.maps[i], back: () => this });
    }
    const f = this.menu.focus;
    if (f !== this.followed || m.up || m.down || m.left || m.right) {
      this.followed = f;
      if (f < this.count) { const c = this.cell(f); scroll.reveal(c.y - g.pad, c.y - g.pad + g.rowH); }
    }
    return null;
  }

  draw(ctx: CanvasRenderingContext2D): void {
    bg(ctx, this.t);
    const buttons = this.buttons(), focus = this.menu.focus;
    if (this.page) title(ctx, this.page.name, VIEW_W / 2, 104, 76, INK, "center", VIEW_W - 200);
    else label(ctx, this.problem || "…", VIEW_W / 2, 500, this.problem ? grow(32, 13) : 60, this.problem ? RED : PENCIL);
    this.scrolls[this.kind].draw(ctx, () => { if (this.kind === "characters") this.drawCharacters(ctx, focus); else this.drawMaps(ctx, focus); });
    for (const b of buttons) {
      if (!KINDS.some((k) => k === b.id)) continue;
      const on = b.id === this.kind, focused = buttons[focus] === b;
      title(ctx, b.text, b.x + b.w / 2, b.y + b.h / 2 + 14, grow(on ? 40 : 34, 13), on || focused ? INK : PENCIL);
      if (on || focused) inkLine(ctx, b.x + 36, b.y + b.h - 6, b.x + b.w - 36, b.y + b.h - 9, INK, on ? 4 : 2.4);
    }
    this.menu.draw(ctx, buttons);
  }

  private drawCharacters(ctx: CanvasRenderingContext2D, focus: number): void {
    const scroll = this.scrolls.characters, { pad, rowH, w } = GRID.characters;
    this.page?.characters.forEach((c, i) => {
      const r = this.cell(i), top = r.y - pad;
      if (scroll.shows(top, rowH)) drawCharacterCell(ctx, { ...c, status: "ready", stage: "", error: null }, r.x, scroll.at(r.y), w, this.t + i * 0.2, i === focus);
      else if (scroll.shows(top - PRELOAD_ROWS * rowH, (PRELOAD_ROWS + 1) * rowH)) preloadArt({ ...c, status: "ready" });
    });
  }

  private drawMaps(ctx: CanvasRenderingContext2D, focus: number): void {
    const scroll = this.scrolls.maps;
    this.page?.maps.forEach((m, i) => {
      const r = this.cell(i);
      if (scroll.shows(r.y, r.h)) drawMapCard(ctx, { name: m.name, img: thumbOf(m) }, { ...r, y: scroll.at(r.y) }, i === focus);
    });
  }
}

import { VIEW_W } from "../render/camera";
import { PENCIL } from "../render/paper";
import type { MenuInput } from "../input/devices";
import { consumeTaps } from "../input/pointer";
import { setMusicVolume, setVolume, sfx } from "../audio/audio";
import { setMemeSounds } from "../audio/fighter-sounds";
import { bg, card, grow, hint, keyHint, label, small, backButton, goTo, type Screen, INK, MAYHEM, settings, saveSettings } from "./ui";
import { account, nameStanding, playingAsGuest } from "../account";
import type { NameRequest } from "../../../shared/account";
import { RED } from "./character";
import { crazyGames } from "../crazygames";
import { ButtonMenu, type Button } from "./buttons";
import { drawTabs, otherTabButton, type Tabs } from "./tabs";
import { ControlsPage } from "./controls";
import { RenameScreen } from "./rename";
import { StatsScreen } from "./stats";
import { myLibrary } from "../fighters";

type SettingsTab = "general" | "controls";
const TABS: Tabs<SettingsTab> = { left: { id: "general", text: "GENERAL" }, right: { id: "controls", text: "CONTROLS" } };

/** `about`: a line under the rows saying what the focused one does. */
interface Row { id: string; name: string; get: () => string; step: (d: -1 | 1) => void; about?: () => string }
const WIDE = { x: VIEW_W / 2 - 400, w: 800, h: 80, top: 220, gap: 100 };
/** On a small screen the rows are taller (a finger steps them by tapping either side of the value). */
const rowLayout = (): typeof WIDE => (small() ? { ...WIDE, h: 104, top: 190, gap: 120 } : WIDE);
/** The centre of a row's ◀ value ▶. */
const VALUE_X = WIDE.x + WIDE.w - 150;
/** CHANGE NAME and SIGN OUT, side by side under who is signed in. */
const accountLayout = (rows: number): { w: number; h: number; y: number; gap: number; size: number } => {
  // under the rows and the focused row's note
  const y = rowLayout().top + rows * rowLayout().gap + 120;
  return small() ? { w: 340, h: 110, y, gap: 40, size: 38 } : { w: 340, h: 80, y, gap: 40, size: 32 };
};

const clamp01 = (v: number): number => Math.max(0, Math.min(1, Math.round(v * 10) / 10));

export class SettingsScreen implements Screen {
  t = 0;
  private tab: SettingsTab = "general";
  private menu = new ButtonMenu();
  private controls = new ControlsPage();
  private rows: Row[] = [
    { id: "sound", name: "SOUND VOLUME", get: () => `${Math.round(settings.volume * 100)}%`, step: (d) => { settings.volume = clamp01(settings.volume + d * 0.1); setVolume(settings.volume); } },
    { id: "music", name: "MUSIC VOLUME", get: () => `${Math.round(settings.music * 100)}%`, step: (d) => { settings.music = clamp01(settings.music + d * 0.1); setMusicVolume(settings.music); } },
    { id: "meme", name: "MEME SOUNDS", get: () => (settings.memeSounds ? "ON" : "OFF"), step: () => { settings.memeSounds = !settings.memeSounds; setMemeSounds(settings.memeSounds); } },
    { id: "mayhem", name: "MENU MAYHEM", get: () => MAYHEM[settings.mayhem].name, step: (d) => { settings.mayhem = Math.max(0, Math.min(MAYHEM.length - 1, settings.mayhem + d)); } },
    {
      id: "stages", name: "EXTRA STAGES", get: () => (settings.extraStages ? "ON" : "OFF"), step: () => { settings.extraStages = !settings.extraStages; },
      about: () => `${settings.extraStages ? "Four painted stages in the stage list" : "ON adds four painted stages"}: Stadium, Forest, Cliffs, Final Draft`,
    },
  ];
  /** The name they asked for, while it's being checked or for a day after it was refused. */
  private nameRequest: NameRequest | null = null;
  constructor(private onBack: () => Screen, private onSignOut: () => Screen) {
    this.checkName();
  }

  private checkName(): void {
    if (account.player && !playingAsGuest()) nameStanding().then((st) => { this.nameRequest = st.request; }, (error: unknown) => console.error("checking on a name failed", error));
  }

  private buttons(): Button[] {
    const ROW = rowLayout(), ACCOUNT = accountLayout(this.rows.length);
    const b: Button[] = this.rows.map((r, i) => ({
      id: r.id, x: ROW.x, y: ROW.top + i * ROW.gap, w: ROW.w, h: ROW.h, text: r.name, custom: true, stepAt: VALUE_X,
      step: (d) => { r.step(d); saveSettings(); },
    }));
    // a guest signing out would lose everything they made; inside CrazyGames the name and the account are CrazyGames'
    if (!playingAsGuest() && !crazyGames) b.push(
      { id: "name", x: VIEW_W / 2 - ACCOUNT.w - ACCOUNT.gap / 2, y: ACCOUNT.y, w: ACCOUNT.w, h: ACCOUNT.h, text: "CHANGE NAME", size: ACCOUNT.size },
      { id: "signout", x: VIEW_W / 2 + ACCOUNT.gap / 2, y: ACCOUNT.y, w: ACCOUNT.w, h: ACCOUNT.h, text: "SIGN OUT", size: ACCOUNT.size },
    );
    if (myLibrary.standing?.kind === "staff") b.push({ id: "stats", x: VIEW_W / 2 - ACCOUNT.w / 2, y: ACCOUNT.y + ACCOUNT.h + ACCOUNT.gap, w: ACCOUNT.w, h: ACCOUNT.h, text: "STATS (STAFF)", size: ACCOUNT.size });
    b.push(otherTabButton(TABS, this.tab));
    return b;
  }

  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    const taps = consumeTaps();
    if (this.tab === "controls") {
      const done = this.controls.update(m, taps, otherTabButton(TABS, this.tab));
      if (done === "tab") { sfx.menuConfirm(); this.tab = "general"; this.menu.focus = 0; }
      if (done === "back") { sfx.menuBack(); return this.onBack(); }
      return null;
    }
    const pressed = this.menu.update(this.buttons(), m, taps);
    if (pressed === "tab") { sfx.menuConfirm(); this.tab = "controls"; this.controls.show(taps.length ? null : m.from); }
    if (pressed === "name") return new RenameScreen(() => { this.checkName(); return this; });
    if (pressed === "signout") { sfx.menuBack(); return this.onSignOut(); }
    if (pressed === "stats") { sfx.menuConfirm(); return new StatsScreen(() => this); }
    if (m.back) { sfx.menuBack(); return this.onBack(); }
    return null;
  }

  draw(ctx: CanvasRenderingContext2D): void {
    bg(ctx, this.t);
    const tab = otherTabButton(TABS, this.tab);
    if (this.tab === "controls") {
      drawTabs(ctx, TABS, this.tab, this.controls.tabFocused(tab));
      this.controls.draw(ctx, tab);
    } else {
      const buttons = this.buttons();
      const focused = this.menu.focused(buttons);
      drawTabs(ctx, TABS, this.tab, focused?.id === "tab");
      const ROW = rowLayout(), ACCOUNT = accountLayout(this.rows.length), size = grow(30, 13);
      this.rows.forEach((r, i) => {
        const y = ROW.top + i * ROW.gap, base = y + ROW.h / 2 + 12 + (size - 30) * 0.36;
        card(ctx, ROW.x, y, ROW.w, ROW.h, INK, focused?.id === r.id);
        label(ctx, r.name, ROW.x + 30, base, size, INK, "left", 900);
        label(ctx, `◀   ${r.get()}   ▶`, VALUE_X, base, size, INK, "center", 900);
      });
      const about = this.rows.find((r) => r.id === focused?.id)?.about?.();
      if (about) label(ctx, about, VIEW_W / 2, ROW.top + this.rows.length * ROW.gap + 26, grow(26, 12), INK, "center", 700, small() ? VIEW_W - 200 : undefined);
      if (account.player && !playingAsGuest()) {
        const asked = this.nameRequest, refused = asked?.status === "refused";
        const line = `signed in as ${account.player.name}${asked ? (refused ? ` · "${asked.name}" wasn't allowed` : ` · "${asked.name}" being checked`) : ""}`;
        label(ctx, line, VIEW_W / 2, ACCOUNT.y - 24, grow(26, 12), refused ? RED : PENCIL, "center", 600);
      }
      this.menu.draw(ctx, buttons);
    }
    if (backButton(ctx) && !this.controls.busy) { sfx.menuBack(); goTo(this.onBack()); }
    if (this.tab === "controls") hint(ctx, this.controls.hint);
    else keyHint(ctx, "click, or arrows: up/down to pick, left/right to change · Esc: back");
  }
}

import { VIEW_H, VIEW_W } from "../render/camera";
import { PENCIL } from "../render/paper";
import type { MenuInput } from "../input/devices";
import { consumeTaps } from "../input/pointer";
import { fighterLoad } from "../gen";
import { mapLoad } from "../mapforge/load";
import { bg, grow, label, title, type Screen } from "./ui";
import { ButtonMenu, type Button } from "./buttons";
import { RED } from "./character";

const BACK: Button = { id: "back", x: VIEW_W / 2 - 170, y: VIEW_H / 2 + 120, w: 340, h: 96, text: "BACK", size: 40 };

/** Waits for every fighter bundle in the match, and a player's map it's on, then starts it. One that fails stops here, loudly. */
export class LoadingScreen implements Screen {
  t = 0;
  private menu = new ButtonMenu();

  constructor(private bundles: string[], private start: () => Screen, private back: () => Screen, private map?: { stage: string; bundle: string }) {}

  private loads(): { state: string; error: string; what: string }[] {
    const fighters = this.bundles.map((u) => ({ ...fighterLoad(u), what: "A FIGHTER DIDN'T LOAD" }));
    return this.map ? [...fighters, { ...mapLoad(this.map.stage, this.map.bundle), what: "THE MAP DIDN'T LOAD" }] : fighters;
  }

  update(dt: number, m: MenuInput): Screen | null {
    this.t += dt;
    const loads = this.loads();
    const failed = loads.find((l) => l.state === "failed");
    if (failed) {
      if (this.menu.update([BACK], m, consumeTaps()) || m.back) return this.back();
      return null;
    }
    if (loads.every((l) => l.state === "ready")) return this.start();
    if (m.back) return this.back();
    return null;
  }

  draw(ctx: CanvasRenderingContext2D): void {
    bg(ctx, this.t);
    const failed = this.loads().find((l) => l.state === "failed");
    if (failed) {
      title(ctx, failed.what, VIEW_W / 2, VIEW_H / 2 - 40, 72, RED);
      label(ctx, failed.error, VIEW_W / 2, VIEW_H / 2 + 30, grow(26, 12), RED, "center", 700, VIEW_W - 120);
      this.menu.draw(ctx, [BACK]);
      return;
    }
    label(ctx, `loading ${".".repeat(1 + (Math.floor(this.t * 3) % 3))}`, VIEW_W / 2, VIEW_H / 2, 48, PENCIL);
  }
}

/** Waits on some work the next screen needs (a guest's session), then goes on; a failure goes to `failed` with why. */
export class WaitScreen implements Screen {
  t = 0;
  private outcome: { error: string } | null = null;

  constructor(work: Promise<void>, private done: () => Screen, private failed: (error: string) => Screen) {
    work.then(
      () => { this.outcome = { error: "" }; },
      (error: unknown) => { console.error(error); this.outcome = { error: error instanceof Error ? error.message : String(error) }; },
    );
  }

  update(dt: number): Screen | null {
    this.t += dt;
    if (!this.outcome) return null;
    return this.outcome.error ? this.failed(this.outcome.error) : this.done();
  }

  draw(ctx: CanvasRenderingContext2D): void {
    bg(ctx, this.t);
    label(ctx, `loading ${".".repeat(1 + (Math.floor(this.t * 3) % 3))}`, VIEW_W / 2, VIEW_H / 2, 48, PENCIL);
  }
}

import { B } from "../../shared/input";
import { DEFAULT_TIER } from "../../shared/cpu-skill";
import { currentMove } from "../../shared/fighter";
import { roster } from "../../shared/fighters/index";
import { knockback } from "../../shared/hits";
import { spawnFor } from "../../shared/sim";
import { stages } from "../../shared/stages/index";
import { PracticeKey } from "./input/practicekey";
import type { LocalMatch } from "./match";
import type { Renderer } from "./render/render";
import { INK, label } from "./screens/ui";

/** Practice over a local match: player 1 against a dummy, and the helpers held with the taunt key or picked in the pause menu. */
export class Practice {
  private dummyToggled = false;
  constructor(private match: LocalMatch, private renderer: Renderer) {
    match.practiceKey = new PracticeKey();
    match.state.fighters.forEach((f) => (f.stocks = 99));
    if (match.sources[1]) this.setDummy(0);
    renderer.showHitboxes = true;
    this.reset();
  }

  /** Reads the helper keys: reset with taunt+shield, the dummy fights back with taunt+special, its percent with taunt+up/down. */
  update(): void {
    const inp = this.match.lastInputs[0], dummy = this.match.state.fighters[1];
    const taunt = !!(inp.b & B.TAUNT), shield = !!(inp.b & B.SHIELD), special = !!(inp.b & B.SPECIAL);
    if (taunt && shield) this.reset();
    if (dummy && taunt && !shield) {
      if (inp.y <= -60) dummy.percent = Math.min(999, dummy.percent + 1);
      if (inp.y >= 60) dummy.percent = Math.max(0, dummy.percent - 1);
    }
    if (dummy && taunt && special && !this.dummyToggled) this.toggleDummy();
    this.dummyToggled = taunt && special;
  }

  /** The helpers as pause menu items, for touch, which has no helper key. */
  pauseItems(): { text: string; act: () => null }[] {
    return [
      { text: "RESET POSITIONS", act: () => { this.reset(); this.match.paused = false; return null; } },
      { text: this.match.sources[1].cpu ? "DUMMY: FIGHTS BACK" : "DUMMY: STANDS STILL", act: () => { this.toggleDummy(); return null; } },
    ];
  }

  private toggleDummy(): void { this.setDummy(this.match.sources[1].cpu ? 0 : DEFAULT_TIER); }
  private setDummy(tier: number): void {
    this.match.sources[1].cpu = tier;
    this.match.state.fighters[1].cpu = tier;
    this.renderer.names[1] = tier ? "CPU" : "DUMMY";
  }

  private reset(): void {
    const st = this.match.state;
    // where the match started them: in the air over their spawns, landing on the next tick
    st.fighters.forEach((f, i) => { const sp = spawnFor(stages[st.stage], i); f.percent = 0; f.x = sp.x; f.y = sp.y; f.vx = 0; f.vy = 0; f.action = "air"; f.frame = 0; f.grounded = false; f.platform = -1; f.hitlag = 0; f.pending = null; f.hitstun = 0; f.move = null; f.ledge = -1; f.grabbing = -1; f.grabbedBy = -1; f.facing = sp.facing; });
    st.projectiles = [];
  }

  drawOverlay(ctx: CanvasRenderingContext2D): void {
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
}

import { B, EMPTY_INPUT, type InputFrame } from "../../../shared/input";
import { PAD_BUTTONS, PAD_DEFAULT, PAD_INDEX, bindingsOf, padBindings, type PadAction } from "./bindings";
import { endTouchTick, stopTouch, touchFrame, touchInUse } from "./touch";
import { aboutOpen } from "../about";

export type DeviceId = "kb1" | "kb2" | `pad${number}`;

const keys = new Set<string>();
const pressedThisFrame = new Set<string>();
// input frame each key went down on: the smash key reaches the sim as a short right-stick flick
let inputFrame = 0;
const pressedAt = new Map<string, number>();
const typedThisFrame: string[] = [];
let anyPress = false;
// mouse buttons are keys named Mouse<button>; menus and join prompts leave them alone (`menu: true`)
const isMouse = (code: string) => code.startsWith("Mouse");

/** Listens to the keyboard and the mouse buttons (page.ts). */
export function startKeys(): void {
  window.addEventListener("keydown", (e) => {
    if (e.repeat) return;
    // text fields own their keystrokes; the page does while the about sections are open
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || aboutOpen()) return;
    stopTouch();
    keys.add(e.code);
    pressedThisFrame.add(e.code);
    pressedAt.set(e.code, inputFrame);
    if (/^[a-z0-9]$/i.test(e.key)) typedThisFrame.push(e.key.toUpperCase());
    if (e.key === "Backspace") typedThisFrame.push("\b");
    if (e.key === "Enter") typedThisFrame.push("\n");
    anyPress = true;
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab", "Slash"].includes(e.code)) e.preventDefault();
  });
  window.addEventListener("keyup", (e) => keys.delete(e.code));
  window.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse") return; stopTouch(); keys.add(`Mouse${e.button}`); pressedThisFrame.add(`Mouse${e.button}`); });
  window.addEventListener("pointerup", (e) => { if (e.pointerType === "mouse") keys.delete(`Mouse${e.button}`); });
  window.addEventListener("pointercancel", (e) => { if (e.pointerType === "mouse") keys.delete(`Mouse${e.button}`); });
  window.addEventListener("contextmenu", (e) => { if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) e.preventDefault(); });
  window.addEventListener("blur", () => keys.clear());
}

/** Each keyboard's last horizontal direction: where a smash with no direction held goes. */
const lastX = new Map<DeviceId, 1 | -1>();

// the menus read every pad each tick too, so they keep their own last frame and never eat a fighter's flick
const PAD_BIT: Record<PadAction, number> = { jump: B.JUMP, attack: B.ATTACK, special: B.SPECIAL, shield: B.SHIELD };

const padPrev = new Map<string, { ax: number; ay: number; cx: number; cy: number; jumpFlick: number; cFlick: number }>();

function padState(index: number, menu: boolean) {
  const gp = navigator.getGamepads?.()[index];
  if (!gp) return null;
  const key = `${index}${menu ? ":menu" : ""}`;
  let prev = padPrev.get(key);
  if (!prev) { prev = { ax: 0, ay: 0, cx: 0, cy: 0, jumpFlick: 0, cFlick: 0 }; padPrev.set(key, prev); }
  return { gp, prev };
}

function dz(v: number, dead = 0.18): number {
  const a = Math.abs(v);
  if (a < dead) return 0;
  const t = (a - dead) / (1 - dead);
  return Math.sign(v) * Math.min(1, t);
}
const q = (v: number): number => Math.round(v * 100);

/**
 * Reads a device into a sim input frame. Call once per sim frame. `menu`: for menu navigation, so no mouse buttons
 * and no touch controls. Keyboard 1 is the touch controls while the player is on the touchscreen.
 */
export function readDevice(dev: DeviceId, opts: { tapJump: boolean; menu?: boolean } = { tapJump: true }): InputFrame {
  if (dev === "kb1" && !opts.menu && touchInUse()) return touchFrame();
  if (dev === "kb1" || dev === "kb2") {
    const b = bindingsOf(dev);
    // a tap that started and ended between two frames still counts for one frame
    const down = (list: string[]) => list.some((k) => (!opts.menu || !isMouse(k)) && (keys.has(k) || pressedThisFrame.has(k)));
    const x = (down(b.right) ? 100 : 0) - (down(b.left) ? 100 : 0);
    const y = (down(b.down) ? 100 : 0) - (down(b.up) ? 100 : 0);
    if (x) lastX.set(dev, Math.sign(x) as 1 | -1);
    // smash: the first 2 frames of a press flick the right stick the way you're aiming; held, it holds attack
    // so the smash charges like a held attack
    const smashing = down(b.smash);
    const flick = b.smash.some((k) => inputFrame - (pressedAt.get(k) ?? -10) <= 1 && (keys.has(k) || pressedThisFrame.has(k)));
    const cx = flick ? (y && !x ? 0 : (x || (lastX.get(dev) ?? 1) * 100)) : 0;
    const cy = flick ? y : 0;
    let bits = B.DIGITAL;
    if (down(b.jump)) bits |= B.JUMP;
    if (down(b.attack) || smashing) bits |= B.ATTACK;
    if (down(b.special)) bits |= B.SPECIAL;
    if (down(b.shield)) bits |= B.SHIELD;
    if (down(b.taunt)) bits |= B.TAUNT;
    if (down(b.pause)) bits |= B.PAUSE;
    return { x, y, cx, cy, b: bits };
  }
  const idx = Number(dev.slice(3));
  const s = padState(idx, !!opts.menu);
  if (!s) return { ...EMPTY_INPUT };
  const { gp, prev } = s;
  const btn = (i: number) => !!gp.buttons[i]?.pressed || (gp.buttons[i]?.value ?? 0) > 0.5;
  let ax = dz(gp.axes[0] ?? 0), ay = dz(gp.axes[1] ?? 0);
  const cx = dz(gp.axes[2] ?? 0, 0.3), cy = dz(gp.axes[3] ?? 0, 0.3);
  if (btn(14)) ax = -1; if (btn(15)) ax = 1; if (btn(12)) ay = -1; if (btn(13)) ay = 1;
  let bits = 0;
  // the menus keep the standard buttons, so A confirms and B goes back whatever a player rebound
  const bound = opts.menu ? PAD_DEFAULT : padBindings();
  for (const b of PAD_BUTTONS) if (btn(PAD_INDEX[b])) bits |= PAD_BIT[bound[b]];
  if (btn(8)) bits |= B.TAUNT;
  if (btn(9)) bits |= B.PAUSE;
  if (bits || ax || ay || cx || cy) stopTouch();
  // tap jump: a stick flick up counts as a jump press for 2 frames and holds while the stick stays up
  if (opts.tapJump) {
    if (ay < -0.7 && prev.ay >= -0.4) prev.jumpFlick = 2;
    if (prev.jumpFlick > 0 || (ay < -0.7 && prev.jumpFlick === 0 && prev.ay < -0.7)) bits |= B.JUMP;
    if (prev.jumpFlick > 0) prev.jumpFlick--;
  }
  // c-stick is a pulse: only the first 2 frames of a flick reach the sim
  const cmag = Math.max(Math.abs(cx), Math.abs(cy));
  const pmag = Math.max(Math.abs(prev.cx), Math.abs(prev.cy));
  if (cmag >= 0.7 && pmag < 0.5) prev.cFlick = 2;
  const sendC = prev.cFlick > 0;
  if (prev.cFlick > 0) prev.cFlick--;
  prev.ax = ax; prev.ay = ay; prev.cx = cx; prev.cy = cy;
  return { x: q(ax), y: q(ay), cx: sendC ? q(cx) : 0, cy: sendC ? q(cy) : 0, b: bits };
}

/**
 * A player's input in a match. Keyboard 1's player also plays with every pad no other player in the match holds,
 * so a fight started with the mouse still answers the controller in hand.
 */
export function readPlayer(dev: DeviceId, held: (DeviceId | null)[], opts: { tapJump: boolean }): InputFrame {
  let frame = readDevice(dev, opts);
  if (dev !== "kb1") return frame;
  // every pad is read each frame (its flicks are edges), and the first one in use plays when the keyboard is idle
  for (const i of connectedPads()) {
    const pad: DeviceId = `pad${i}`;
    if (held.includes(pad)) continue;
    const p = readDevice(pad, opts);
    if (idle(frame)) frame = p;
  }
  return frame;
}
const idle = (f: InputFrame): boolean => !f.x && !f.y && !f.cx && !f.cy && !(f.b & ~B.DIGITAL);

/** Menu navigation: edge-triggered directions and confirm/back from every device at once. */
export interface MenuInput { up: boolean; down: boolean; left: boolean; right: boolean; confirm: boolean; back: boolean; start: boolean; any: boolean; from: DeviceId | null }
const menuPrev = new Map<string, InputFrame>();
export function readMenu(devices: DeviceId[]): MenuInput {
  const m: MenuInput = { up: false, down: false, left: false, right: false, confirm: false, back: false, start: false, any: false, from: null };
  for (const d of devices) {
    const now = readDevice(d, { tapJump: false, menu: true });
    const prev = menuPrev.get(d) ?? EMPTY_INPUT;
    const edge = (bit: number) => (now.b & bit) && !(prev.b & bit);
    const dir = (v: number, pv: number, sgn: number) => sgn * v >= 60 && sgn * pv < 60;
    let hit = false;
    if (dir(now.y, prev.y, -1)) { m.up = true; hit = true; }
    if (dir(now.y, prev.y, 1)) { m.down = true; hit = true; }
    if (dir(now.x, prev.x, -1)) { m.left = true; hit = true; }
    if (dir(now.x, prev.x, 1)) { m.right = true; hit = true; }
    if (edge(B.ATTACK) || edge(B.JUMP)) { m.confirm = true; hit = true; }
    if (d.startsWith("pad")) {
      if (edge(B.SPECIAL)) { m.back = true; hit = true; }
      if (edge(B.PAUSE)) { m.start = true; hit = true; }
    }
    if (hit) { m.any = true; m.from = d; }
    // any other button (shield, taunt...) is still a press, for "press anything"
    else if (now.b & ~prev.b & ~B.DIGITAL) { m.any = true; m.from ??= d; }
    menuPrev.set(d, now);
  }
  // universal keyboard menu keys, whatever the fighter bindings say
  if (pressedThisFrame.has("Enter") || pressedThisFrame.has("NumpadEnter")) { m.confirm = true; m.start = true; m.any = true; m.from ??= "kb1"; }
  if (pressedThisFrame.has("Escape") || pressedThisFrame.has("Backspace")) { m.back = true; m.any = true; m.from ??= "kb1"; }
  if (anyPress) m.any = true;
  return m;
}

export function consumeTypedChars(): string[] {
  return typedThisFrame.splice(0);
}

/** Whether a key or mouse button (Mouse<button>) is down. */
export function keyHeld(code: string): boolean {
  return keys.has(code);
}

/** The first key or mouse button pressed this frame, for binding screens. */
export function takeKeyPress(): string | null {
  const [first] = pressedThisFrame;
  return first ?? null;
}

export function endInputFrame(): void {
  endTouchTick();
  inputFrame++;
  pressedThisFrame.clear();
  typedThisFrame.length = 0;
  anyPress = false;
}

/** The rebindable buttons down on any pad, as a bit per PAD_BUTTONS index. */
export function padButtonsDown(): number {
  let mask = 0;
  for (const gp of navigator.getGamepads?.() ?? []) {
    if (!gp) continue;
    PAD_BUTTONS.forEach((b, i) => { const x = gp.buttons[PAD_INDEX[b]]; if (x?.pressed || (x?.value ?? 0) > 0.5) mask |= 1 << i; });
  }
  return mask;
}

export function connectedPads(): number[] {
  const pads = navigator.getGamepads?.() ?? [];
  const out: number[] = [];
  for (let i = 0; i < pads.length; i++) if (pads[i]) out.push(i);
  return out;
}

export function rumble(dev: DeviceId, strong: number, weak: number, ms: number): void {
  if (!dev.startsWith("pad")) return;
  const gp = navigator.getGamepads?.()[Number(dev.slice(3))];
  const act = (gp as any)?.vibrationActuator;
  if (act?.playEffect) act.playEffect("dual-rumble", { duration: ms, strongMagnitude: strong, weakMagnitude: weak }).catch(() => {});
}

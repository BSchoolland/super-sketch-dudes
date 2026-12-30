import { C } from "./config";
import { cosDeg, sinDeg } from "./fixed";
import { currentMove, defOf, grabLedge, hitWall, land, pull, setAction } from "./fighter";
import { fx } from "./fx";
import { scripted } from "./stage-script";
import { FLOOR_GRADE, gradeAt, steep, topAt, walkRun } from "./ground";
import type { InputFrame } from "./input";
import { STICK_RUN } from "./input";
import type { Fighter, Platform, Projectile, Stage, State } from "./types";

export function platformOffset(state: Pick<State, "platOffsets">, i: number): { dx: number; dy: number } {
  return state.platOffsets[i] ?? { dx: 0, dy: 0 };
}

/** Where a platform's motion has carried it on `frame`, relative to its rest position. */
export function platformMotion(p: Platform, frame: number): { dx: number; dy: number } {
  const m = p.motion;
  if (!m) return { dx: 0, dy: 0 };
  const a = ((frame + m.phase) * 360) / m.period;
  if (m.kind === "orbit") return { dx: m.cx + cosDeg(a) * m.rx - (p.x1 + p.x2) / 2, dy: m.cy + sinDeg(a) * m.ry - p.y };
  const s = (1 - cosDeg(a)) / 2;
  return { dx: m.dx * s + 0, dy: m.dy * s + 0 };
}

/**
 * Whether a floor drops away from its rider is judged over two halves of the last SINK_WINDOW frames, not frame to
 * frame: whole-degree motion moves a platform in uneven steps that one frame would mistake for a lurch.
 */
const SINK_WINDOW = 12, SINK_SLACK = 3;

export function updatePlatforms(state: State, stage: Stage): void {
  for (let i = 0; i < stage.platforms.length; i++) {
    const p = stage.platforms[i];
    const prev = state.platOffsets[i] ?? { dx: 0, dy: 0 };
    const script = stage.script;
    const placed = script?.place ? scripted(state, "place", null, () => script.place!(state, stage, i)) : null;
    const { dx, dy } = placed ?? platformMotion(p, state.frame);
    if (placed?.off) {
      state.platOffsets[i] = { dx, dy, off: true };
      // whoever stood on it or hung from it falls
      for (const f of state.fighters) {
        if (f.grounded && f.platform === i) fallOff(f);
        if (f.ledge >= 0 && stage.ledges[f.ledge].platform === i) { f.ledge = -1; f.ledgeCooldown = C.LEDGE_COOLDOWN; fallOff(f); }
      }
      continue;
    }
    const drop = dy - prev.dy;
    // a new list each frame: a snapshot taken for rollback holds the old one
    const sank = [...(prev.sank ?? [prev.dy]), dy].slice(-SINK_WINDOW - 1);
    state.platOffsets[i] = { dx, dy, sank };
    // over the last half window, and the half before it
    // (one with less history than that is taken to have kept its average speed so far before it)
    const half = SINK_WINDOW / 2, v0 = (sank[sank.length - 1] - sank[0]) / (sank.length - 1);
    const at = (k: number) => { const j = sank.length - 1 - SINK_WINDOW + k; return j >= 0 ? sank[j] : sank[0] + j * v0; };
    const recent = at(SINK_WINDOW) - at(half), before = at(half) - at(0);
    const lift = (o: { x: number; y: number }): void => {
      if (o.x < p.x1 + dx || o.x > p.x2 + dx) return;
      const was = topAt(p, o.x - prev.dx) + prev.dy, now = topAt(p, o.x - dx) + dy;
      if (now < was && o.y <= was + 0.01 && o.y > now) o.y = now;
    };
    for (const f of state.fighters) {
      if (f.grounded && f.platform === i) {
        // a floor dropping away faster than its rider can fall (speeding up past gravity, or sinking past their
        // fall speed) leaves them in the air, going the way it was
        const g = pull(defOf(f), stage);
        // its speeding up, against what gravity gives the rider over the same half window
        const speedingUp = (recent - before) / 2, gravityGives = (g.gravity * half * (half + 1)) / 2;
        if (drop > 0 && (speedingUp > gravityGives + SINK_SLACK || recent > g.fallSpeed * half + SINK_SLACK)) {
          f.x += dx - prev.dx;
          fallOff(f);
          f.vx += dx - prev.dx;
          f.vy = Math.min(Math.max(0, recent) / half, g.fallSpeed);
          continue;
        }
        // carry riders
        f.x += dx - prev.dx; f.y += dy - prev.dy;
        continue;
      }
      // a top that rose past the feet of someone in the air above it lifts them to it, so landing (which looks from
      // where the top is now) still catches them
      if (f.grounded || f.ledge >= 0 || f.action === "dead" || f.action === "respawn" || prev.off) continue;
      lift(f);
    }
    if (!prev.off) for (const shot of state.projectiles) if (shot.data.bounce && !shot.dead) lift(shot);
  }
}

/** Off the ground with nothing under it: a move in progress carries on in the air, anything else is just falling. */
function fallOff(f: Fighter): void {
  f.grounded = false;
  f.platform = -1;
  f.jumpsLeft = defOf(f).stats.jumps - 1;
  if (f.action !== "attack" && f.action !== "hitstun" && f.action !== "tumble") setAction(f, "air");
}

/** A scripted stage has taken platform `i` away. */
export const platformOff = (state: Pick<State, "platOffsets">, i: number): boolean => !!state.platOffsets[i]?.off;

function platTop(state: State, stage: Stage, i: number): { x1: number; x2: number; y: number; p: Platform } {
  const p = stage.platforms[i];
  const o = platformOffset(state, i);
  return { x1: p.x1 + o.dx, x2: p.x2 + o.dx, y: p.y + o.dy, p };
}

/** The height of platform `i`'s top at `x`, where its motion has it now. */
export function groundY(state: Pick<State, "platOffsets">, stage: Stage, i: number, x: number): number {
  const o = platformOffset(state, i);
  return topAt(stage.platforms[i], x - o.dx) + o.dy;
}

/** dy/dx of platform `i`'s top at `x`, on the `dir` side of a bend. */
export function groundGrade(state: Pick<State, "platOffsets">, stage: Stage, i: number, x: number, dir = 0): number {
  return gradeAt(stage.platforms[i], x - platformOffset(state, i).dx, dir);
}

const FALL_THROUGH_ACTIONS = new Set(["air", "helpless", "tumble", "hitstun", "attack", "airDodge", "thrown", "shieldBreak", "wallTech", "respawn"]);

export function stepPhysics(state: State, f: Fighter, input: InputFrame, stage: Stage): void {
  if (f.action === "dead" || f.hitlag > 0) return;
  if (f.action === "respawn") { f.x = stage.respawn.x; f.y = stage.respawn.y; f.vx = 0; f.vy = 0; return; }
  if (f.ledge >= 0) return;
  if (f.action === "grabbed" || f.action === "thrown") return;
  const def = defOf(f);
  const s = def.stats;
  const halfW = s.width * 0.5;

  const px = f.x, py = f.y;
  if (f.grounded) {
    // ground speed is along the surface, so a slope covers less ground
    const g = groundGrade(state, stage, f.platform, f.x, f.vx);
    f.x += g ? f.vx / Math.sqrt(1 + g * g) : f.vx;
    f.y = groundY(state, stage, f.platform, f.x);
  } else {
    f.x += f.vx;
    f.y += f.vy;
  }

  // walls: a body beside a solid block (feet below its top, head above its bottom) is pushed clear of it.
  // Flying into it, or walking into it, is a wall hit; coming down beside it is just a push.
  for (let i = 0; i < stage.platforms.length; i++) {
    if ((f.grounded && i === f.platform) || platformOff(state, i)) continue;
    const t = platTop(state, stage, i);
    if (!t.p.solid) continue;
    const bottom = t.p.bottom! + platformOffset(state, i).dy;
    // a sloped block's walls are as tall as its top at that end
    const ty = t.p.top ? groundY(state, stage, i, px < (t.x1 + t.x2) / 2 ? t.x1 : t.x2) : t.y;
    if (f.y <= ty + 1 || f.y - s.height >= bottom) continue;
    const overlaps = f.x + halfW > t.x1 && f.x - halfW < t.x2;
    const crossed = (px < t.x1 && f.x > t.x2) || (px > t.x2 && f.x < t.x1);
    if (!overlaps && !crossed) continue;
    const inside = f.x >= t.x1 && f.x <= t.x2, wasInside = px >= t.x1 && px <= t.x2;
    // under the block (a ceiling matter), or feet came from above its top (a landing): not a wall
    if ((inside || crossed) && (wasInside || py <= ty + 0.01)) continue;
    const fromLeft = inside || crossed ? px < t.x1 : f.x < t.x1;
    const flew = fromLeft ? px + halfW <= t.x1 + 0.5 : px - halfW >= t.x2 - 0.5;
    f.x = fromLeft ? t.x1 - halfW : t.x2 + halfW;
    if (flew || f.grounded) hitWall(state, f, def, fromLeft ? 1 : -1, input);
  }

  if (f.grounded) {
    const o = platformOffset(state, f.platform);
    const p = stage.platforms[f.platform];
    // the walkable stretch it was on: past its end is the platform's edge, a drop, or a wall too steep to walk up
    const run = walkRun(p, px - o.dx);
    const x1 = run.x1 + o.dx, x2 = run.x2 + o.dx;
    // a face too steep to walk up stops you right at its foot
    if ((run.wallR && f.x > x2) || (run.wallL && f.x < x1)) { f.x = f.x > x2 ? x2 : x1; f.y = groundY(state, stage, f.platform, f.x); f.vx = 0; return; }
    if (f.x < x1 - 2 || f.x > x2 + 2) {
      const right = f.x > x2, lip = right ? x2 : x1;
      const lipY = groundY(state, stage, f.platform, lip);
      // a top that carries on from the lip under the new spot is the same ground (a seam between blocks)
      for (let i = 0; i < stage.platforms.length; i++) {
        if (i === f.platform || platformOff(state, i)) continue;
        const n = platTop(state, stage, i);
        if (f.x < n.x1 || f.x > n.x2) continue;
        const ny = groundY(state, stage, i, f.x);
        const seam = 1 + (p.top || n.p.top ? Math.abs(f.x - lip) * FLOOR_GRADE : 0);
        if (Math.abs(ny - lipY) <= seam && !steep(groundGrade(state, stage, i, f.x, f.vx))) { f.platform = i; f.y = ny; return; }
      }
      const stop = () => { f.x = lip; f.y = lipY; f.vx = 0; };
      // walk off the edge
      // on ice, only someone running, walking or knocked goes over; a slide (a ground attack's too) stops at the lip
      if (p.grip !== undefined && (f.action === "idle" || f.action === "skid" || f.action === "runTurn" || f.action === "land" || f.action === "crouch" || f.action === "attack")) { stop(); return; }
      const keep = f.action === "attack" || f.action === "hitstun" || f.action === "roll" || f.action === "techRoll" || f.action === "getupRoll" || f.action === "ledgeRoll";
      if (f.action === "dash" || f.action === "run" || f.action === "walk" || f.action === "idle" || f.action === "skid" || f.action === "runTurn") {
        // idle-ish states teeter instead of falling unless moving
        if (f.action !== "run" && f.action !== "dash" && Math.abs(f.vx) < 1.5) { stop(); return; }
      }
      if (keep && (f.action === "roll" || f.action === "techRoll" || f.action === "getupRoll" || f.action === "ledgeRoll")) { stop(); return; }
      f.y = lipY;
      f.grounded = false;
      f.platform = -1;
      f.jumpsLeft = s.jumps - 1;
      if (!keep) setAction(f, "air");
      if (f.action === "hitstun") setAction(f, "air");
    }
    return;
  }

  // ceilings
  for (let i = 0; i < stage.platforms.length; i++) {
    if (platformOff(state, i)) continue;
    const t = platTop(state, stage, i);
    if (!t.p.solid) continue;
    const bottom = t.p.bottom! + platformOffset(state, i).dy;
    if (f.vy < 0 && f.x > t.x1 && f.x < t.x2 && py - s.height >= bottom && f.y - s.height < bottom) { f.y = bottom + s.height; f.vy = 0; }
  }
  // landing: crossing a top from above. A sloped solid top catches you even on the way up (you ran up into it)
  {
    let best = -1, bestY = Infinity;
    for (let i = 0; i < stage.platforms.length; i++) {
      if (platformOff(state, i)) continue;
      const t = platTop(state, stage, i);
      if (f.x < t.x1 || f.x > t.x2) continue;
      if (f.vy < 0 && !(t.p.solid && t.p.top)) continue;
      if (!t.p.solid && (f.dropTimer > 0 || (input.y >= STICK_RUN && (f.action === "air" || f.action === "helpless") && f.flickY > 0 && f.flickT > 0))) continue;
      if (!t.p.solid && steep(groundGrade(state, stage, i, f.x))) continue;
      const y = groundY(state, stage, i, f.x), was = groundY(state, stage, i, Math.max(t.x1, Math.min(t.x2, px)));
      if (py <= was + 0.01 && f.y >= y && y < bestY) { best = i; bestY = y; }
    }
    if (best >= 0 && (FALL_THROUGH_ACTIONS.has(f.action) || f.action === "air")) {
      f.y = bestY;
      const g = groundGrade(state, stage, best, f.x, f.vx);
      // the way out of the ground, and how fast the fighter is going into it
      const len = Math.sqrt(1 + g * g), nx = g / len, ny = -1 / len;
      const into = -(f.vx * nx + f.vy * ny);
      if (f.action === "tumble" && f.frame < f.hitstun && f.techWindow === 0 && into > C.GROUND_BOUNCE_SPEED) {
        state.events.push({ t: "land", frame: state.frame, slot: f.slot, x: f.x, y: f.y, hard: true });
        fx(state, f, "shake", f.x, f.y, 0, undefined, Math.min(1, into / 30));
        // off the slope the way it faces
        f.vx += (1 + C.GROUND_BOUNCE) * into * nx;
        f.vy += (1 + C.GROUND_BOUNCE) * into * ny;
        f.vx *= 0.8;
        return;
      }
      if (steep(g)) {
        // too steep to stand on: slide down it
        const along = (f.vx + f.vy * g) / len;
        f.vx = along / len;
        f.vy = (along * g) / len;
        return;
      }
      const bounce = stage.platforms[best].bounce;
      // an aerial or an air dodge bounces too (instead of its landing lag): a kid mashing attack still springs
      const springy = f.action === "air" || f.action === "helpless" || f.action === "airDodge" || (f.action === "attack" && !!currentMove(f)?.aerial);
      if (bounce && input.y < STICK_RUN && springy) {
        state.events.push({ t: "land", frame: state.frame, slot: f.slot, x: f.x, y: f.y, hard: false });
        // the same height for everyone, whatever their gravity
        f.vy = -Math.sqrt(2 * s.gravity * (stage.gravity ?? 1) * bounce);
        f.fastFalling = false;
        f.jumpsLeft = s.jumps - 1;
        f.usedUpSpecial = false;
        f.airDodged = false;
        f.wallJumped = false;
        if (f.action !== "air") setAction(f, "air");
        return;
      }
      if (f.action === "hitstun" && f.pending === null && f.hitstun > 0 && f.vy > 3) { f.vy = 0; }
      land(state, f, best);
      return;
    }
  }
  // ledges
  if (f.ledgeCooldown === 0 && f.vy > -2.5) {
    const ok = f.action === "air" || f.action === "helpless" || (f.action === "airDodge" && f.frame > 20) || (f.action === "tumble" && f.frame >= f.hitstun) || (f.action === "attack" && (defOf(f).moves[f.move!]?.ledgeOk ?? false));
    if (ok) {
      for (let i = 0; i < stage.ledges.length; i++) {
        const L = stage.ledges[i];
        if (platformOff(state, L.platform)) continue;
        const o = platformOffset(state, L.platform);
        const lx = L.x + o.dx, ly = L.y + o.dy;
        // the fighter must be outside the stage on the ledge's side
        const outside = L.side === -1 ? f.x <= lx + 6 && f.x >= lx - 48 : f.x >= lx - 6 && f.x <= lx + 48;
        const handsY = f.y - s.height * 0.75;
        const inY = handsY >= ly - s.ledgeReach && handsY <= ly + s.height * 0.6;
        if (!outside || !inY) continue;
        // ledge trump
        for (const other of state.fighters) {
          if (other !== f && other.ledge === i) {
            other.ledge = -1;
            other.ledgeCooldown = C.LEDGE_COOLDOWN;
            setAction(other, "air");
            other.vx = L.side * 2;
            other.vy = -3;
            other.invuln = Math.max(other.invuln, 12);
          }
        }
        grabLedge(state, f, i, stage);
        return;
      }
    }
  }
}

/** A move used facing uphill can put its shot inside the slope: a new one that rolls or bounces starts on top. */
function surfaceShot(state: State, stage: Stage, p: Projectile): void {
  for (let i = 0; i < stage.platforms.length; i++) {
    if (platformOff(state, i)) continue;
    const t = platTop(state, stage, i);
    if (!t.p.solid || p.x < t.x1 || p.x > t.x2) continue;
    if (p.y <= t.p.bottom! + platformOffset(state, i).dy) p.y = Math.min(p.y, groundY(state, stage, i, p.x));
  }
}

export function stepProjectiles(state: State, stage: Stage): void {
  for (const p of state.projectiles) {
    if (p.dead) continue;
    p.age++;
    if (p.data.g) p.vy += p.data.g;
    if (p.data.homing && state.fighters.length) {
      // turn toward the nearest opponent, rate in degrees per frame; uses only arithmetic
      let best: Fighter | null = null, bd = Infinity;
      for (const f of state.fighters) {
        if (f.slot === p.owner || f.action === "dead" || f.action === "respawn") continue;
        if (state.rules.teams && f.team === state.fighters[p.owner].team) continue;
        const dx = f.x - p.x, dy = f.y - 60 - p.y;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = f; }
      }
      if (best && p.age < (p.data.homeFrames ?? 60)) {
        const dx = best.x - p.x, dy = best.y - 60 - p.y;
        const dl = Math.sqrt(dx * dx + dy * dy) || 1;
        const sp = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
        const k = p.data.homing;
        let vx = p.vx + (dx / dl) * sp * k, vy = p.vy + (dy / dl) * sp * k;
        const nl = Math.sqrt(vx * vx + vy * vy) || 1;
        p.vx = (vx / nl) * sp; p.vy = (vy / nl) * sp;
        p.facing = (p.vx >= 0 ? 1 : -1) as 1 | -1;
      }
    }
    if (p.age === 1 && p.data.bounce) surfaceShot(state, stage, p);
    const fromX = p.x, fromY = p.y;
    p.x += p.vx;
    p.y += p.vy;
    if (p.data.bounce) {
      for (let i = 0; i < stage.platforms.length; i++) {
        if (platformOff(state, i)) continue;
        const t = platTop(state, stage, i);
        if (p.x < t.x1 || p.x > t.x2) continue;
        const y = groundY(state, stage, i, p.x), was = groundY(state, stage, i, Math.max(t.x1, Math.min(t.x2, fromX)));
        // <=: one that has settled sits exactly on the top, and gravity's next nudge must land it again, not let it through
        // one that stepped just past the end and turned back has dipped a hair below it
        const lip = fromX < t.x1 || fromX > t.x2 ? 2 : 0;
        if (p.y < y || fromY > was + lip) continue;
        p.y = y;
        const g = groundGrade(state, stage, i, p.x, p.vx);
        const len = Math.sqrt(1 + g * g), nx = g / len, ny = -1 / len;
        const vn = p.vx * nx + p.vy * ny;
        // over a bend it can come down already moving away from the slope past it: it stays on the ground, with no bounce
        if (vn < 0) {
          // off the slope at 0.55 of the speed into it, keeping 0.8 of the speed along it
          const vt = p.vx * -ny + p.vy * nx;
          p.vx = -0.55 * vn * nx + 0.8 * vt * -ny;
          p.vy = -0.55 * vn * ny + 0.8 * vt * nx;
          p.data.bounces = (p.data.bounces ?? 0) + 1;
          if (p.data.bounces > p.data.bounce) { p.dead = true; p.end = "landed"; }
        }
      }
    } else {
      for (let i = 0; i < stage.platforms.length; i++) {
        if (platformOff(state, i)) continue;
        const t = platTop(state, stage, i);
        if (!t.p.solid) continue;
        const bottom = t.p.bottom! + platformOffset(state, i).dy;
        if (p.x >= t.x1 && p.x <= t.x2 && p.y >= groundY(state, stage, i, p.x) && p.y <= bottom) { p.dead = true; p.end = "wall"; }
      }
    }
    if (!p.dead && p.age >= p.life) { p.dead = true; p.end = "expired"; }
    const b = stage.blast;
    if (!p.dead && (p.x < b.left || p.x > b.right || p.y < b.top || p.y > b.bottom)) { p.dead = true; p.end = "offstage"; }
  }
}

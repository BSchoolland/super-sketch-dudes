// OVERPASS: a broken-off piece of highway, two decks on pillars, and traffic that won't stop for anyone.
// World coordinates come straight off the drawing: world = pad - (825, 690), the lower deck's top at y 0.
//
// - Cars and trucks leap the gap onto both decks (the top deck drives right, the bottom deck left), cross, and drive
//   off the far end. A horn sounds at the edge they're coming from just before. Anyone in the way is run over.
// - A car follows the one ahead rather than hitting it; you can ride on their roofs, off the end of the road too.
// - Hit one and it dents and brakes; break it and it flips, skids on its roof, burns and blows up. Hit a burning
//   wreck and it goes off at once. A blast wrecks any vehicle near it, and traffic piles into wrecks in its lane.
//
// This module is the sim: deterministic, only `api` (shared/gen/map-api.ts). Lanes, vehicle shapes and poses go to
// the draw module in `shared`.
export default function make(api) {
  const { topAt, stageHit, stageFx, atan2Deg } = api;

  // The decks as drawn (the middle of the pen line, raised by half its width).
  const lower = { x1: -630, x2: 628, y: -6, top: [[-630, -5], [-450, -6], [-300, -1], [0, 0], [300, 4], [500, 4], [628, 1]], solid: true, bottom: 60 };
  const upper = { x1: -626, x2: 606, y: -273, top: [[-626, -264], [-300, -263], [60, -265], [190, -273], [400, -270], [606, -258]] };

  // The two vehicles they drew, where they drew them (`cx`, `by`: middle and wheels' bottom) and which way they face;
  // `roof`: the part you can stand on, from the middle, facing that way; `hp`: how much it takes to break.
  const KINDS = [
    { name: "car", cx: -522, by: -263, face: 1, half: 97, h: 100, roof: [-45, 18, -92], speed: 9, hp: 14, run: 13, fuse: 70, boom: 200, damage: 16 },
    { name: "truck", cx: 357, by: 2, face: -1, half: 157, h: 148, roof: [-94, 152, -146], speed: 6, hp: 26, run: 18, fuse: 90, boom: 250, damage: 20 },
  ];
  // Lane 0 the top deck, driving right; lane 1 the bottom deck, driving left.
  const LANES = [{ deck: upper, dir: 1 }, { deck: lower, dir: -1 }];
  // Vehicle slots: their lane and kind (a slot's roof platform is fixed, so each has one).
  const SLOTS = [[0, 0], [0, 0], [0, 0], [0, 1], [1, 0], [1, 0], [1, 0], [1, 1]].map(([lane, kind]) => ({ lane, kind }));
  const FREE = 0, DRIVING = 1, WRECK = 2, BOOM = 3;
  const BOOM_FRAMES = 40, LEAP = 560, LEAP_H = 330, LEAP_DROP = 240, HORN = 70;

  const BLAST = { left: -1330, right: 1330, top: -1350, bottom: 700 };
  const deckTop = (lane, x) => (x >= LANES[lane].deck.x1 && x <= LANES[lane].deck.x2 ? topAt(LANES[lane].deck, x) : null);
  // Where a vehicle leaps from, and lands: just in from the deck's end.
  const leapLand = (lane, half) => (LANES[lane].dir > 0 ? LANES[lane].deck.x1 + 60 + half : LANES[lane].deck.x2 - 60 - half);
  // The leap in: launched up from below the end of the road, over the gap, down onto the deck. u runs 1 (launch) to
  // 0 (touchdown); y and the slope dy/dx of the arc at x.
  const leapAt = (lane, half, x) => {
    const dir = LANES[lane].dir, land = leapLand(lane, half), u = ((land - x) * dir) / LEAP;
    const y = deckTop(lane, land) + LEAP_DROP * u - 4 * LEAP_H * u * (1 - u);
    return { u, y, slope: (-dir / LEAP) * (LEAP_DROP - 4 * LEAP_H * (1 - 2 * u)) };
  };
  // A vehicle's roof, mirrored when it drives the other way from how it was drawn.
  const roofOf = (slot) => {
    const k = KINDS[slot.kind], flip = k.face !== LANES[slot.lane].dir;
    return flip ? [-k.roof[1], -k.roof[0], k.roof[2]] : [k.roof[0], k.roof[1], k.roof[2]];
  };

  const platforms = [
    lower,
    upper,
    ...SLOTS.map((s) => { const [a, b, y] = roofOf(s); return { x1: a, x2: b, y }; }),
  ];
  const VEH0 = 2;

  const live = (f) => f.action !== "dead" && f.action !== "respawn" && f.stocks > 0;
  const rnd = (v, n) => { v.rng = (v.rng * 16807) % 2147483647; return v.rng % n; };
  const vk = (i, key) => `v${i}${key}`;

  // A vehicle breaks: it flips up and over away from the blow, burning, and blows up after its fuse.
  function wreck(v, i, side, now, fuse) {
    const k = KINDS[SLOTS[i].kind], light = k.name === "car";
    v[vk(i, "s")] = WRECK; v[vk(i, "t")] = now;
    v[vk(i, "vx")] = side * (light ? 7 : 4); v[vk(i, "vy")] = light ? -13 : -8;
    v[vk(i, "spin")] = side * (light ? 13 : 8);
    v[vk(i, "fuse")] = now + (fuse ?? k.fuse);
  }

  function explode(state, i) {
    const v = state.stageVars, now = state.frame, k = KINDS[SLOTS[i].kind];
    const x = v[vk(i, "x")], y = v[vk(i, "y")] - k.h * 0.45;
    v[vk(i, "s")] = BOOM; v[vk(i, "t")] = now; v[vk(i, "bt")] = now; v[vk(i, "bx")] = x; v[vk(i, "by")] = y;
    stageFx(state, "shake", x, y, 0, undefined, k.name === "car" ? 0.7 : 1);
    stageFx(state, "flame", x, y, 14, undefined, 1.6);
    stageFx(state, "smoke", x, y - 30, 10, undefined, 1.4);
    stageFx(state, "sparks", x, y, 12);
    for (const f of state.fighters) {
      if (!live(f)) continue;
      const dx = f.x - x, dy = y - (f.y - 55);
      if (dx * dx + dy * dy > k.boom * k.boom) continue;
      stageHit(state, f, { x, y, damage: k.damage, angle: atan2Deg(Math.max(dy, 0) + 90, dx), base: 75, growth: 70, fx: "fire" });
    }
    // anything else near it goes up too, a moment later
    SLOTS.forEach((_, j) => {
      if (j === i) return;
      const s = v[vk(j, "s")];
      if (s !== DRIVING && s !== WRECK) return;
      const dx = v[vk(j, "x")] - x, dy = v[vk(j, "y")] - KINDS[SLOTS[j].kind].h * 0.45 - y;
      const reach = k.boom + KINDS[SLOTS[j].kind].half * 0.6;
      if (dx * dx + dy * dy > reach * reach) return;
      if (s === DRIVING) wreck(v, j, dx >= 0 ? 1 : -1, now, 14);
      else v[vk(j, "fuse")] = Math.min(v[vk(j, "fuse")], now + 10);
    });
  }

  function spawn(state, lane) {
    const v = state.stageVars, now = state.frame;
    const kind = rnd(v, 100) < 30 ? 1 : 0;
    const i = SLOTS.findIndex((s, j) => s.lane === lane && s.kind === kind && v[vk(j, "s")] === FREE);
    if (i < 0) return false;
    const k = KINDS[kind], dir = LANES[lane].dir, land = leapLand(lane, k.half);
    // not onto the one before it
    const blocked = SLOTS.some((s, j) => s.lane === lane && v[vk(j, "s")] !== FREE && v[vk(j, "s")] !== BOOM
      && (v[vk(j, "x")] - land) * dir < k.half + KINDS[s.kind].half + 80 && v[vk(j, "y")] < deckTop(lane, land) + LEAP_DROP + 60);
    if (blocked) return false;
    v[vk(i, "s")] = DRIVING; v[vk(i, "t")] = now;
    v[vk(i, "x")] = land - dir * LEAP; v[vk(i, "y")] = deckTop(lane, land) + LEAP_DROP; v[vk(i, "vy")] = 0;
    v[vk(i, "hp")] = k.hp; v[vk(i, "hitT")] = -100; v[vk(i, "landed")] = 0; v[vk(i, "spin")] = 0; v[vk(i, "ang")] = 0;
    v[vk(i, "color")] = rnd(v, 5);
    return true;
  }

  // A driving vehicle's speed this frame: its own, less after a hit, no faster than the one ahead when close.
  function speedOf(v, i, now) {
    const k = KINDS[SLOTS[i].kind], lane = SLOTS[i].lane, dir = LANES[lane].dir, x = v[vk(i, "x")];
    let sp = now - v[vk(i, "hitT")] < 22 ? k.speed * 0.3 : k.speed;
    SLOTS.forEach((s, j) => {
      if (j === i || s.lane !== lane || v[vk(j, "s")] !== DRIVING || !v[vk(j, "landed")]) return;
      const gap = (v[vk(j, "x")] - x) * dir - (k.half + KINDS[s.kind].half);
      if (gap > -40 && gap < 90) sp = Math.min(sp, Math.max(0, speedOf1(v, j, now) - (gap < 40 ? 1 : 0)));
    });
    return sp;
  }
  const speedOf1 = (v, j, now) => (now - v[vk(j, "hitT")] < 22 ? KINDS[SLOTS[j].kind].speed * 0.3 : KINDS[SLOTS[j].kind].speed);

  // Who a vehicle's body is on now (not who stands on its roof).
  function under(f, x, y, k, ang) {
    const tall = ang ? k.h * 0.7 : k.h;
    return Math.abs(f.x - x) < k.half + 16 && f.y > y - tall + 14 && f.y - 100 < y;
  }

  function stepVehicle(state, i) {
    const v = state.stageVars, now = state.frame, slot = SLOTS[i], k = KINDS[slot.kind], lane = slot.lane, dir = LANES[lane].dir;
    const s = v[vk(i, "s")];
    if (s === BOOM) { if (now - v[vk(i, "t")] >= BOOM_FRAMES) v[vk(i, "s")] = FREE; return; }
    if (s === FREE) return;
    let x = v[vk(i, "x")], y = v[vk(i, "y")];
    if (s === DRIVING) {
      x += dir * speedOf(v, i, now);
      const ground = deckTop(lane, x);
      if (!v[vk(i, "landed")]) {
        const land = leapLand(lane, k.half), arc = leapAt(lane, k.half, x);
        if (arc.u <= 0) {
          y = deckTop(lane, land); v[vk(i, "landed")] = 1; v[vk(i, "lt")] = now;
          stageFx(state, "smoke", x - dir * k.half * 0.6, y - 6, 5);
          stageFx(state, "shake", x, y, 0, undefined, k.name === "truck" ? 0.45 : 0.3);
        } else y = arc.y;
      } else if (ground !== null && v[vk(i, "vy")] === 0) y = ground;
      else {
        // off the end of the road
        v[vk(i, "vy")] = Math.min(26, v[vk(i, "vy")] + 0.8);
        y += v[vk(i, "vy")];
      }
      // a vehicle behind a wreck in its lane drives into it
      SLOTS.forEach((o, j) => {
        if (v[vk(i, "s")] !== DRIVING || j === i || v[vk(j, "s")] !== WRECK) return;
        const ok = KINDS[o.kind];
        if (Math.abs(v[vk(j, "x")] - x) < k.half + ok.half - 12 && Math.abs(v[vk(j, "y")] - y) < Math.max(k.h, ok.h) * 0.8) {
          wreck(v, i, -dir, now, 20);
          v[vk(j, "fuse")] = Math.min(v[vk(j, "fuse")], now + 6);
        }
      });
    }
    if (v[vk(i, "s")] === WRECK) {
      v[vk(i, "vy")] = Math.min(26, v[vk(i, "vy")] + 0.9);
      x += v[vk(i, "vx")];
      let ny = y + v[vk(i, "vy")];
      const ground = deckTop(lane, x);
      if (ground !== null && y <= ground + 4 && ny >= ground && v[vk(i, "vy")] > 0) {
        // lands on its roof and skids
        ny = ground; v[vk(i, "vy")] = 0; v[vk(i, "spin")] = 0; v[vk(i, "ang")] = 180;
        v[vk(i, "vx")] *= 0.9;
      } else v[vk(i, "ang")] = (v[vk(i, "ang")] + v[vk(i, "spin")] + 360) % 360;
      y = ny;
      if (now >= v[vk(i, "fuse")]) { v[vk(i, "x")] = x; v[vk(i, "y")] = y; explode(state, i); return; }
    }
    v[vk(i, "x")] = x; v[vk(i, "y")] = y;
    if (y > BLAST.bottom + 200 || x < BLAST.left - 700 || x > BLAST.right + 700) { v[vk(i, "s")] = FREE; return; }

    // running over (or tumbling into) whoever is in the way
    const wrecked = v[vk(i, "s")] === WRECK;
    if (wrecked && Math.abs(v[vk(i, "vx")]) < 2.5 && v[vk(i, "vy")] === 0) return;
    for (const f of state.fighters) {
      const key = vk(i, `f${f.slot}`);
      if (!live(f) || now - (v[key] ?? -1000) < 45 || !under(f, x, y, k, wrecked)) continue;
      const dmg = wrecked ? 9 : k.run, push = wrecked ? (v[vk(i, "vx")] > 0 ? 1 : -1) : dir;
      if (stageHit(state, f, { x: x + push * k.half, y: y - 40, damage: dmg, angle: push > 0 ? 38 : 142, base: wrecked ? 50 : 62, growth: wrecked ? 50 : 72, fx: "heavy" })) v[key] = now;
    }
  }

  // Where staying put is about to hurt, for the CPU: 0 safe, higher worse.
  function danger(state, x, y) {
    const v = state.stageVars, now = state.frame;
    let d = 0;
    SLOTS.forEach((slot, i) => {
      const s = v[vk(i, "s")], k = KINDS[slot.kind];
      if (s === FREE || s === BOOM) return;
      const vx = v[vk(i, "x")], vy = v[vk(i, "y")];
      if (s === WRECK) {
        const cy = vy - k.h * 0.45, dx = x - vx, dy = y - 50 - cy, r = k.boom + 40;
        if (dx * dx + dy * dy < r * r) d += v[vk(i, "fuse")] - now < 40 ? 5 : 3;
        return;
      }
      const dir = LANES[slot.lane].dir, ahead = (x - vx) * dir;
      if (y > vy - k.h + 10 && y < vy + 20 && ahead > -k.half - 30 && ahead < k.half + 420) d += 3;
    });
    LANES.forEach((lane, l) => {
      const due = v[`L${l}next`] - now;
      if (due > HORN || due < -60) return;
      const edge = lane.dir > 0 ? lane.deck.x1 : lane.deck.x2, top = deckTop(l, edge);
      if ((x - edge) * lane.dir < 420 && (x - edge) * lane.dir > -60 && y > top - 160 && y < top + 20) d += 2;
    });
    return d;
  }

  const script = {
    init() {
      const v = { rng: 7919, L0next: 260, L1next: 380 };
      SLOTS.forEach((_, i) => { v[vk(i, "s")] = FREE; v[vk(i, "t")] = -1000; v[vk(i, "x")] = 0; v[vk(i, "y")] = 0; v[vk(i, "bx")] = 0; v[vk(i, "by")] = 0; v[vk(i, "bt")] = -5000; v[vk(i, "lt")] = -5000; });
      return v;
    },

    place(state, _stage, p) {
      if (p < VEH0) return null;
      const v = state.stageVars, i = p - VEH0;
      if (v[vk(i, "s")] !== DRIVING) return { dx: 0, dy: 0, off: true };
      return { dx: v[vk(i, "x")], dy: v[vk(i, "y")] };
    },

    step(state) {
      const v = state.stageVars, now = state.frame;
      // traffic: every so often, sometimes nose to tail
      LANES.forEach((_, l) => {
        if (now < v[`L${l}next`]) return;
        if (!spawn(state, l)) { v[`L${l}next`] = now + 20; return; }
        v[`L${l}next`] = now + (rnd(v, 100) < 22 ? 110 + rnd(v, 60) : 380 + rnd(v, 480));
      });
      SLOTS.forEach((_, i) => stepVehicle(state, i));
    },

    targets(state) {
      const v = state.stageVars, out = [];
      SLOTS.forEach((slot, i) => {
        const s = v[vk(i, "s")];
        if (s !== DRIVING && s !== WRECK) return;
        const k = KINDS[slot.kind], x = v[vk(i, "x")], y = v[vk(i, "y")] - k.h * 0.45;
        out.push({ id: `v${i}`, x1: x - k.half + 35, y1: y, x2: x + k.half - 35, y2: y, r: k.h * 0.42 });
      });
      return out;
    },

    hit(state, _stage, id, by, hb, facing) {
      const v = state.stageVars, now = state.frame, i = Number(id.slice(1));
      if (!(i >= 0 && i < SLOTS.length)) throw new Error(`overpass: hit on unknown target ${id}`);
      const s = v[vk(i, "s")];
      if (s === WRECK) { if (now - v[vk(i, "t")] > 8) v[vk(i, "fuse")] = Math.min(v[vk(i, "fuse")], now + 2); return; }
      if (s !== DRIVING) return;
      const x = v[vk(i, "x")], side = by.x < x ? 1 : by.x > x ? -1 : facing;
      v[vk(i, "hp")] -= hb.damage; v[vk(i, "hitT")] = now; v[vk(i, "hitSide")] = side;
      if (v[vk(i, "hp")] <= 0) wreck(v, i, side, now);
    },

    danger,
  };

  const spawnAt = (x, facing) => ({ x, y: topAt(lower, x), facing });

  return {
    stage: {
      platforms,
      ledges: [
        { x: lower.x1, y: topAt(lower, lower.x1), side: -1, platform: 0 },
        { x: lower.x2, y: topAt(lower, lower.x2), side: 1, platform: 0 },
      ],
      blast: BLAST,
      camera: { left: BLAST.left + 220, right: BLAST.right - 220, top: BLAST.top + 200, bottom: BLAST.bottom - 180, minWidth: 1750 },
      spawns: [spawnAt(-420, 1), spawnAt(420, -1), spawnAt(-180, 1), spawnAt(180, -1)],
      respawn: { x: 0, y: -620 },
    },
    script,
    shared: { KINDS, LANES, SLOTS, VEH0, HORN, BOOM_FRAMES, LEAP, LEAP_H, LEAP_DROP, upper, lower, roofOf, vk, leapLand, leapAt, deckTop },
  };
}

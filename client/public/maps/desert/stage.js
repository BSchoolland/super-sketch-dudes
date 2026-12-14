// DESERT: a sandstone mesa floating in the desert sky, a slab of rock drifting over it, and cacti that keep
// sprouting out of the sand. World units come straight off the drawing (1.2 a pad pixel, the mesa's top at y 0).
//
// - The slab wanders: every few seconds it picks somewhere new over (or just off) the mesa and glides there.
// - Cacti grow: a mound of sand stirs, a green tip pokes out, and a cactus shoots up, pricking whoever it grows under.
//   Touching a grown one pricks you. Hit one enough and it snaps: its top flies off the way you hit it, spinning,
//   and spikes whoever it meets. The stump shrivels back into the sand. Some sprout on the slab and ride it.
//
// Deterministic: only `api`, whole-degree trig, an integer LCG in stageVars seeded from the match's seed.
export default function make(api) {
  const { sinDeg, topAt, stageHit, stageFx } = api;

  const S = 1.2, OX = 763, OY = 2440;
  const w = (px, py) => [(px - OX) * S, (py - OY) * S];

  // the mesa's top as drawn (its slight rise to the right kept)
  const TOP = [[268, 2428], [350, 2432], [450, 2439], [550, 2440], [790, 2440], [900, 2429], [1000, 2423], [1100, 2416], [1258, 2413]].map(([x, y]) => w(x, y));
  const LEFT = TOP[0][0], RIGHT = TOP[TOP.length - 1][0];
  const ground = { x1: LEFT, x2: RIGHT, y: Math.min(...TOP.map((p) => p[1])), top: TOP, solid: true, bottom: w(0, 2560)[1] };
  // the body of the mesa narrowing to its foot, so a fighter under it bonks rather than passes through rock
  const body1 = { x1: w(330, 0)[0], x2: w(1190, 0)[0], y: w(0, 2560)[1], solid: true, bottom: w(0, 2680)[1] };
  const body2 = { x1: w(500, 0)[0], x2: w(1010, 0)[0], y: w(0, 2680)[1], solid: true, bottom: w(0, 2770)[1] };

  // the slab as drawn: its top, and how far it may wander from there
  const SLAB = { x1: w(402, 0)[0], x2: w(695, 0)[0], y: w(0, 2227)[1], leg: 210 };
  const slab = { x1: SLAB.x1, x2: SLAB.x2, y: SLAB.y };
  const SLAB_MID = (SLAB.x1 + SLAB.x2) / 2;
  // where the slab's middle may go (world): from a little off the left edge to a little off the right, low to high
  const ROAM = { x1: LEFT - 60, x2: RIGHT + 60, y1: -440, y2: -200 };

  const platforms = [ground, body1, body2, slab];
  const SLAB_I = 3;
  const BLAST = { left: LEFT - 760, right: RIGHT + 760, top: -1450, bottom: 820 };

  // A hash of a few integers to 0..1 (exact in doubles for the sizes here).
  const hash = (a, b) => {
    let h = (((a % 1000003) + 1000003) % 1000003) * 7919 + (((b % 104729) + 104729) % 104729) * 31337 + 17;
    h = (h * 48271) % 2147483647;
    h = (h * 48271) % 2147483647;
    return h / 2147483647;
  };

  // Where the slab's middle is aiming in leg `n` of its wandering.
  function slabTarget(seed, n) {
    if (n < 0) return [SLAB_MID, SLAB.y];
    return [ROAM.x1 + hash(seed, n * 2) * (ROAM.x2 - ROAM.x1), ROAM.y1 + hash(seed, n * 2 + 1) * (ROAM.y2 - ROAM.y1)];
  }
  // The slab's offset from where it was drawn at `frame`: each leg it glides (eased) from one target to the next and
  // holds there, bobbing. The first leg waits where it was drawn.
  function slabAt(seed, frame) {
    const n = Math.floor(frame / SLAB.leg) - 1, t = frame % SLAB.leg;
    const [ax, ay] = slabTarget(seed, n - 1), [bx, by] = slabTarget(seed, n);
    const glide = Math.min(1, t / 130), k = glide * glide * (3 - 2 * glide);
    const bob = sinDeg(frame * 2) * 7;
    return { dx: ax + (bx - ax) * k - SLAB_MID, dy: ay + (by - ay) * k - SLAB.y + bob, moving: glide < 1 };
  }

  // The drawn cactus: its foot on the sand, how tall and wide it is. Grown ones are that, scaled by `size`.
  const CACTUS = { foot: [264, -17], h: 160, w: 140 };
  const SLOTS = 4, HP = 26;
  // A cactus's life: none, stirring (mound, tip), growing, standing, snapped (top flying, stump shriveling).
  const NONE = 0, STIR = 1, GROW = 2, STAND = 3, SNAPPED = 4;
  const STIR_T = 70, GROW_T = 34, SHRIVEL_T = 150;

  const live = (f) => f.action !== "dead" && f.action !== "respawn" && f.stocks > 0;

  function rand(v) {
    v.rng = (v.rng * 48271) % 2147483647;
    return v.rng / 2147483647;
  }

  // The foot of cactus k now (on the slab it rides along).
  function footOf(state, k) {
    const v = state.stageVars;
    const x = v[`c${k}x`];
    if (v[`c${k}on`]) {
      const o = state.platOffsets[SLAB_I];
      return [x + o.dx, SLAB.y + o.dy];
    }
    return [x, topAt(ground, x)];
  }

  // How tall cactus k stands now (0 while stirring).
  function heightOf(state, k) {
    const v = state.stageVars, p = v[`c${k}`], t = state.frame - v[`c${k}t`], s = v[`c${k}s`] / 100;
    if (p === GROW) { const g = Math.min(1, t / GROW_T); return CACTUS.h * s * (g < 0.8 ? g * 1.3 : 1.04 - (g - 0.8) * 0.2); }
    if (p === STAND) return CACTUS.h * s;
    return 0;
  }

  // the fighter's box against a cactus standing at `foot`, `h` tall, `half` wide
  const touches = (f, foot, h, half) => Math.abs(f.x - foot[0]) < half + 22 && f.y > foot[1] - h - 4 && f.y - 110 < foot[1];

  function prick(state, f, foot, k, dmg, base) {
    const v = state.stageVars, key = `p${k}:${f.slot}`;
    if (state.frame - (v[key] ?? -1000) < 80) return;
    const away = f.x >= foot[0] ? 1 : -1;
    if (stageHit(state, f, { x: f.x - away * 20, y: f.y - 50, damage: dmg, angle: away > 0 ? 50 : 130, base, growth: 30, fx: "hit" })) v[key] = state.frame;
  }

  // Somewhere new for a cactus: on the sand away from the others and the edges, or now and then on the slab.
  function sprout(state, k) {
    const v = state.stageVars;
    const onSlab = rand(v) < 0.22 && ![0, 1, 2, 3].some((j) => j !== k && v[`c${j}`] !== NONE && v[`c${j}on`]);
    let x = 0;
    for (let tries = 0; tries < 8; tries++) {
      x = onSlab ? SLAB.x1 + 70 + rand(v) * (SLAB.x2 - SLAB.x1 - 140) : LEFT + 110 + rand(v) * (RIGHT - LEFT - 220);
      const clear = [0, 1, 2, 3].every((j) => j === k || v[`c${j}`] === NONE || v[`c${j}on`] !== (onSlab ? 1 : 0) || Math.abs(v[`c${j}x`] - x) > 190);
      if (clear) break;
      if (tries === 7) return;
    }
    v[`c${k}`] = STIR; v[`c${k}t`] = state.frame; v[`c${k}x`] = Math.round(x); v[`c${k}on`] = onSlab ? 1 : 0;
    v[`c${k}s`] = onSlab ? 70 + Math.floor(rand(v) * 15) : 75 + Math.floor(rand(v) * 40);
    v[`c${k}flip`] = rand(v) < 0.5 ? -1 : 1; v[`c${k}hp`] = HP;
  }

  // Where a snapped top is: thrown from where it broke off, falling, spinning.
  const chunkAt = (v, k, t) => ({ x: v[`k${k}x`] + v[`k${k}vx`] * t, y: v[`k${k}y`] + v[`k${k}vy`] * t + 0.45 * t * t, spin: v[`k${k}vx`] * t * 1.6 });

  function danger(state, x, y) {
    const v = state.stageVars;
    let d = 0;
    for (let k = 0; k < SLOTS; k++) {
      const p = v[`c${k}`];
      if (p === STIR || p === GROW || p === STAND) {
        const [fx, fy] = footOf(state, k);
        const half = (CACTUS.w / 2) * (v[`c${k}s`] / 100);
        if (Math.abs(x - fx) < half + 40 && y > fy - CACTUS.h - 30 && y < fy + 10) d += p === STAND ? 2 : 3;
      }
      if (p === SNAPPED && v[`k${k}live`]) {
        const c = chunkAt(v, k, state.frame - v[`c${k}t`]);
        for (let a = 0; a < 20; a += 4) {
          const ahead = chunkAt(v, k, state.frame - v[`c${k}t`] + a);
          if (Math.abs(ahead.x - x) < 90 && Math.abs(ahead.y - (y - 50)) < 110) { d += 4; break; }
        }
        if (Math.abs(c.x - x) < 70 && Math.abs(c.y - y) < 120) d += 2;
      }
    }
    return d;
  }

  const script = {
    init: () => {
      const v = { rng: 1, next: 150 };
      for (let k = 0; k < SLOTS; k++) Object.assign(v, { [`c${k}`]: NONE, [`c${k}t`]: 0, [`c${k}x`]: 0, [`c${k}on`]: 0, [`c${k}s`]: 100, [`c${k}flip`]: 1, [`c${k}hp`]: HP, [`c${k}hit`]: -100, [`c${k}hitDir`]: 1, [`k${k}x`]: 0, [`k${k}y`]: 0, [`k${k}vx`]: 0, [`k${k}vy`]: 0, [`k${k}live`]: 0 });
      // the cactus they drew, standing where they drew it
      Object.assign(v, { c0: STAND, c0x: CACTUS.foot[0] });
      return v;
    },

    place(state, _stage, i) {
      if (i === SLAB_I) { const o = slabAt(state.seed, state.frame); return { dx: o.dx, dy: o.dy }; }
      return null;
    },

    step(state) {
      const v = state.stageVars, now = state.frame;
      if (v.rng === 1) v.rng = 1 + (((state.seed % 2147483000) + 2147483000) % 2147483000);

      // something new stirs in the sand every few seconds, up to four at once
      if (now >= v.next) {
        const free = [0, 1, 2, 3].filter((k) => v[`c${k}`] === NONE);
        const standing = SLOTS - free.length;
        if (free.length) sprout(state, free[Math.floor(rand(v) * free.length)]);
        v.next = now + 170 + Math.floor(rand(v) * 220) + standing * 60;
      }

      for (let k = 0; k < SLOTS; k++) {
        const p = v[`c${k}`], t = now - v[`c${k}t`];
        if (p === STIR && t >= STIR_T) { v[`c${k}`] = GROW; v[`c${k}t`] = now; const [x, y] = footOf(state, k); stageFx(state, "smoke", x, y - 6, 5); }
        else if (p === GROW && t >= GROW_T) { v[`c${k}`] = STAND; v[`c${k}t`] = now; }

        if (p === GROW || p === STAND) {
          const foot = footOf(state, k), h = heightOf(state, k), half = (CACTUS.w / 2) * (v[`c${k}s`] / 100) * 0.75;
          for (const f of state.fighters) {
            if (!live(f) || !touches(f, foot, h, half)) continue;
            // shooting up under someone throws them; brushing a grown one just pricks
            if (p === GROW) prick(state, f, foot, k, 9, 55);
            else prick(state, f, foot, k, 4, 32);
          }
        }

        if (v[`c${k}`] === SNAPPED) {
          if (v[`k${k}live`]) {
            const c = chunkAt(v, k, t);
            for (const f of state.fighters) {
              const key = `kh${k}:${f.slot}`;
              if (!live(f) || v[key] === v[`c${k}t`] || f.slot === v[`k${k}by`]) continue;
              if (Math.abs(f.x - c.x) > 62 || c.y < f.y - 150 || c.y > f.y + 30) continue;
              const dir = v[`k${k}vx`] >= 0 ? 1 : -1;
              if (stageHit(state, f, { x: c.x, y: c.y, damage: 11, angle: dir > 0 ? 35 : 145, base: 48, growth: 62, fx: "heavy" })) v[key] = v[`c${k}t`];
            }
            // it shatters on the sand (or on the slab), or falls away below
            const below = c.x > LEFT && c.x < RIGHT && c.y > topAt(ground, c.x) - 20 && c.y < topAt(ground, c.x) + 60;
            const o = state.platOffsets[SLAB_I];
            const onSlab = v[`k${k}vy`] + 0.9 * t > 0 && c.x > SLAB.x1 + o.dx && c.x < SLAB.x2 + o.dx && Math.abs(c.y - (SLAB.y + o.dy)) < 22;
            if (t > 6 && (below || onSlab)) {
              v[`k${k}live`] = 0; v[`k${k}end`] = now; v[`k${k}ex`] = c.x; v[`k${k}ey`] = below ? topAt(ground, c.x) : SLAB.y + o.dy;
              stageFx(state, "smoke", c.x, v[`k${k}ey`] - 10, 6);
              stageFx(state, "sparks", c.x, v[`k${k}ey`] - 20, 8, "#329854");
            } else if (c.y > BLAST.bottom || c.x < BLAST.left - 200 || c.x > BLAST.right + 200) v[`k${k}live`] = 0;
          }
          if (t >= SHRIVEL_T && !v[`k${k}live`]) v[`c${k}`] = NONE;
        }
      }
    },

    targets(state) {
      const v = state.stageVars, out = [];
      for (let k = 0; k < SLOTS; k++) {
        if (v[`c${k}`] !== STAND && v[`c${k}`] !== GROW) continue;
        const [x, y] = footOf(state, k), h = heightOf(state, k);
        out.push({ id: `c${k}`, x1: x, y1: y - 12, x2: x, y2: y - h + 20, r: 30 * (v[`c${k}s`] / 100) + 6 });
      }
      return out;
    },

    hit(state, _stage, id, by, hb, facing) {
      const v = state.stageVars, now = state.frame, k = Number(id.slice(1));
      if (!(k >= 0 && k < SLOTS) || id !== `c${k}`) throw new Error(`desert: hit on unknown target ${id}`);
      if (v[`c${k}`] !== STAND && v[`c${k}`] !== GROW) return;
      const [fx] = footOf(state, k);
      const dir = by.x < fx ? 1 : by.x > fx ? -1 : facing;
      v[`c${k}hp`] -= hb.damage; v[`c${k}hit`] = now; v[`c${k}hitDir`] = dir;
      if (v[`c${k}hp`] > 0) return;
      // snapped: the top flies off away from the hitter, harder the harder the last blow
      const [, fy] = footOf(state, k), h = heightOf(state, k), push = Math.min(20, 10 + hb.damage * 0.5);
      v[`c${k}`] = SNAPPED; v[`c${k}t`] = now; v[`c${k}snapH`] = Math.round(h * 0.28);
      Object.assign(v, { [`k${k}x`]: fx, [`k${k}y`]: fy - h * 0.6, [`k${k}vx`]: dir * push, [`k${k}vy`]: -11, [`k${k}live`]: 1, [`k${k}by`]: by.slot, [`k${k}end`]: -1 });
      stageFx(state, "sparks", fx, fy - h * 0.28, 10, "#329854");
    },

    danger,
  };

  const spawnAt = (x, facing) => ({ x, y: topAt(ground, x), facing });

  return {
    stage: {
      platforms,
      ledges: [
        { x: LEFT, y: topAt(ground, LEFT), side: -1, platform: 0 },
        { x: RIGHT, y: topAt(ground, RIGHT), side: 1, platform: 0 },
      ],
      blast: BLAST,
      camera: { left: BLAST.left + 200, right: BLAST.right - 200, top: BLAST.top + 150, bottom: BLAST.bottom - 150, minWidth: 1800 },
      spawns: [spawnAt(-380, 1), spawnAt(400, -1), spawnAt(-150, 1), spawnAt(130, -1)],
      respawn: { x: 0, y: -680 },
    },
    script,
    shared: { ground, SLAB, SLAB_I, CACTUS, SLOTS, STIR_T, GROW_T, SHRIVEL_T, NONE, STIR, GROW, STAND, SNAPPED, HP, footOf, heightOf, chunkAt, slabAt },
  };
}

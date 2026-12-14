// SKYLINE: three rooftops and the monster whose arm reaches into the city. World = (pad - (679, 325)) * 1.7, so the
// tall middle roof is y 0.
//
// - Every so often the ground rumbles (its footsteps), the arm reaches in over one of the outer buildings (never the middle one), hovers with its
//   claws raised, and slams down: whoever is on that roof is thrown, the building crumbles and sinks out of the
//   bottom of the screen. After a while it rises back up from below.
// - Hit the claw while it hovers and it flinches; hit it enough and it pulls back, sparing the building.
// - Window washers' gondolas ride up and down the faces of the middle and right towers: floors between the roofs.
//
// Deterministic: only `api`, whole-degree trig, stageVars. What draw.js also needs goes out in `shared`.
export default function make(api) {
  const { sinDeg, cosDeg, topAt, stageHit, stageFx } = api;

  const BOTTOM = 1900;
  const BLDS = [
    { x1: -937, x2: -515, top: [[-937, 543], [-760, 542], [-728, 540], [-716, 331], [-700, 331], [-515, 334]] },
    { x1: -284, x2: 288, top: [[-284, -8], [-260, -2], [-200, 4], [-40, 5], [60, 6], [245, -10], [288, -20]] },
    { x1: 612, x2: 1068, top: [[612, 173], [756, 184], [1008, 181], [1068, 171]] },
  ].map((b) => ({ ...b, y: Math.min(...b.top.map((p) => p[1])), solid: true, bottom: BOTTOM }));
  // where the claw lands on each: the middle of its widest roof
  const AIM = [{ x: -800 }, { x: 0 }, { x: 840 }].map((a, k) => ({ x: a.x, y: topAt(BLDS[k], a.x) }));

  // the gondolas: which building each hangs from, its top stop, how far down it rides, how slowly
  const GONDOLAS = [
    { x1: -440, x2: -300, y: 100, drop: 240, period: 660, phase: 0, on: 1 },
    { x1: 450, x2: 590, y: 60, drop: 250, period: 600, phase: 300, on: 2 },
  ];
  const G0 = BLDS.length;

  const platforms = [...BLDS, ...GONDOLAS.map((g) => ({ x1: g.x1, x2: g.x2, y: g.y }))];
  const BLAST = { left: -1600, right: 1730, top: -1150, bottom: 1150 };

  // The building's life: standing, crumbling (sinks, shaking, then gives way), gone, rising back.
  const UP = 0, CRUMBLE = 1, GONE = 2, RISE = 3;
  const T = { crumble: 42, gone: 540, rise: 210, depth: 1500 };

  function buildingOffset(v, k, now) {
    const s = v[`b${k}`], t = now - v[`b${k}T`];
    if (s === CRUMBLE) return { dx: (t % 4 < 2 ? -1 : 1) * (6 - t / 8), dy: t * t * 0.07 };
    if (s === GONE) return { dx: 0, dy: T.depth, off: true };
    if (s === RISE) { const k1 = 1 - Math.min(1, t / T.rise); return { dx: 0, dy: T.depth * k1 * k1 * k1 }; }
    return { dx: 0, dy: 0 };
  }

  const gondolaDy = (g, now) => g.drop * (1 - cosDeg(Math.floor(((now + g.phase) * 360) / g.period) % 360)) / 2;

  // The monster's attack: rumbling footsteps, the arm reaching in, hovering (the claw can be hit), the slam, holding
  // on while the building goes, pulling back. FLINCH: beaten off, it jerks up and away.
  const WAIT = 0, RUMBLE = 1, REACH = 2, HOVER = 3, SLAM = 4, CRUSH = 5, LEAVE = 6, FLINCH = 7;
  const MON = { rumble: 100, reach: 50, hover: 110, slam: 8, crush: 40, leave: 60, flinch: 50, hp: 34, high: 520, lift: 90 };
  // The drawn arm turned so its claws point down (`turn` degrees), mirrored when it comes from the left. The claw's
  // tips sit `tip` below and `tipX` beside the hand's anchor; the arm runs off along `dir`.
  const ARM = { anchor: [-640, -60], turn: 145, tip: 170, tipX: 26, dir: [cosDeg(354), sinDeg(354)], reach: 1700 };

  // Where the hand's anchor is: x, y, the side it comes from (1 right, -1 left), or null when it isn't in the city.
  function clawAt(v, now) {
    if (v.mon === WAIT || v.mon === RUMBLE) return null;
    const k = v.target, m = v.side, aim = AIM[k], t = now - v.monT;
    const x = aim.x - ARM.tipX * m, rest = aim.y - MON.high + sinDeg((now * 4) % 360) * 10;
    const away = (d) => ({ x: x + ARM.dir[0] * m * d, y: rest + ARM.dir[1] * d });
    switch (v.mon) {
      case REACH: { const e = 1 - t / MON.reach; return { ...away(ARM.reach * e * e), side: m }; }
      case HOVER: {
        const up = t > MON.hover - 35 ? (MON.lift * (t - (MON.hover - 35))) / 35 : 0;
        const struck = now - v.monStruck, jerk = struck < 12 ? (12 - struck) * 4 : 0;
        return { x: x + (struck < 12 ? (struck % 4 < 2 ? -6 : 6) : 0), y: rest - up - jerk, side: m };
      }
      case SLAM: { const e = t / MON.slam; const y0 = rest - MON.lift; return { x, y: y0 + (aim.y - ARM.tip - y0) * e * e, side: m }; }
      case CRUSH: { const o = buildingOffset(v, k, now); return { x: x + o.dx, y: aim.y - ARM.tip + Math.min(o.dy, 260), side: m }; }
      case LEAVE: { const e = t / MON.leave; const p = { x, y: aim.y - ARM.tip + 120 }; return { x: p.x + ARM.dir[0] * m * ARM.reach * e * e, y: p.y + ARM.dir[1] * ARM.reach * e * e - 200 * e, side: m }; }
      case FLINCH: { const e = t / MON.flinch; return { x: x + ARM.dir[0] * m * ARM.reach * e * e, y: rest - 140 * Math.min(1, e * 4) + ARM.dir[1] * ARM.reach * e * e, side: m }; }
      default: throw new Error(`skyline: monster in unknown phase ${v.mon}`);
    }
  }

  const live = (f) => f.action !== "dead" && f.action !== "respawn" && f.stocks > 0;
  const roll = (state, salt, n) => {
    const h = ((state.seed * 2654435761) ^ (salt * 40503 + 977)) >>> 0;
    return ((h ^ (h >>> 13)) * 1274126177 >>> 0) % n;
  };
  const allUp = (v) => v.b0 === UP && v.b1 === UP && v.b2 === UP;

  // The slam lands: the roof's riders are thrown up and off, the city shakes, dust bursts along the roof.
  function slam(state) {
    const v = state.stageVars, k = v.target, b = BLDS[k], aim = AIM[k];
    stageFx(state, "shake", aim.x, aim.y, 0, undefined, 1);
    for (let x = b.x1 + 40; x < b.x2; x += 90) stageFx(state, "smoke", x, topAt(b, x), 6);
    stageFx(state, "sparks", aim.x, aim.y - 20, 14);
    for (const f of state.fighters) {
      if (!live(f) || f.x < b.x1 - 50 || f.x > b.x2 + 50) continue;
      const top = topAt(b, f.x);
      if (f.y < top - 300 || f.y > top + 40) continue;
      const out = f.x >= aim.x ? 1 : -1;
      stageHit(state, f, { x: f.x, y: f.y - 40, damage: 18, angle: out > 0 ? 62 : 118, base: 72, growth: 72, fx: "heavy" });
    }
    v[`b${k}`] = CRUMBLE; v[`b${k}T`] = state.frame;
  }

  function danger(state, x, y) {
    const v = state.stageVars;
    let d = 0;
    if (v.mon >= RUMBLE && v.mon <= CRUSH) {
      const b = BLDS[v.target];
      if (x > b.x1 - 60 && x < b.x2 + 60 && y < topAt(b, x) + 60 && y > topAt(b, x) - 600) d += v.mon >= HOVER ? 5 : 2;
    }
    BLDS.forEach((b, k) => { if (v[`b${k}`] === CRUMBLE && x > b.x1 - 20 && x < b.x2 + 20 && y < topAt(b, x) + 300) d += 4; });
    return d;
  }

  const script = {
    init: () => ({
      b0: UP, b0T: 0, b1: UP, b1T: 0, b2: UP, b2T: 0,
      mon: WAIT, monT: 0, monHp: MON.hp, monStruck: -100, target: 1, side: 1, attacks: 0, next: 660,
    }),

    place(state, _stage, i) {
      const v = state.stageVars, now = state.frame;
      if (i < G0) return buildingOffset(v, i, now);
      const g = GONDOLAS[i - G0], o = buildingOffset(v, g.on, now);
      return { dx: o.dx, dy: o.dy + gondolaDy(g, now), off: o.off };
    },

    step(state) {
      const v = state.stageVars, now = state.frame, t = now - v.monT;
      const go = (phase) => { v.mon = phase; v.monT = now; };

      if (v.mon === WAIT && now >= v.next && allUp(v)) {
        // the outer buildings only: the center one always stands
        v.target = roll(state, v.attacks * 2 + 1, 2) ? 2 : 0;
        v.side = v.target === 0 ? -1 : 1;
        v.monHp = MON.hp; v.attacks++;
        go(RUMBLE);
      } else if (v.mon === RUMBLE) {
        // footsteps, closer each time
        if (t % 30 === 0) stageFx(state, "shake", AIM[v.target].x, AIM[v.target].y, 0, undefined, 0.25 + t / 300);
        if (t >= MON.rumble) go(REACH);
      } else if (v.mon === REACH && t >= MON.reach) go(HOVER);
      else if (v.mon === HOVER && t >= MON.hover) go(SLAM);
      else if (v.mon === SLAM && t >= MON.slam) { slam(state); go(CRUSH); }
      else if (v.mon === CRUSH && t >= MON.crush) go(LEAVE);
      else if ((v.mon === LEAVE && t >= MON.leave) || (v.mon === FLINCH && t >= MON.flinch)) { go(WAIT); v.next = now + 540 + roll(state, v.attacks * 7 + 3, 360); }

      BLDS.forEach((b, k) => {
        const s = `b${k}`, bt = now - v[`${s}T`];
        if (v[s] === CRUMBLE) {
          if (bt % 5 === 0) stageFx(state, "smoke", b.x1 + ((bt * 53) % (b.x2 - b.x1)), topAt(b, b.x1) + 120 + bt * 4, 5);
          if (bt >= T.crumble) { v[s] = GONE; v[`${s}T`] = now; }
        } else if (v[s] === GONE && bt >= T.gone) { v[s] = RISE; v[`${s}T`] = now; }
        else if (v[s] === RISE) {
          if (bt % 20 === 0 && bt < T.rise - 20) stageFx(state, "shake", (b.x1 + b.x2) / 2, 400, 0, undefined, 0.35);
          if (bt >= T.rise) { v[s] = UP; v[`${s}T`] = now; stageFx(state, "smoke", b.x1, topAt(b, b.x1), 6); stageFx(state, "smoke", b.x2, topAt(b, b.x2), 6); }
        }
      });
    },

    targets(state) {
      const v = state.stageVars;
      if (v.mon !== HOVER && !(v.mon === REACH && state.frame - v.monT > MON.reach / 2)) return [];
      const c = clawAt(v, state.frame);
      const hx = c.x + ARM.tipX * c.side;
      return [{ id: "claw", x1: hx, y1: c.y - 40, x2: hx, y2: c.y + 110, r: 100 }];
    },

    hit(state, _stage, id, _by, hb) {
      if (id !== "claw") throw new Error(`skyline: hit on unknown target ${id}`);
      const v = state.stageVars;
      if (v.mon !== HOVER && v.mon !== REACH) return;
      v.monHp -= hb.damage;
      v.monStruck = state.frame;
      if (v.monHp <= 0) {
        const c = clawAt(v, state.frame);
        stageFx(state, "sparks", c.x, c.y + 80, 16);
        v.mon = FLINCH; v.monT = state.frame;
      }
    },

    danger,
  };

  const spawnAt = (k, x, facing) => ({ x, y: topAt(BLDS[k], x), facing });
  const ledges = [];
  BLDS.forEach((b, k) => {
    ledges.push({ x: b.x1, y: topAt(b, b.x1), side: -1, platform: k });
    ledges.push({ x: b.x2, y: topAt(b, b.x2), side: 1, platform: k });
  });

  return {
    stage: {
      platforms,
      ledges,
      blast: BLAST,
      camera: { left: BLAST.left + 220, right: BLAST.right - 220, top: BLAST.top + 180, bottom: BLAST.bottom - 150, minWidth: 1900 },
      spawns: [spawnAt(1, -150, 1), spawnAt(1, 150, -1), spawnAt(0, -850, 1), spawnAt(2, 850, -1)],
      respawn: { x: 0, y: -520 },
    },
    script,
    shared: { BLDS, AIM, GONDOLAS, G0, ARM, MON, T, BOTTOM, phases: { WAIT, RUMBLE, REACH, HOVER, SLAM, CRUSH, LEAVE, FLINCH }, life: { UP, CRUMBLE, GONE, RISE }, clawAt, buildingOffset },
  };
}

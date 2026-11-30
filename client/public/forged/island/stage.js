// ISLAND: a grassy island in the sea, two palms, loose rocks stacked at each end. World = (pad - (780, 570)) * 1.3,
// so y 0 is the top of the grass hump and the sea is at y 440.
//
// - The palms sway; their crowns are floors. Hit a trunk and it shakes a coconut loose: it bonks whoever is under it,
//   bounces, rolls downhill and hits whoever it rolls into, and drops off the end into the sea. They grow back.
// - The top rock at each end is loose: blows on it crack it, and it breaks off and drops into the sea, spiking whoever
//   is under it; the island is shorter until a wave brings it back (on the left, a lower step shows under it).
// - Every so often the sea swells on one side and a big wave rolls across the island, sweeping everyone it catches
//   toward the far side (stand on a palm crown to ride it out); it shakes coconuts down and puts fallen rocks back.
// - The sea is water: you sink slowly in it and can still jump out, until you sink past the blast line.
export default function make(api) {
  const { sinDeg, topAt, stageHit, clamp } = api;

  const SEA = 440;
  const ground = {
    x1: -525, x2: 497, y: 0, solid: true, bottom: 480,
    top: [[-525, 88], [-488, 80], [-455, 67], [-423, 51], [-390, 43], [-358, 34], [-325, 27], [-293, 18], [-260, 12], [-195, 4], [-117, 3], [-52, 1], [-20, 0], [78, 0], [111, 3], [143, 8], [176, 14], [208, 20], [241, 26], [273, 35], [306, 44], [338, 52], [371, 57], [403, 68], [436, 79], [468, 95], [497, 101]],
  };
  const ROCKS = [
    { x1: -702, x2: -525, top: 88, bottom: 299, side: -1, plat: 1, hp: 36 },
    { x1: 497, x2: 693, top: 101, bottom: 396, side: 1, plat: 2, hp: 36 },
  ];
  const STEP = { x1: -650, x2: -525, y: 292 };
  // trunk foot and top, the crown's floor, and where the coconuts hang (offsets from the trunk top)
  const PALMS = [
    { foot: [-357, 26], head: [-331, -183], crown: { x1: -425, x2: -250, y: -206 } },
    { foot: [179, 13], head: [210, -170], crown: { x1: 112, x2: 300, y: -196 } },
  ];
  const NUTS = [[-16, 12], [12, 16], [-2, 28]];
  const NUT_R = 12, NUT_REGROW = 480;

  const rockPlat = (r) => ({ x1: r.x1, x2: r.x2, y: r.top, solid: true, bottom: r.bottom });
  const platforms = [
    ground,
    rockPlat(ROCKS[0]),
    { x1: ROCKS[1].x1, x2: ROCKS[1].x2, y: 101, top: [[497, 101], [693, 108]], solid: true, bottom: ROCKS[1].bottom },
    { x1: STEP.x1, x2: STEP.x2, y: STEP.y, solid: true, bottom: 480 },
    { x1: PALMS[0].crown.x1, x2: PALMS[0].crown.x2, y: PALMS[0].crown.y },
    { x1: PALMS[1].crown.x1, x2: PALMS[1].crown.x2, y: PALMS[1].crown.y },
  ];
  const STEP_I = 3, CROWN_I = [4, 5];
  const BLAST = { left: -1450, right: 1450, top: -1250, bottom: 720 };

  // The wave: every PERIOD frames from FIRST, alternating sides. It swells far out for WARN frames, then runs across.
  const WAVE = { first: 1200, period: 1320, warn: 150, start: 1500, swellTo: 1305, speed: 14, len: 560, end: 1650, crest: SEA - 510 };
  function waveAt(frame) {
    if (frame < WAVE.first) return null;
    const n = Math.floor((frame - WAVE.first) / WAVE.period), t = (frame - WAVE.first) % WAVE.period;
    const dir = n % 2 ? -1 : 1;
    let s, h;
    if (t < WAVE.warn) { s = -WAVE.start + ((WAVE.start - WAVE.swellTo) * t) / WAVE.warn; h = 40 + (210 * t) / WAVE.warn; }
    else {
      s = -WAVE.swellTo + WAVE.speed * (t - WAVE.warn);
      if (s > WAVE.end) return null;
      const full = SEA - WAVE.crest;
      h = s < -850 ? 250 + ((full - 250) * (s + WAVE.swellTo)) / (WAVE.swellTo - 850) : s <= 700 ? full : Math.max(0, full - (s - 700) * 0.55);
    }
    return { n, t, dir, front: dir * s, h, running: t >= WAVE.warn };
  }
  // How far along the wave's body x is (0 its back, 1 the crest, past 1 its front face), and the water's top there.
  function waveU(w, x) { return (w.dir * (x - w.front) + WAVE.len) / WAVE.len; }
  function waveShape(u) {
    if (u < 0 || u > 1.08) return 0;
    // a long rounded swell behind, the crest, then the face breaking down in front
    if (u <= 0.85) { const k = u / 0.85; return k * k * (3 - 2 * k); }
    if (u <= 1) return 1;
    const k = (u - 1) / 0.08;
    return 1 - k * k;
  }
  const waveTop = (w, x) => SEA - w.h * waveShape(waveU(w, x));

  // How far a palm's crown is pushed sideways: a sway, a shake when its trunk is hit, a bow as the wave goes by.
  function palmLean(v, frame, k) {
    let lean = sinDeg(Math.round(frame * 0.8 + k * 140)) * 7;
    const st = frame - v[`p${k}T`];
    if (st >= 0 && st < 24) lean += sinDeg(st * 40) * (24 - st) * 0.9 * v[`p${k}D`];
    const w = waveAt(frame);
    if (w && w.running) {
      const u = waveU(w, PALMS[k].foot[0]);
      if (u > -0.3 && u < 1.6) lean += w.dir * 46 * (u < 1 ? (u + 0.3) / 1.3 : (1.6 - u) / 0.6);
    }
    return lean;
  }

  // Rock state: 0 in place, 1 falling, 2 in the sea, 3 rising back on a wave.
  const RISE = 48;
  function rockDy(v, frame, k) {
    const s = v[`r${k}`];
    if (s === 1) return v[`r${k}Y`];
    if (s === 3) { const t = Math.min(1, (frame - v[`r${k}T`]) / RISE); return 560 * (1 - t) * (1 - t); }
    return s === 2 ? 900 : 0;
  }

  const live = (f) => f.action !== "dead" && f.action !== "respawn" && f.stocks > 0;
  function splash(v, x, size, frame) {
    const i = v.splashN % 6;
    v[`s${i}x`] = x; v[`s${i}t`] = frame; v[`s${i}k`] = size; v.splashN++;
  }

  // Where a coconut can rest or roll at x: the island's top, or a rock that's in place; null over the water.
  function floorAt(v, x) {
    if (x >= ground.x1 && x <= ground.x2) return topAt(ground, x);
    for (let k = 0; k < 2; k++) if (v[`r${k}`] === 0 && x >= ROCKS[k].x1 && x <= ROCKS[k].x2) return topAt(platforms[ROCKS[k].plat], x);
    if (v.r0 !== 0 && x >= STEP.x1 && x < STEP.x2) return STEP.y;
    return null;
  }

  // Coconut c (0-2 the left palm, 3-5 the right): 0 hanging, 1 loose, 2 gone.
  function nutHome(c) {
    const p = PALMS[c < 3 ? 0 : 1], o = NUTS[c % 3];
    return [p.head[0] + o[0], p.head[1] + o[1]];
  }
  function dropNut(v, frame, k, dir) {
    for (let j = 0; j < 3; j++) {
      const c = k * 3 + j;
      if (v[`c${c}`] !== 0) continue;
      const [x, y] = nutHome(c);
      v[`c${c}`] = 1; v[`c${c}x`] = x + palmLean(v, frame, k); v[`c${c}y`] = y; v[`c${c}vx`] = dir * (1.2 + j * 0.6); v[`c${c}vy`] = -2;
      v[`c${c}id`]++; v[`c${c}T`] = frame; v[`c${c}g`] = 0;
      return;
    }
  }

  function stepNut(state, c) {
    const v = state.stageVars, now = state.frame, key = `c${c}`;
    let x = v[`${key}x`], y = v[`${key}y`], vx = v[`${key}vx`], vy = v[`${key}vy`];
    const fl = floorAt(v, x);
    if (v[`${key}g`] && fl !== null) {
      // rolling along the ground, downhill faster
      const g = (floorAt(v, x + 4) ?? fl) - (floorAt(v, x - 4) ?? fl);
      vx += g * 0.05;
      if (Math.abs(vx) < 1.4) vx = vx < 0 ? -1.4 : 1.4;
      vx = clamp(vx, -13, 13);
      x += vx; y = (floorAt(v, x) ?? fl) - NUT_R;
    } else {
      v[`${key}g`] = 0;
      vy = Math.min(16, vy + 0.55); x += vx; y += vy;
      const f2 = floorAt(v, x);
      if (f2 !== null && vy > 0 && y + NUT_R >= f2 && y + NUT_R - vy <= f2 + 4) {
        y = f2 - NUT_R;
        if (vy > 5) vy = -vy * 0.4; else { vy = 0; v[`${key}g`] = 1; }
      }
    }
    const w = waveAt(now);
    if (w && w.running && y > waveTop(w, x) && waveU(w, x) > 0.2) vx = w.dir * 10;
    if (y > SEA) { splash(v, x, 0.5, now); v[key] = 2; v[`${key}T`] = now; return; }
    v[`${key}x`] = x; v[`${key}y`] = y; v[`${key}vx`] = vx; v[`${key}vy`] = vy;
    const speed = Math.abs(vx) + Math.abs(vy);
    if (speed < 4) return;
    for (const f of state.fighters) {
      const hk = `${key}h${f.slot}`;
      if (!live(f) || v[hk] === v[`${key}id`] || Math.abs(f.x - x) > 34 || y < f.y - 125 || y > f.y + 8) continue;
      const falling = !v[`${key}g`] && vy > 3;
      const ok = falling
        ? stageHit(state, f, { x, y, damage: 8, angle: f.x >= x ? 70 : 110, base: 45, growth: 45, fx: "heavy" })
        : stageHit(state, f, { x, y, damage: 6, angle: vx > 0 ? 40 : 140, base: 50, growth: 40, fx: "hit" });
      if (ok) { v[hk] = v[`${key}id`]; if (falling) { v[`${key}vy`] = -5; v[`${key}vx`] = f.x >= x ? -2 : 2; } }
    }
  }

  function danger(state, x, y) {
    const v = state.stageVars, now = state.frame;
    let d = 0;
    const w = waveAt(now);
    if (w) {
      if (!w.running && w.t > 50 && y > -60) d += 2;
      if (w.running) { const u = waveU(w, x); if (u > -1.2 && u < 1.1 && y > WAVE.crest - 30) d += 4; }
    }
    for (let k = 0; k < 2; k++) {
      const r = ROCKS[k];
      if (v[`r${k}`] === 1 && x > r.x1 - 30 && x < r.x2 + 30 && y > r.top + v[`r${k}Y`]) d += 3;
      if (v[`r${k}`] === 0 && v[`r${k}Hp`] <= 12 && x > r.x1 && x < r.x2 && y <= r.top + 5) d += 1;
    }
    for (let c = 0; c < 6; c++) if (v[`c${c}`] === 1 && Math.abs(x - v[`c${c}x`]) < 90 && y > v[`c${c}y`] - 20) d += 2;
    if (y > SEA) d += 2;
    return d;
  }

  const script = {
    init() {
      const v = { splashN: 0, p0T: -100, p0D: 1, p1T: -100, p1D: 1 };
      for (let k = 0; k < 2; k++) Object.assign(v, { [`r${k}`]: 0, [`r${k}Hp`]: ROCKS[k].hp, [`r${k}T`]: -1000, [`r${k}Y`]: 0, [`r${k}Vy`]: 0, [`r${k}St`]: -100, [`r${k}Sp`]: 0 });
      for (let c = 0; c < 6; c++) Object.assign(v, { [`c${c}`]: 0, [`c${c}x`]: 0, [`c${c}y`]: 0, [`c${c}vx`]: 0, [`c${c}vy`]: 0, [`c${c}id`]: 0, [`c${c}T`]: 0, [`c${c}g`]: 0 });
      for (let i = 0; i < 6; i++) Object.assign(v, { [`s${i}x`]: 0, [`s${i}t`]: -1000, [`s${i}k`]: 0 });
      return v;
    },

    place(state, _stage, i) {
      const v = state.stageVars, now = state.frame;
      if (i === 1 || i === 2) {
        const k = i - 1, s = v[`r${k}`];
        return { dx: 0, dy: rockDy(v, now, k), off: s === 2 || s === 3 };
      }
      if (i === STEP_I) return { dx: 0, dy: 0, off: v.r0 === 0 || v.r0 === 3 };
      const k = CROWN_I.indexOf(i);
      if (k >= 0) return { dx: palmLean(v, now, k), dy: 0 };
      return null;
    },

    step(state) {
      const v = state.stageVars, now = state.frame;
      const w = waveAt(now), wPrev = waveAt(now - 1);

      // coconuts
      for (let c = 0; c < 6; c++) {
        if (v[`c${c}`] === 1) stepNut(state, c);
        else if (v[`c${c}`] === 2 && now - v[`c${c}T`] >= NUT_REGROW) v[`c${c}`] = 0;
      }

      // the rocks
      for (let k = 0; k < 2; k++) {
        const r = ROCKS[k], key = `r${k}`;
        if (v[key] === 1) {
          v[`${key}Vy`] = Math.min(20, v[`${key}Vy`] + 0.6);
          v[`${key}Y`] += v[`${key}Vy`];
          const dy = v[`${key}Y`];
          if (!v[`${key}Sp`] && r.top + dy > SEA - 40) { v[`${key}Sp`] = 1; splash(v, (r.x1 + r.x2) / 2, 1.6, now); }
          for (const f of state.fighters) {
            const hk = `${key}h${f.slot}`;
            if (!live(f) || v[hk] === v[`${key}T`] || f.x < r.x1 - 20 || f.x > r.x2 + 20) continue;
            if (f.y < r.top + dy + 20 || f.y - 110 > r.bottom + dy) continue;
            if (stageHit(state, f, { x: f.x, y: r.bottom + dy, damage: 13, angle: 270, base: 40, growth: 55, fx: "heavy" })) v[hk] = v[`${key}T`];
          }
          if (dy > 900) { v[key] = 2; v[`${key}T`] = now; }
        } else if (v[key] === 2 && w && w.running && wPrev && waveU(w, (r.x1 + r.x2) / 2) >= 0.9 && waveU(wPrev, (r.x1 + r.x2) / 2) < 0.9) {
          v[key] = 3; v[`${key}T`] = now;
        } else if (v[key] === 3 && now - v[`${key}T`] >= RISE) {
          v[key] = 0; v[`${key}Hp`] = r.hp; v[`${key}Y`] = 0;
          // whoever is where the rock settles is shoved out of it
          for (const f of state.fighters) {
            if (!live(f) || f.x < r.x1 - 10 || f.x > r.x2 + 10 || f.y <= r.top + 2 || f.y - 110 > r.bottom) continue;
            stageHit(state, f, { x: f.x, y: f.y, damage: 4, angle: r.side < 0 ? 120 : 60, base: 90, growth: 10, fx: "hit" });
          }
        }
      }

      // the wave
      if (w && w.running) {
        for (let k = 0; k < 2; k++) {
          const x = PALMS[k].foot[0];
          if (wPrev && waveU(w, x) >= 0.85 && waveU(wPrev, x) < 0.85) dropNut(v, now, k, w.dir);
        }
        for (const f of state.fighters) {
          if (!live(f)) continue;
          const u = waveU(w, f.x);
          if (u < 0.25 || u > 1.08 || f.y < waveTop(w, f.x) + 15) continue;
          const hk = `wh${f.slot}`;
          if (v[hk] !== w.n + 1 && stageHit(state, f, { x: f.x, y: f.y - 40, damage: 4, angle: w.dir > 0 ? 35 : 145, base: 75, growth: 32, fx: "hit" })) v[hk] = w.n + 1;
          if (!f.grounded) f.vx = clamp(f.vx + w.dir * 0.6, -14, 14);
        }
      }

      // the sea: sinking slowly, a splash going in
      for (const f of state.fighters) {
        if (!live(f)) continue;
        const wet = `wet${f.slot}`;
        if (f.y > SEA + 20) {
          if (!v[wet]) { v[wet] = 1; splash(v, f.x, 1, now); }
          if (f.vy > 3.5) f.vy = 3.5;
          f.vx *= 0.95;
        } else if (f.y < SEA - 10) v[wet] = 0;
      }
    },

    targets(state) {
      const v = state.stageVars, now = state.frame, out = [];
      for (let k = 0; k < 2; k++) {
        const p = PALMS[k], lean = palmLean(v, now, k);
        out.push({ id: `palm${k}`, x1: p.foot[0], y1: p.foot[1] - 30, x2: p.head[0] + lean * 0.6, y2: p.head[1] + 50, r: 26 });
        if (v[`r${k}`] !== 0) continue;
        const r = ROCKS[k], y = r.top + 40;
        out.push({ id: `rock${k}`, x1: r.x1 + 25, y1: y, x2: r.x2 - 25, y2: y, r: 45 });
        const ox = r.side < 0 ? r.x1 + 10 : r.x2 - 10;
        out.push({ id: `rockface${k}`, x1: ox, y1: r.top + 60, x2: ox, y2: r.bottom - 30, r: 30 });
      }
      return out;
    },

    hit(state, _stage, id, by, hb, facing) {
      const v = state.stageVars, now = state.frame;
      if (id === "palm0" || id === "palm1") {
        const k = id === "palm0" ? 0 : 1;
        // only one shake (and one coconut) per short while, however many hitboxes land
        if (now - v[`p${k}T`] < 10) return;
        const dir = by.x < PALMS[k].foot[0] ? 1 : by.x > PALMS[k].foot[0] ? -1 : facing;
        v[`p${k}T`] = now; v[`p${k}D`] = dir;
        dropNut(v, now, k, dir);
        return;
      }
      const k = id === "rock0" || id === "rockface0" ? 0 : id === "rock1" || id === "rockface1" ? 1 : -1;
      if (k < 0) throw new Error(`island: hit on unknown target ${id}`);
      const key = `r${k}`;
      if (v[key] !== 0) return;
      v[`${key}Hp`] -= hb.damage;
      v[`${key}St`] = now;
      if (v[`${key}Hp`] <= 0) { v[key] = 1; v[`${key}T`] = now; v[`${key}Y`] = 0; v[`${key}Vy`] = -3; v[`${key}Sp`] = 0; }
    },

    danger,
  };

  const spawnAt = (x, facing) => ({ x, y: topAt(ground, x), facing });
  return {
    stage: {
      platforms,
      ledges: [
        { x: ROCKS[0].x1, y: ROCKS[0].top, side: -1, platform: 1 },
        { x: ROCKS[1].x2, y: 108, side: 1, platform: 2 },
        { x: ground.x1, y: topAt(ground, ground.x1), side: -1, platform: 0 },
        { x: ground.x2, y: topAt(ground, ground.x2), side: 1, platform: 0 },
        { x: STEP.x1, y: STEP.y, side: -1, platform: STEP_I },
      ],
      blast: BLAST,
      camera: { left: -1250, right: 1250, top: -1050, bottom: 580, minWidth: 1900 },
      spawns: [spawnAt(-420, 1), spawnAt(380, -1), spawnAt(-160, 1), spawnAt(130, -1)],
      respawn: { x: 0, y: -620 },
    },
    script,
    shared: { SEA, ground, ROCKS, STEP, PALMS, NUTS, NUT_R, WAVE, CROWN_I, waveAt, waveU, waveTop, palmLean, rockDy, nutHome, RISE },
  };
}

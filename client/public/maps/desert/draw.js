// DESERT, drawn live from the maker's strokes (art/strokes.json, cut into `rest` the mesa, `float` the slab and
// `cactus` their cactus). Every cactus on the map is their cactus, moved to where stage.js grew it, sized, maybe
// mirrored, and grown up out of the sand; snapped, the drawing is cut in two and its top flies off spinning.
// Behind it all, a desert sky made from the drawing (art/sky.webp).
//
// Render only. What the sim decided is in state.stageVars and state.platOffsets; where things are comes from
// stage.js through kit.shared, so what's drawn is where it hits.
export default function make(kit) {
  const { marker, piece, shift, colorIn, wash, PEN } = kit;
  const { ground, SLAB, SLAB_I, CACTUS, SLOTS, STIR_T, GROW_T, SHRIVEL_T, STIR, GROW, STAND, SNAPPED, HP, footOf, heightOf, chunkAt } = kit.shared;
  const pieces = kit.art["art/strokes.json"], sky = kit.art["art/sky.webp"];
  const C = pieces.cactus;
  const SAND = "#ddb51d", GREEN = "#329854", INSIDE = "#e9f2c8";
  const topAt = (x) => {
    const t = ground.top;
    if (x <= t[0][0]) return t[0][1];
    for (let k = 1; k < t.length; k++) if (x <= t[k][0]) return t[k - 1][1] + ((t[k][1] - t[k - 1][1]) * (x - t[k - 1][0])) / (t[k][0] - t[k - 1][0]);
    return t[t.length - 1][1];
  };
  const [FX, FY] = CACTUS.foot;
  const DRAWN_H = FY - Math.min(...C.strokes.flatMap((s) => s.p.map((p) => p[1])));

  // Spines: little black ticks sticking out along the cactus's outline (the drawing's is smooth; these say "ouch").
  const SPINES = [];
  C.strokes.forEach((s) => {
    for (let i = 2; i < s.p.length - 1; i += 3) {
      const [ax, ay] = s.p[i - 1], [bx, by] = s.p[i + 1], len = Math.hypot(bx - ax, by - ay) || 1;
      const nx = -(by - ay) / len, ny = (bx - ax) / len, [x, y] = s.p[i];
      if (FY - y < 14) continue;
      const side = i % 2 ? 1 : -1;
      SPINES.push([[x + nx * side * 7, y + ny * side * 7], [x + nx * side * 17, y + ny * side * 17 - 3]]);
    }
  });

  // Their cactus through `at`, with its spines.
  function cactus(ctx, at, tick, seed, alpha = 1) {
    ctx.save(); ctx.globalAlpha *= alpha;
    for (const f of C.fills) colorIn(ctx, f.p.map(at), GREEN);
    C.strokes.forEach((s, i) => marker(ctx, s.p.map(at), s.w, GREEN, seed * 100 + i, tick));
    SPINES.forEach((sp, i) => marker(ctx, sp.map(at), 2.4, "black", seed * 100 + 50 + i, tick));
    ctx.restore();
  }

  // A drawn point placed at cactus k's foot: mirrored, sized, stretched up by how far it has grown, tipped by `lean`
  // degrees about the foot.
  function placer(foot, flip, s, grow, lean) {
    const c = Math.cos((lean * Math.PI) / 180), sn = Math.sin((lean * Math.PI) / 180);
    return (p) => {
      const x = (p[0] - FX) * flip * s * (0.55 + 0.45 * grow), y = (p[1] - FY) * s * grow;
      return [foot[0] + x * c - y * sn, foot[1] + x * sn + y * c];
    };
  }

  // A mound of sand heaving where something's about to come up, grains hopping off it, a green tip at the end.
  function stirring(ctx, foot, t, tick, seed) {
    const k = Math.min(1, t / STIR_T), quake = Math.sin(t * 1.3) * 3 * k;
    const r = 30 + 44 * k, h = 12 + 24 * k;
    const [x, y] = foot;
    const pts = [];
    for (let a = 0; a <= 10; a++) pts.push([x + quake - r + (2 * r * a) / 10, y + 4 - Math.sin((a / 10) * Math.PI) * h]);
    ctx.save();
    ctx.beginPath(); pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py))); ctx.closePath();
    ctx.fillStyle = wash(SAND); ctx.fill();
    ctx.restore();
    marker(ctx, pts, 5, SAND, seed, tick);
    ctx.save(); ctx.fillStyle = PEN.yellow;
    for (let i = 0; i < 6; i++) {
      const p = 18 + (i % 3) * 5, u = ((t + i * 7) % p) / p, dir = i % 2 ? 1 : -1;
      ctx.globalAlpha = 1 - u;
      ctx.beginPath(); ctx.arc(x + dir * (8 + u * (14 + i * 4)), y - h - u * 26 + u * u * 22, 3, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
    if (k > 0.55) {
      const tip = (k - 0.55) / 0.45 * 22;
      marker(ctx, [[x + quake - 6, y - h + 6], [x + quake - 6, y - h - tip], [x + quake, y - h - tip - 6], [x + quake + 6, y - h - tip], [x + quake + 6, y - h + 6]], 6, GREEN, seed + 7, tick);
    }
  }

  // Bites hacked into the trunk where it will snap, on the side the blows come from, one more for each chunk of
  // damage, and green bits flying off the latest hit.
  function wounds(ctx, at, hurt, since, dir, flip, tick, seed) {
    const n = Math.ceil(hurt * 3), side = -dir * flip, edge = FX + side * 21;
    for (let i = 0; i < n; i++) {
      const y = FY - DRAWN_H * 0.28 + (i - 1) * 15, depth = 9 + hurt * 9;
      const tri = [[edge + side * 3, y - 7], [edge - side * depth, y], [edge + side * 3, y + 7]].map(at);
      ctx.save(); ctx.beginPath(); tri.forEach(([x, py], j) => (j ? ctx.lineTo(x, py) : ctx.moveTo(x, py))); ctx.closePath();
      ctx.fillStyle = INSIDE; ctx.fill(); ctx.restore();
      marker(ctx, tri, 3, PEN.green, seed + 30 + i, tick);
    }
    if (since < 18) {
      const o = at([edge, FY - DRAWN_H * 0.28]);
      ctx.save(); ctx.fillStyle = wash(GREEN, 0.6); ctx.strokeStyle = PEN.green; ctx.lineWidth = 2.5;
      for (let i = 0; i < 5; i++) {
        const vx = -dir * (3 + (i % 3) * 2), vy = -5 + i * 1.4;
        ctx.globalAlpha = 1 - since / 18;
        ctx.save(); ctx.translate(o[0] + vx * since, o[1] + vy * since + 0.35 * since * since); ctx.rotate(since * 0.4 + i);
        ctx.fillRect(-5, -3, 10, 6); ctx.strokeRect(-5, -3, 10, 6); ctx.restore();
      }
      ctx.restore();
    }
  }

  // The jagged, pale break across the cactus at drawn height `y` (in the drawing's coordinates).
  function breakLine(ctx, at, y, tick, seed) {
    const pts = [];
    for (let i = 0; i <= 6; i++) pts.push(at([FX - 24 + i * 8, y + (i % 2 ? -7 : 5)]));
    ctx.save(); ctx.beginPath(); pts.forEach(([x, py], i) => (i ? ctx.lineTo(x, py) : ctx.moveTo(x, py))); ctx.lineWidth = 10; ctx.strokeStyle = INSIDE; ctx.lineCap = "round"; ctx.stroke(); ctx.restore();
    marker(ctx, pts, 3.5, GREEN, seed, tick);
  }

  // Clip to one side of the line y = `y` through the transform (as a big quad through `at`).
  function clipSide(ctx, at, y, above) {
    const q = above ? [[FX - 400, y], [FX + 400, y], [FX + 400, y - 600], [FX - 400, y - 600]] : [[FX - 400, y], [FX + 400, y], [FX + 400, y + 200], [FX - 400, y + 200]];
    ctx.beginPath(); q.map(at).forEach(([x, py], i) => (i ? ctx.lineTo(x, py) : ctx.moveTo(x, py))); ctx.closePath(); ctx.clip();
  }

  function drawCactus(ctx, state, k, tick) {
    const v = state.stageVars, now = state.frame, p = v[`c${k}`], t = now - v[`c${k}t`];
    if (!p) return;
    const foot = footOf(state, k), s = v[`c${k}s`] / 100, flip = v[`c${k}flip`], seed = 40 + k * 7;
    if (p === STIR) { stirring(ctx, foot, t, tick, seed); return; }
    if (p === GROW || p === STAND) {
      const grow = heightOf(state, k) / (CACTUS.h * s);
      const since = now - v[`c${k}hit`], dir = v[`c${k}hitDir`];
      const hurt = Math.max(0, 1 - v[`c${k}hp`] / HP);
      const shake = since < 16 ? dir * Math.sin(since * 1.9) * (16 - since) * 0.5 : 0;
      const lean = shake + dir * hurt * 6 + Math.sin(now * 0.03 + k) * 0.8;
      const at = placer(foot, flip, s, grow, lean);
      cactus(ctx, at, tick, seed);
      if (p === GROW && t < 14) for (let i = 0; i < 6; i++) {
        const a = Math.PI * (1.05 + i * 0.18), r1 = 30 + t * 4, r2 = r1 + 18;
        marker(ctx, [[foot[0] + Math.cos(a) * r1, foot[1] + Math.sin(a) * r1 * 0.6], [foot[0] + Math.cos(a) * r2, foot[1] + Math.sin(a) * r2 * 0.6]], 4, SAND, seed + 60 + i, tick);
      }
      if (hurt > 0) wounds(ctx, at, hurt, since, dir, flip, tick, seed);
      return;
    }
    // snapped: the stump stays and shrivels into the sand; the top flies
    const snapY = FY - v[`c${k}snapH`] / s;
    const sink = Math.max(0, (t - 40) / (SHRIVEL_T - 40));
    if (sink < 1) {
      const stumpFoot = [foot[0], foot[1] + sink * v[`c${k}snapH`]];
      const at = placer(stumpFoot, flip, s, 1, 0);
      ctx.save(); clipSide(ctx, placer(foot, flip, s, 1, 0), FY + 2, true); clipSide(ctx, at, snapY, false);
      cactus(ctx, at, tick, seed, 1 - sink * 0.4);
      ctx.restore();
      if (sink < 0.9) { ctx.save(); clipSide(ctx, placer(foot, flip, s, 1, 0), FY + 2, true); breakLine(ctx, at, snapY, tick, seed + 80); ctx.restore(); }
    }
    if (v[`k${k}live`]) {
      const c = chunkAt(v, k, t), h = CACTUS.h * s;
      // the chunk's anchor is 0.6 of the way up the cactus
      const anchorY = FY - (0.6 * h) / s;
      const ang = (c.spin * Math.PI) / 180, cs = Math.cos(ang), sn = Math.sin(ang);
      const at = (q) => { const x = (q[0] - FX) * flip * s, y = (q[1] - anchorY) * s; return [c.x + x * cs - y * sn, c.y + x * sn + y * cs]; };
      ctx.save(); clipSide(ctx, at, snapY, true); cactus(ctx, at, tick, seed + 3); ctx.restore();
      breakLine(ctx, at, snapY, tick, seed + 90);
      // speed lines behind it
      const vx = v[`k${k}vx`], vy = v[`k${k}vy`] + 0.9 * t, sp = Math.hypot(vx, vy) || 1;
      for (let i = 0; i < 3; i++) {
        const ox = (-vy / sp) * (i - 1) * 22, oy = (vx / sp) * (i - 1) * 22, back = 50 + i * 8;
        marker(ctx, [[c.x + ox - (vx / sp) * back, c.y + oy - (vy / sp) * back], [c.x + ox - (vx / sp) * (back + 60), c.y + oy - (vy / sp) * (back + 60)]], 4, "black", seed + 95 + i, tick);
      }
    } else if (v[`k${k}end`] > 0 && now - v[`k${k}end`] < 30) {
      // shattered where it landed: green pieces bouncing out
      const u = now - v[`k${k}end`], x0 = v[`k${k}ex`], y0 = v[`k${k}ey`];
      ctx.save(); ctx.globalAlpha = 1 - u / 30; ctx.fillStyle = wash(GREEN, 0.6); ctx.strokeStyle = PEN.green; ctx.lineWidth = 3;
      for (let i = 0; i < 7; i++) {
        const vx = (i - 3) * 2.6, vy = -7 - (i % 3) * 2;
        ctx.save(); ctx.translate(x0 + vx * u, y0 - 12 + vy * u + 0.5 * u * u); ctx.rotate(u * 0.3 + i);
        ctx.beginPath(); ctx.ellipse(0, 0, 11, 6, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.restore();
      }
      ctx.restore();
    }
  }

  // Heat shimmer: a few faint wavy lines rising off the sand.
  function shimmer(ctx, now, tick) {
    ctx.save();
    for (let i = 0; i < 5; i++) {
      const per = 120 + i * 17, u = ((now + i * 41) % per) / per, x = ground.x1 + 120 + ((i * 263) % (ground.x2 - ground.x1 - 240));
      const y = topAt(x) - 30 - u * 130;
      ctx.globalAlpha = 0.35 * Math.sin(u * Math.PI);
      marker(ctx, [[x, y], [x + 10, y - 12], [x, y - 24], [x + 10, y - 36]], 3, "#e9b764", 200 + i, tick);
    }
    ctx.restore();
  }

  return {
    backdrop(ctx, cam) {
      const seen = cam.seen(), w = seen.x2 - seen.x1, h = seen.y2 - seen.y1;
      ctx.fillStyle = kit.PAPER; ctx.fillRect(seen.x1, seen.y1, w, h);
      const sw = Math.max(w, h * (16 / 9)) * 1.06, sh = sw * (9 / 16);
      ctx.drawImage(sky, seen.x1 + (w - sw) / 2 - cam.x * 0.03 * cam.zoom, seen.y1 + (h - sh) / 2 - cam.y * 0.02 * cam.zoom, sw, sh);
    },

    stage(ctx, state) {
      const v = state.stageVars, now = state.frame, tick = Math.floor(now / 7);
      const o = state.platOffsets[SLAB_I] ?? { dx: 0, dy: 0 };

      shimmer(ctx, now, tick);

      // the mesa: sandstone colored in, their streaks over it
      piece(ctx, pieces.rest, (p) => p, tick, 1);

      // the slab's shadow on the sand under it, smaller and fainter the higher it floats
      const sx = (SLAB.x1 + SLAB.x2) / 2 + o.dx;
      if (sx > ground.x1 && sx < ground.x2) {
        const lift = Math.max(0, topAt(sx) - (SLAB.y + o.dy)), k = Math.max(0.35, 1 - lift / 700);
        ctx.save(); ctx.globalAlpha = 0.22 * k; ctx.fillStyle = "#9c7a2a";
        ctx.beginPath(); ctx.ellipse(sx, topAt(sx) + 4, ((SLAB.x2 - SLAB.x1) / 2) * k, 9 * k, 0, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      }

      // cacti on the sand
      for (let k = 0; k < SLOTS; k++) if (!v[`c${k}on`]) drawCactus(ctx, state, k, tick);

      // the slab, drifting, sand trickling off its underside while it moves
      piece(ctx, pieces.float, shift(o.dx, o.dy), tick, 3);
      for (let i = 0; i < 4; i++) {
        const per = 40 + i * 9, u = ((now + i * 13) % per) / per;
        const x = SLAB.x1 + o.dx + 90 + i * 55, y = SLAB.y + o.dy + 45 + u * u * 140;
        ctx.save(); ctx.globalAlpha = (1 - u) * 0.8; ctx.fillStyle = PEN.yellow;
        ctx.beginPath(); ctx.arc(x + Math.sin(u * 6 + i) * 3, y, 2.6, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      }

      // cacti riding the slab
      for (let k = 0; k < SLOTS; k++) if (v[`c${k}on`]) drawCactus(ctx, state, k, tick);
    },
  };
}

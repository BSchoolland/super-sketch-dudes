// SKYLINE, drawn live from the maker's strokes (art/strokes.json: claw, bldL, bldM, bldR). The buildings are their
// outlines and windows, the walls run on down past the bottom of the drawing, and the window rows the maker didn't
// get to are filled in from their own windows. The monster's arm is their arm, turned claws-down and run on off the
// screen. Behind it all, a sky and a far skyline made from their drawing (art/sky.webp).
//
// Render only. What the sim decided is in state.stageVars and state.platOffsets; geometry from stage.js via kit.shared.
export default function make(kit) {
  const { marker, colorIn, hatch, wash, noise, PEN } = kit;
  const { BLDS, AIM, GONDOLAS, G0, ARM, MON, T, BOTTOM, phases: P, life: L, clawAt } = kit.shared;
  const art = kit.art["art/strokes.json"], sky = kit.art["art/sky.webp"];
  const FALL_ON = 90;
  const PAPER = "#f6f1e6", BLUE = "#287ad4", INK = "#292722";
  const tAt = (b, x) => {
    const t = b.top;
    if (x <= t[0][0]) return t[0][1];
    for (let k = 1; k < t.length; k++) if (x <= t[k][0]) return t[k - 1][1] + ((t[k][1] - t[k - 1][1]) * (x - t[k - 1][0])) / (t[k][0] - t[k - 1][0]);
    return t[t.length - 1][1];
  };

  // ---- the buildings, prepared once ----
  const bbox = (p) => { const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; };
  // the rows of windows the maker didn't finish: their windows copied on down the facade, each copy taking the shape
  // of a different window of theirs so the rows don't repeat exactly
  const PITCH = [140, 141, 131];
  const LOWEST_DRAWN = [480, 0, 0]; // windows above this on the left building are the penthouse's
  const buildings = ["bldL", "bldM", "bldR"].map((name, k) => {
    const pc = art[name];
    const outline = pc.strokes.filter((s) => s.c !== BLUE && s.c !== "#e4483f" && s.w > 10).map((s) => {
      // walls run on down to the bottom of the building
      const p = s.p.slice(), first = p[0], last = p[p.length - 1];
      if (last[1] > 1000 && last[1] >= first[1]) p.push([last[0], BOTTOM]);
      else if (first[1] > 1000) p.unshift([first[0], BOTTOM]);
      return { ...s, p };
    });
    const antenna = pc.strokes.filter((s) => s.c !== BLUE && (s.c === "#e4483f" || s.w <= 10));
    const drawn = pc.strokes.filter((s) => s.c === BLUE).map((s) => ({ s, box: bbox(s.p) }));
    const facade = drawn.filter((w) => w.box[1] > LOWEST_DRAWN[k]);
    const lowest = Math.max(...facade.map((w) => w.box[1]));
    const lastRow = facade.filter((w) => w.box[1] > lowest - 30);
    const center = (w) => [(w.box[0] + w.box[2]) / 2, (w.box[1] + w.box[3]) / 2];
    const windows = drawn.map((w) => w.s);
    for (let row = 1; lowest + row * PITCH[k] < BOTTOM - 140; row++) {
      lastRow.forEach((w, i) => {
        const src = facade[(i * 2 + row * 3) % facade.length], [cx, cy] = center(w), [sx, sy] = center(src);
        windows.push({ ...src.s, p: src.s.p.map(([x, y]) => [x - sx + cx, y - sy + cy + row * PITCH[k]]) });
      });
    }
    const b = BLDS[k];
    // the body: the roof's line, then down the walls as drawn (leaning a little) to the bottom
    const feet = [[-967, -542], [-248, 289], [660, 1077]][k];
    const body = [...b.top.map(([x, y]) => [x, y + 4]), [feet[1], 1150], [feet[1], BOTTOM], [feet[0], BOTTOM], [feet[0], 1150]];
    return { outline, antenna, windows, body };
  });

  function drawBuilding(ctx, k, dx, dy, tick, shake) {
    const B = buildings[k], at = ([x, y]) => [x + dx + shake, y + dy];
    ctx.beginPath(); B.body.map(at).forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath();
    ctx.fillStyle = PAPER; ctx.fill();
    ctx.fillStyle = hatch(ctx, "#b9ae9a"); ctx.fill();
    B.windows.forEach((s, i) => {
      ctx.beginPath(); s.p.map(at).forEach(([x, y], j) => (j ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath();
      ctx.fillStyle = wash(BLUE, 0.9); ctx.fill();
      marker(ctx, s.p.map(at), s.w, s.c, k * 1000 + 100 + i, tick);
    });
    B.outline.forEach((s, i) => marker(ctx, s.p.map(at), s.w, s.c, k * 1000 + i, tick));
    B.antenna.forEach((s, i) => marker(ctx, s.p.map(at), s.w, s.c, k * 1000 + 50 + i, tick));
  }

  // The antenna's light blinks.
  function beacon(ctx, k, dx, dy, now) {
    const a = buildings[k].antenna.find((s) => s.c === "#e4483f");
    if (!a || now % 90 > 40) return;
    const [x, y] = a.p[0];
    ctx.save(); ctx.globalAlpha = 0.35; ctx.fillStyle = PEN.red;
    ctx.beginPath(); ctx.arc(x + dx, y + dy, 30, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  // Cracks spreading across a building that's going down, from where the claw hit.
  function cracks(ctx, k, dx, dy, t, tick) {
    const b = BLDS[k], aim = AIM[k], n = Math.min(7, 2 + Math.floor(t / 5));
    for (let i = 0; i < n; i++) {
      const side = i % 2 ? 1 : -1, len = 6 + i;
      const pts = [[aim.x + dx + side * 20, aim.y + dy + 6]];
      for (let j = 1; j < len; j++) {
        const [px, py] = pts[pts.length - 1];
        pts.push([Math.max(b.x1 + 15, Math.min(b.x2 - 15, px + side * (18 + noise(i * 31 + j) * 40) * (0.4 + i * 0.12))), py + 35 + noise(i * 17 + j * 3) * 40]);
      }
      marker(ctx, pts, 6, INK, 700 + i, tick);
    }
  }

  // Chunks of wall breaking off the top of a crumbling building and tumbling.
  function rubble(ctx, k, dx, dy, t) {
    const b = BLDS[k];
    ctx.save(); ctx.lineWidth = 6; ctx.strokeStyle = INK; ctx.fillStyle = PAPER; ctx.lineJoin = "round";
    for (let i = 0; i < 14; i++) {
      const x0 = b.x1 + 20 + ((i * 137) % (b.x2 - b.x1 - 40)), y0 = tAt(b, x0) + 20;
      const vx = (noise(i * 13) - 0.5) * 14, vy = -6 - noise(i * 7) * 9;
      const x = x0 + dx + vx * t, y = y0 + vy * t + 0.55 * t * t;
      const s = 16 + (i % 4) * 9;
      ctx.save(); ctx.translate(x, y); ctx.rotate(t * 0.12 * (i % 2 ? 1 : -1) + i);
      ctx.fillRect(-s, -s * 0.7, s * 2, s * 1.4); ctx.strokeRect(-s, -s * 0.7, s * 2, s * 1.4);
      if (i % 3 === 0) { ctx.fillStyle = wash(BLUE, 0.9); ctx.fillRect(-s * 0.4, -s * 0.35, s * 0.8, s * 0.7); ctx.strokeStyle = BLUE; ctx.lineWidth = 4; ctx.strokeRect(-s * 0.4, -s * 0.35, s * 0.8, s * 0.7); }
      ctx.restore();
      ctx.lineWidth = 6; ctx.strokeStyle = INK; ctx.fillStyle = PAPER;
    }
    ctx.restore();
  }

  // Big marker dust clouds rolling out of a building that's going down (and out from under one coming back up).
  function dust(ctx, x1, x2, y, k, tick, alpha) {
    if (alpha <= 0) return;
    ctx.save(); ctx.globalAlpha = Math.min(1, alpha);
    const n = Math.max(3, Math.round((x2 - x1) / 110));
    for (let i = 0; i < n; i++) {
      const x = x1 + ((x2 - x1) * (i + 0.5)) / n + (noise(i * 5) - 0.5) * 40, r = 55 + noise(i * 9) * 35 + k * 45, cy = y - (i % 2) * 40 - k * 50;
      ctx.fillStyle = "#e9e1d0";
      ctx.beginPath(); ctx.ellipse(x, cy, r, r * 0.7, 0, 0, Math.PI * 2); ctx.fill();
      const loop = [];
      for (let a = 0; a <= 16; a++) loop.push([x + Math.cos((a / 16) * Math.PI * 2) * r * (a % 2 ? 0.9 : 1.03), cy + Math.sin((a / 16) * Math.PI * 2) * r * 0.68]);
      marker(ctx, loop, 5, "#a8977d", 800 + i, tick);
    }
    ctx.restore();
  }

  // ---- the gondolas ----
  // A window washer's rig from the image model, drawn from the maker's drawing: a davit standing on the roof with its
  // pulley over the basket, one cable down to a bridle on the basket's rail. The basket's floor is the top of its
  // panel (where the platform is); its rail stands above.
  const DAVIT = kit.art["art/davit.webp"], BASKET = kit.art["art/basket.webp"];
  const D = { pulleyX: 43, pulleyY: 122, postX: 372, w: 452, h: 530 }, BK = { floorY: 110, w: 550, h: 263 };
  function gondola(ctx, g, top, roofDx, roofDy, tick) {
    const [[x1, y], [x2]] = top, b = BLDS[g.on];
    const out = g.x1 < b.x1 ? -1 : 1, wallX = (out < 0 ? b.x1 : b.x2) + roofDx, cx = (x1 + x2) / 2;
    const bs = (x2 - x1 + 24) / BK.w, railY = y - BK.floorY * bs;
    // the pulley over the basket's middle, high enough to clear it at the top of its ride, the post on the roof
    const highest = g.y + roofDy - BK.floorY * bs - 50;
    const s0 = Math.abs(cx - (wallX - out * 26)) / (D.postX - D.pulleyX);
    const postAt = (k) => cx - out * (D.postX - D.pulleyX) * k;
    const roofAt = (k) => tAt(b, postAt(k) - roofDx) + roofDy;
    let sd = s0;
    if (roofAt(sd) - (D.h - D.pulleyY) * sd > highest) sd = Math.max(sd, (roofAt(sd) - highest) / (D.h - D.pulleyY));
    const px = cx, py = roofAt(sd) - (D.h - D.pulleyY) * sd;
    ctx.save();
    ctx.translate(px, py);
    if (out > 0) ctx.scale(-1, 1);
    ctx.drawImage(DAVIT, -D.pulleyX * sd, -D.pulleyY * sd, D.w * sd, D.h * sd);
    ctx.restore();
    // the cable and its bridle
    const knot = railY - 46;
    marker(ctx, [[px, py + 8], [px, knot]], 6, INK, 906 + g.on, tick);
    marker(ctx, [[x1 + 14, railY + 4], [px, knot], [x2 - 14, railY + 4]], 5, INK, 908 + g.on, tick);
    ctx.drawImage(BASKET, cx - (BK.w * bs) / 2, railY, BK.w * bs, BK.h * bs);
  }

  // ---- the monster's arm ----
  const claw = art.claw;
  const [AX, AY] = ARM.anchor;
  const rad = (ARM.turn * Math.PI) / 180, C = Math.cos(rad), S = Math.sin(rad);
  // the arm ran off the left edge of the pad: run it on, the way it was going
  const upper = [-1133, -52], lower = [-1143, 126], dir = [-0.87, -0.49], FAR = 2600;
  const sleeve = [upper, [upper[0] + dir[0] * FAR, upper[1] + dir[1] * FAR], [lower[0] + dir[0] * FAR, lower[1] + dir[1] * FAR], lower];
  const scales = claw.strokes.filter((s) => s.w < 10 && s.c === "#329854");
  function armAt(c) {
    return ([x, y]) => { const u = x - AX, w = y - AY; return [c.x + c.side * (u * C - w * S), c.y + u * S + w * C]; };
  }
  function drawArm(ctx, c, hurt, struck, tick) {
    const at = armAt(c);
    colorIn(ctx, sleeve.map(at), "green");
    for (let n = 1; n < 9; n++) scales.forEach((s, i) => marker(ctx, s.p.map(([x, y]) => at([x + dir[0] * 260 * n, y + dir[1] * 260 * n])), s.w, s.c, 1200 + n * 20 + i, tick));
    marker(ctx, [upper, [upper[0] + dir[0] * FAR, upper[1] + dir[1] * FAR]].map(at), 27, "green", 1190, tick);
    marker(ctx, [lower, [lower[0] + dir[0] * FAR, lower[1] + dir[1] * FAR]].map(at), 27, "green", 1191, tick);
    for (const f of claw.fills) colorIn(ctx, f.p.map(at), "green");
    // where it's been hit: bruises across the knuckles, more the closer it is to giving up
    const marks = Math.ceil(hurt * 5);
    for (let i = 0; i < marks; i++) {
      const p = at([-700 + i * 30, -40 + (i % 2) * 40]);
      marker(ctx, [[p[0] - 16, p[1] - 12], [p[0] + 16, p[1] + 12]], 6, "purple", 1300 + i, tick);
      marker(ctx, [[p[0] + 16, p[1] - 12], [p[0] - 16, p[1] + 12]], 6, "purple", 1310 + i, tick);
    }
    claw.strokes.forEach((s, i) => marker(ctx, s.p.map(at), s.w, s.c, 1100 + i, tick));
    if (struck < 10) {
      // the flinch: strain lines flying off the hand
      const h = at([-620, -120]);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + 0.3, r1 = 150 + struck * 6, r2 = r1 + 50;
        marker(ctx, [[h[0] + Math.cos(a) * r1, h[1] + Math.sin(a) * r1], [h[0] + Math.cos(a) * r2, h[1] + Math.sin(a) * r2]], 7, INK, 1400 + i, tick);
      }
    }
  }

  // The claw's shadow on the roof it's over: darker and tighter the lower it gets.
  function shadow(ctx, v, c, k, dy) {
    const aim = AIM[k], x = c.x + ARM.tipX * c.side, h = aim.y + dy - (c.y + ARM.tip);
    const near = Math.max(0, Math.min(1, 1 - h / 700));
    ctx.save(); ctx.globalAlpha = 0.15 + near * 0.35; ctx.fillStyle = INK;
    ctx.beginPath(); ctx.ellipse(x, tAt(BLDS[k], x) + dy - 4, 190 - near * 60, 18, 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  return {
    backdrop(ctx, cam) {
      const seen = cam.seen(), w = seen.x2 - seen.x1, h = seen.y2 - seen.y1;
      ctx.fillStyle = kit.PAPER; ctx.fillRect(seen.x1, seen.y1, w, h);
      const sw = Math.max(w, h * (16 / 9)) * 1.08, sh = sw * (9 / 16);
      ctx.drawImage(sky, seen.x1 + (w - sw) / 2 - cam.x * 0.03 * cam.zoom, seen.y1 + (h - sh) / 2 - cam.y * 0.02 * cam.zoom, sw, sh);
    },

    stage(ctx, state) {
      const v = state.stageVars, now = state.frame, tick = Math.floor(now / 7);
      const c = clawAt(v, now);
      const hurt = 1 - v.monHp / MON.hp, struck = now - v.monStruck;

      BLDS.forEach((b, k) => {
        const s = v[`b${k}`], t = now - v[`b${k}T`], o = state.platOffsets[k] ?? { dx: 0, dy: 0 };
        // how long it's been coming down: it keeps falling, in slabs, after its floor is gone
        const fall = s === L.CRUMBLE ? t : s === L.GONE && t < FALL_ON ? T.crumble + t : -1;
        if (s === L.GONE && fall < 0) return;
        // the target trembles while the monster comes
        const target = v.target === k && v.mon >= P.RUMBLE && v.mon <= P.SLAM;
        const shake = target ? Math.sin(now * 1.9) * (v.mon === P.RUMBLE ? 2 + (now - v.monT) / 30 : 5) : 0;
        if (fall >= 0) {
          const sink = fall * fall * 0.07, jig = s === L.CRUMBLE ? o.dx : 0;
          const top = tAt(b, AIM[k].x), cuts = [-1000, top + 240, top + 520, BOTTOM + 200];
          for (let j = 0; j < 3; j++) {
            const lean = (j % 2 ? -1 : 1) * fall * (j === 0 ? 0.09 : 0.06), drop = j * fall * fall * 0.02;
            const px = (b.x1 + b.x2) / 2, py = cuts[j + 1] + sink;
            ctx.save();
            ctx.beginPath(); ctx.rect(b.x1 - 300, cuts[j] + sink + (j ? drop : 0), b.x2 - b.x1 + 600, cuts[j + 1] - cuts[j] + 2); ctx.clip();
            ctx.translate(px, py); ctx.rotate((lean * Math.PI) / 180); ctx.translate(-px, -py);
            drawBuilding(ctx, k, jig, sink + (j ? drop : 0), tick, 0);
            cracks(ctx, k, jig, sink + (j ? drop : 0), fall, tick);
            ctx.restore();
          }
          return;
        }
        drawBuilding(ctx, k, o.dx, o.dy, tick, shake);
        beacon(ctx, k, o.dx, o.dy, now);
        // the target's roof sheds grit while the ground shakes
        if (target && v.mon <= P.HOVER) {
          ctx.save(); ctx.fillStyle = INK;
          for (let i = 0; i < 6; i++) {
            const per = 40 + i * 7, q = ((now + i * 13) % per) / per, x = b.x1 + 10 + ((i * 97) % (b.x2 - b.x1 - 20));
            ctx.globalAlpha = 1 - q; ctx.fillRect(x + shake, tAt(b, x) + 20 + q * 260, 6, 6);
          }
          ctx.restore();
        }
      });

      GONDOLAS.forEach((g, i) => {
        const o = state.platOffsets[G0 + i], ob = state.platOffsets[g.on] ?? { dx: 0, dy: 0 };
        if (!o || o.off) return;
        gondola(ctx, g, [[g.x1 + o.dx, g.y + o.dy], [g.x2 + o.dx, g.y + o.dy]], ob.dx, ob.dy, tick);
      });

      if (c) {
        if (v.mon === P.HOVER || v.mon === P.SLAM || v.mon === P.REACH) shadow(ctx, v, c, v.target, 0);
        drawArm(ctx, c, v.mon === P.FLINCH ? 1 : hurt, v.mon === P.FLINCH ? (now - v.monT) % 10 : struck, tick);
      }
    },

    front(ctx, state) {
      const v = state.stageVars, now = state.frame, tick = Math.floor(now / 7);
      BLDS.forEach((b, k) => {
        const s = v[`b${k}`], t = now - v[`b${k}T`];
        const roof = tAt(b, AIM[k].x);
        const fall = s === L.CRUMBLE ? t : s === L.GONE && t < FALL_ON + 60 ? T.crumble + t : -1;
        if (fall >= 0 && fall < 70) rubble(ctx, k, 0, 0, fall);
        // dust billowing up where it sinks out of sight, then settling
        if (fall >= 0) dust(ctx, b.x1 - 80, b.x2 + 80, roof + 470 - Math.min(fall, 60) * 2, Math.min(1, fall / 60), tick, Math.min(0.9, fall / 10, (T.crumble + FALL_ON + 60 - fall) / 40));
        // the slam itself: impact lines bursting off the roof
        if (s === L.CRUMBLE && t < 14) {
          const a0 = AIM[k];
          ctx.save(); ctx.globalAlpha = 1 - t / 14;
          for (let i = 0; i < 9; i++) {
            const a = Math.PI + (i + 0.5) * (Math.PI / 9), r1 = 160 + t * 14, r2 = r1 + 90;
            marker(ctx, [[a0.x + Math.cos(a) * r1, a0.y + Math.sin(a) * r1 * 0.8], [a0.x + Math.cos(a) * r2, a0.y + Math.sin(a) * r2 * 0.8]], 9, INK, 1500 + i, tick);
          }
          ctx.restore();
        }
      });
    },
  };
}

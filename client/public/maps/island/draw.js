// ISLAND, drawn from the maker's strokes (art/strokes.json: pieces palmL, palmR, rockL, rockR, rest; each with their
// pen strokes, the paper areas those close off, and `solids`, the areas they paint-bucketed: grass, soil, fronds).
// Palms bend through stage.js's palmLean, rocks fall where the sim drops them, the wave is drawn from the sim's own
// waveTop. The sea is redrawn live in the maker's blue so it can move; what's under it is drawn in their dark blue.
export default function make(kit) {
  const { marker, noise, PEN, hatch } = kit;
  const { SEA, ROCKS, PALMS, NUT_R, waveAt, waveTop, palmLean, rockDy, nutHome, RISE } = kit.shared;
  const art = kit.art["art/strokes.json"], sky = kit.art["art/sky.webp"];
  const BLUE = "#287ad4", DEEP = "#124773", NUT = "#6b4423";
  const ROCK_PIECES = [art.rockL, art.rockR];

  function poly(ctx, p, at) {
    ctx.beginPath();
    p.forEach((q, i) => { const [x, y] = at(q); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    ctx.closePath();
  }
  // A piece as the maker painted it: bucket areas in their flat color, enclosed paper areas as paper, then the pen.
  function drawPiece(ctx, pc, at, tick, seed, opts = {}) {
    for (const s of pc.solids) { poly(ctx, s.p, at); ctx.fillStyle = s.c; ctx.fill(); }
    for (const f of pc.fills) { poly(ctx, f.p, at); ctx.fillStyle = kit.PAPER; ctx.fill(); }
    pc.strokes.forEach((s, i) => {
      if (opts.skip?.(s)) return;
      marker(ctx, s.p.map(at), s.w, opts.color ?? s.c, seed * 1000 + i, tick);
    });
  }

  // the sea's top: a slow swell with the maker's little humps drifting along it
  function seaY(x, now) {
    let y = SEA - 4 + Math.sin(x * 0.009 + now * 0.025) * 4;
    const gap = 240, off = (now * 0.35) % gap, c = Math.round((x - off) / gap) * gap + off, d = (x - c) / 34;
    if (Math.abs(d) < 1) y -= 15 * (1 - d * d) * (1 - d * d);
    return y;
  }

  function coconut(ctx, x, y, tick, seed, spin = 0) {
    ctx.beginPath(); ctx.arc(x, y, NUT_R, 0, Math.PI * 2); ctx.fillStyle = NUT; ctx.fill();
    const ring = [];
    for (let a = 0; a <= 12; a++) ring.push([x + Math.cos((a / 12) * Math.PI * 2) * NUT_R, y + Math.sin((a / 12) * Math.PI * 2) * NUT_R]);
    marker(ctx, ring, 3, "black", seed, tick);
    // the three eyes, turning as it rolls
    ctx.fillStyle = "#2b1a0c";
    for (let e = 0; e < 3; e++) { const a = spin + e * 0.5; ctx.beginPath(); ctx.arc(x + Math.cos(a) * 5, y + Math.sin(a) * 5, 1.8, 0, Math.PI * 2); ctx.fill(); }
  }

  // Cracks spreading through a rock from where it meets the island, more and longer the more it's been hit.
  function cracks(ctx, r, k, hurt, at, tick) {
    const n = Math.ceil(hurt * 4), inner = r.side < 0 ? r.x2 : r.x1;
    for (let c = 0; c < n; c++) {
      const len = Math.min(1, hurt * 4 - c) * (60 + c * 18), y0 = r.top + 4 + c * 38;
      const pts = [[inner, y0]];
      // into the rock: away from the island
      for (let s = 1; s <= 4; s++) pts.push([inner + r.side * ((len * s) / 4) * 0.9, y0 + ((len * s) / 4) * 0.5 + (s % 2 ? 8 : -6)]);
      marker(ctx, pts.map(at), 3.5, "black", 700 + k * 10 + c, tick);
    }
    // the seam with the island opens
    const seam = [[inner, r.top], [inner + (r.side < 0 ? -2 : 2), (r.top + r.bottom) / 2], [inner, r.bottom]];
    marker(ctx, seam.map(at), 3 + hurt * 6, "black", 760 + k, tick);
  }

  function rockAt(v, now, k) {
    const r = ROCKS[k], s = v[`r${k}`], dy = rockDy(v, now, k);
    const cx = (r.x1 + r.x2) / 2, cy = (r.top + r.bottom) / 2;
    const ang = s === 1 ? r.side * Math.min(0.5, (dy + 3) * 0.0016) : 0;
    const c = Math.cos(ang), sn = Math.sin(ang);
    const struck = now - v[`r${k}St`], jig = s === 0 && struck < 10 ? Math.sin(struck * 2.6) * (10 - struck) * 0.5 : 0;
    return (p) => { const x = p[0] - cx, y = p[1] - cy; return [cx + x * c - y * sn + jig, cy + x * sn + y * c + dy]; };
  }

  function wave(ctx, w, now, tick) {
    const x0 = w.front - w.dir * WAVE_LEN(), x1 = w.front + w.dir * WAVE_LEN() * 0.1;
    const lo = Math.min(x0, x1), hi = Math.max(x0, x1);
    const top = [];
    for (let x = lo; x <= hi; x += 8) top.push([x, Math.min(waveTop(w, x), seaY(x, now))]);
    ctx.save();
    ctx.beginPath(); ctx.moveTo(lo, SEA + 60);
    top.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.lineTo(hi, SEA + 60); ctx.closePath();
    ctx.globalAlpha = 0.8; ctx.fillStyle = BLUE; ctx.fill();
    ctx.globalAlpha = 0.5; ctx.fillStyle = hatch(ctx, DEEP); ctx.fill();
    ctx.restore();
    if (w.h < 20) return;
    // its top in the deep blue, streaks along the body, and a paper-white curl of foam breaking at the crest
    marker(ctx, top.filter((_, i) => i % 2 === 0), 6, DEEP, 1200, tick);
    for (let i = 0; i < 4; i++) {
      const u = 0.35 + i * 0.14, x = w.front - w.dir * WAVE_LEN() * (1 - u), y = waveTop(w, x) + 40 + i * 22;
      if (y > SEA) continue;
      marker(ctx, [[x - w.dir * 70, y + 10], [x, y], [x + w.dir * 60, y + 4]], 4, "#8fbcec", 1210 + i, tick);
    }
    const cx = w.front - w.dir * 30, cy = waveTop(w, w.front - w.dir * 30), r = 16 + w.h * 0.09;
    const curl = [];
    for (let a = 0; a <= 16; a++) {
      const t = a / 16, rr = r * (1 - t * 0.7), ang = Math.PI * (1.0 + t * 1.7);
      curl.push([cx + w.dir * Math.cos(ang) * -rr, cy + r + Math.sin(ang) * rr]);
    }
    ctx.save(); ctx.globalAlpha = 0.9;
    marker(ctx, curl, 9, kit.PAPER, 1230, tick);
    marker(ctx, curl, 3, DEEP, 1231, tick);
    for (let i = 0; i < 9; i++) {
      const sx = cx + w.dir * (10 + noise(i * 13 + tick) * 60), sy = cy - 10 - noise(i * 7 + tick * 3) * (30 + w.h * 0.1);
      ctx.beginPath(); ctx.arc(sx, sy, 3 + (i % 3) * 2, 0, Math.PI * 2); ctx.fillStyle = i % 2 ? kit.PAPER : "#8fbcec"; ctx.fill();
    }
    ctx.restore();
  }
  const WAVE_LEN = () => kit.shared.WAVE.len;

  function splashes(ctx, v, now, tick) {
    for (let i = 0; i < 6; i++) {
      const t = now - v[`s${i}t`];
      if (t < 0 || t >= 40) continue;
      const x = v[`s${i}x`], k = v[`s${i}k`], y = seaY(x, now);
      ctx.save(); ctx.globalAlpha = 1 - t / 40;
      for (let d = 0; d < 9; d++) {
        const side = d % 2 ? 1 : -1, sp = (2 + (d % 4)) * k, vy = -(7 + (d % 3) * 3) * Math.sqrt(k);
        const dx = side * sp * t * 0.9, dy = vy * t + 0.4 * t * t;
        if (dy > 10) continue;
        ctx.beginPath(); ctx.arc(x + dx, y + dy, (4 + (d % 3) * 2) * Math.min(1.4, k), 0, Math.PI * 2);
        ctx.fillStyle = d % 3 ? BLUE : "#8fbcec"; ctx.fill();
      }
      const ring = 20 + t * 3 * k;
      marker(ctx, [[x - ring, y + 2], [x - ring * 0.5, y - 6], [x, y + 1], [x + ring * 0.5, y - 6], [x + ring, y + 2]], 4, kit.PAPER, 1300 + i, tick);
      ctx.restore();
    }
  }

  return {
    // in view pixels: the far sea's horizon just above the near sea, the sky over it drifting less than the island
    backdrop(ctx, cam) {
      const seen = cam.seen(), w = seen.x2 - seen.x1, h = seen.y2 - seen.y1;
      ctx.fillStyle = kit.PAPER; ctx.fillRect(seen.x1, seen.y1, w, h);
      const horizon = kit.VIEW_H / 2 + (SEA - 70 - cam.y) * cam.zoom * 0.9;
      const sw = w * 1.15, sh = (sw * sky.height) / sky.width;
      ctx.drawImage(sky, seen.x1 + (w - sw) / 2 - cam.x * 0.04 * cam.zoom, horizon - sh * (445 / 460), sw, sh);
      ctx.fillStyle = "#d9e6f3"; ctx.fillRect(seen.x1, horizon, w, seen.y2 - horizon);
      ctx.strokeStyle = "#a9c6e6"; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(seen.x1, horizon); ctx.lineTo(seen.x2, horizon); ctx.stroke();
    },

    stage(ctx, state) {
      const v = state.stageVars, now = state.frame, tick = Math.floor(now / 7);

      // palms: the higher up, the more they lean
      PALMS.forEach((p, k) => {
        const lean = palmLean(v, now, k), fy = p.foot[1], hy = p.head[1];
        const at = ([x, y]) => { const t = Math.max(0, Math.min(1, (fy - y) / (fy - hy))); return [x + lean * Math.pow(t, 1.6), y]; };
        drawPiece(ctx, k ? art.palmR : art.palmL, at, tick, 10 + k);
        for (let j = 0; j < 3; j++) {
          if (v[`c${k * 3 + j}`] !== 0) continue;
          const [x, y] = nutHome(k * 3 + j);
          coconut(ctx, x + lean, y, tick, 40 + k * 3 + j);
        }
      });

      // the island, the sea's own line left out (the sea is drawn live)
      drawPiece(ctx, art.rest, (q) => q, tick, 1, { skip: (s) => s.c === BLUE });

      // the loose rocks
      ROCKS.forEach((r, k) => {
        const s = v[`r${k}`];
        if (s === 2) return;
        const at = rockAt(v, now, k);
        drawPiece(ctx, ROCK_PIECES[k], at, tick, 20 + k);
        const hurt = s === 0 ? 1 - v[`r${k}Hp`] / r.hp : s === 1 ? 1 : 0;
        if (hurt > 0) cracks(ctx, r, k, hurt, at, tick);
        if (s === 3 || (s === 0 && now - v[`r${k}T`] < RISE + 50)) {
          // water running off it as it comes back up
          ctx.save(); ctx.strokeStyle = BLUE; ctx.lineWidth = 4; ctx.lineCap = "round";
          for (let d = 0; d < 6; d++) {
            const x = r.x1 + ((r.x2 - r.x1) * (d + 0.5)) / 6, y0 = at([x, r.top])[1] + ((now * 4 + d * 23) % 120);
            ctx.globalAlpha = 0.7; ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y0 + 14); ctx.stroke();
          }
          ctx.restore();
        }
        // chips knocked off by a blow
        const st = now - v[`r${k}St`];
        if (s === 0 && st < 22) {
          ctx.save(); ctx.fillStyle = kit.PAPER; ctx.strokeStyle = PEN.black; ctx.lineWidth = 2.5;
          for (let i = 0; i < 4; i++) {
            const x = (r.side < 0 ? r.x1 : r.x2) + r.side * (8 + i * 6) * st * 0.35, y = r.top + 30 + i * 20 + 0.45 * st * st;
            ctx.save(); ctx.translate(x, y); ctx.rotate(st * 0.3 + i); ctx.fillRect(-6, -5, 12, 10); ctx.strokeRect(-6, -5, 12, 10); ctx.restore();
          }
          ctx.restore();
        }
      });

      // loose coconuts
      for (let c = 0; c < 6; c++) if (v[`c${c}`] === 1) coconut(ctx, v[`c${c}x`], v[`c${c}y`], tick, 60 + c, v[`c${c}x`] / NUT_R);

      // the sea, and what's under it in the deep blue
      ctx.beginPath(); ctx.moveTo(-3000, SEA + 2000);
      for (let x = -3000; x <= 3000; x += 10) ctx.lineTo(x, seaY(x, now));
      ctx.lineTo(3000, SEA + 2000); ctx.closePath();
      ctx.fillStyle = BLUE; ctx.fill();
      ctx.save();
      ctx.beginPath(); ctx.rect(-3000, SEA + 14, 6000, 2000); ctx.clip();
      drawPiece(ctx, { solids: [], fills: [], strokes: art.rest.strokes.filter((s) => s.c !== BLUE) }, (q) => q, tick, 1, { color: DEEP });
      ROCKS.forEach((_, k) => { if (v[`r${k}`] !== 2) drawPiece(ctx, { solids: [], fills: [], strokes: ROCK_PIECES[k].strokes }, rockAt(v, now, k), tick, 20 + k, { color: DEEP }); });
      ctx.restore();
    },

    front(ctx, state) {
      const v = state.stageVars, now = state.frame, tick = Math.floor(now / 7);
      // fighters in the water are seen through it
      for (const f of state.fighters) {
        if (f.y < SEA - 100 || f.action === "dead" || f.stocks <= 0) continue;
        ctx.save(); ctx.globalAlpha = 0.6; ctx.fillStyle = BLUE;
        ctx.beginPath(); ctx.moveTo(f.x - 90, f.y + 60);
        for (let x = f.x - 90; x <= f.x + 90; x += 10) ctx.lineTo(x, seaY(x, now));
        ctx.lineTo(f.x + 90, f.y + 60); ctx.closePath(); ctx.fill();
        ctx.restore();
        if (f.y > SEA + 30) for (let b = 0; b < 3; b++) {
          const t = ((now + b * 17) % 50) / 50, by = f.y - 120 - t * 60;
          if (by < SEA + 6) continue;
          ctx.beginPath(); ctx.arc(f.x + Math.sin(now * 0.2 + b * 2) * 10, by, 4 + b, 0, Math.PI * 2);
          ctx.strokeStyle = "#cfe3f7"; ctx.lineWidth = 2.5; ctx.stroke();
        }
      }
      const w = waveAt(now);
      if (w) wave(ctx, w, now, tick);
      splashes(ctx, v, now, tick);
    },
  };
}

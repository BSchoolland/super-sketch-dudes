// OVERPASS, drawn live from the maker's strokes (art/strokes.json: "rest" the lower deck, its underside and the
// pillars; "upper" the top deck; "car" and "truck" the two vehicles they drew). Every car and truck in traffic is one
// of those two, recolored, mirrored for the lane it drives in, tipped as it leaps in or noses off the end, flipped as a
// wreck. Behind it all, a city at dusk made from the drawing (art/sky.webp).
//
// Render only. What the sim decided is in state.stageVars; the lanes and vehicle shapes come from stage.js.
export default function make(kit) {
  const { marker, colorIn, wash, flames, noise, PEN } = kit;
  const { KINDS, LANES, SLOTS, HORN, LEAP, LEAP_H, LEAP_DROP, upper, lower, vk, leapLand, leapAt, deckTop } = kit.shared;
  const pieces = kit.art["art/strokes.json"], sky = kit.art["art/sky.webp"];
  const CONCRETE = "#9c9488";
  const BODY = [["#329854", "#e4483f", "#287ad4", "#ddb51d", "#7b4fb8"], ["#e98a2d", "#287ad4", "#329854", "#ddb51d", "#7b4fb8"]];
  const CAB = ["#e4483f", "#e4483f", "#7b4fb8", "#287ad4", "#e4483f"];

  const bbox = (p) => {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const [x, y] of p) { x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x); y2 = Math.max(y2, y); }
    return { x1, y1, x2, y2, cx: (x1 + x2) / 2, cy: (y1 + y2) / 2 };
  };
  // The concrete: everything under the lower deck, and the inside of each pillar (not the air between them).
  const restFills = pieces.rest.fills.filter((f) => { const b = bbox(f.p); return b.cy > 0 || b.x2 - b.x1 < 110; });
  // Each vehicle's wheels (its black loops along the bottom), to turn as it drives.
  const wheelsOf = (kind) => {
    const k = KINDS[kind], art = pieces[k.name];
    return art.strokes.filter((s) => s.c === PEN.black && s.p.length > 8).map((s) => { const b = bbox(s.p); return { x: b.cx, y: b.cy, r: (b.y2 - b.y1) / 2 }; }).filter((w) => w.y > k.by - 40);
  };
  const WHEELS = [wheelsOf(0), wheelsOf(1)];

  function deckDashes(ctx, deck, y0, tick, seed) {
    for (let x = deck.x1 + 50, n = 0; x < deck.x2 - 60; x += 110, n++) {
      const t = (xx) => topLine(deck, xx) + y0;
      marker(ctx, [[x, t(x)], [x + 50, t(x + 50)]], 5, "#e8c547", seed + n, tick);
    }
  }
  const topLine = (deck, x) => {
    const t = deck.top;
    if (x <= t[0][0]) return t[0][1];
    for (let k = 1; k < t.length; k++) if (x <= t[k][0]) return t[k - 1][1] + ((t[k][1] - t[k - 1][1]) * (x - t[k - 1][0])) / (t[k][0] - t[k - 1][0]);
    return t[t.length - 1][1];
  };

  // Where vehicle `i` is and how it's tipped: a point transform from its drawn art to the world.
  function poseOf(v, i, now) {
    const slot = SLOTS[i], k = KINDS[slot.kind], dir = LANES[slot.lane].dir, s = v[vk(i, "s")];
    const flip = k.face !== dir ? -1 : 1;
    let x = v[vk(i, "x")], y = v[vk(i, "y")], ang = 0;
    if (s === 2) ang = v[vk(i, "ang")];
    else if (!v[vk(i, "landed")]) {
      ang = Math.max(-50, Math.min(50, Math.atan(leapAt(slot.lane, k.half, x).slope) * 40));
    } else if (v[vk(i, "vy")] > 0) ang = dir * Math.min(60, v[vk(i, "vy")] * 3);
    const struck = now - v[vk(i, "hitT")];
    if (s === 1 && struck < 12) { x += Math.sin(struck * 2.3) * (12 - struck) * 0.7; ang += v[vk(i, "hitSide")] * (12 - struck) * 0.5; }
    // bounce a little on the road
    if (s === 1 && v[vk(i, "landed")] && !(v[vk(i, "vy")] > 0)) y += Math.sin(now * 0.9 + i) * (k.name === "car" ? 1.2 : 0.7);
    // a bounce as it touches down
    const down = now - v[vk(i, "lt")];
    if (s === 1 && v[vk(i, "landed")] && down < 16) y -= Math.sin((down / 16) * Math.PI) * (k.name === "car" ? 22 : 12);
    const r = (ang * Math.PI) / 180, c = Math.cos(r), sn = Math.sin(r), mid = k.h / 2;
    const at = ([px, py]) => {
      const lx = (px - k.cx) * flip, ly = py - k.by + mid;
      return [x + lx * c - ly * sn, y - mid + lx * sn + ly * c];
    };
    return { at, x, y, ang, flip, dir, k };
  }

  function vehicle(ctx, v, i, now, tick) {
    const slot = SLOTS[i], s = v[vk(i, "s")];
    const { at, x, y, dir, k } = poseOf(v, i, now);
    const art = pieces[k.name], color = v[vk(i, "color")] ?? 0;
    const body = BODY[slot.kind][color], cab = CAB[color];
    const recolor = (c) => (c === "#329854" || c === "#e98a2d" ? body : c === "#e4483f" ? cab : c);
    const burnt = s === 2;
    // speed lines behind it
    if (s === 1 && v[vk(i, "landed")] && !(v[vk(i, "vy")] > 0)) for (let n = 0; n < 3; n++) {
      const ly = y - k.h * (0.25 + n * 0.22), lx = x - dir * (k.half + 18 + n * 14);
      marker(ctx, [[lx, ly], [lx - dir * (50 + ((tick + n) % 3) * 14), ly]], 3.5, "black", 900 + i * 10 + n, tick);
    }
    for (const f of art.fills) {
      const tag = Object.entries(f.tags).sort((a, b) => b[1] - a[1])[0][0];
      colorIn(ctx, f.p.map(at), burnt ? "#6d655c" : recolor(tag));
    }
    art.strokes.forEach((st, n) => marker(ctx, st.p.map(at), st.w, burnt ? "#292722" : recolor(st.c), 300 + i * 40 + n, tick));
    // wheels turn: a tick across each hub
    const turn = s === 1 ? now * 0.35 * dir : 0;
    WHEELS[slot.kind].forEach((w, n) => {
      const a = turn + n, r = w.r * 0.7;
      marker(ctx, [at([w.x - Math.cos(a) * r * dir, w.y - Math.sin(a) * r]), at([w.x + Math.cos(a) * r * dir, w.y + Math.sin(a) * r])], 3, "black", 700 + n, tick);
    });
    // dents for every blow it has taken; smoke from under the hood once it's badly hurt
    const hurt = 1 - Math.max(0, v[vk(i, "hp")]) / k.hp;
    const dents = s === 1 ? Math.round(hurt * 5) : 5;
    for (let d = 0; d < dents; d++) {
      const px = k.cx + (noise(i * 31 + d * 7 + 1) - 0.5) * k.half * 1.4, py = k.by - k.h * (0.3 + noise(i * 13 + d * 5) * 0.35);
      marker(ctx, [[px - 12, py - 8], [px - 3, py + 4], [px + 3, py - 6], [px + 12, py + 6]].map(at), 3, "black", 800 + d, tick);
    }
    if (s === 1 && hurt > 0.45) smoke(ctx, x + dir * k.half * 0.6, y - k.h * 0.55, now, i, 3);
    if (burnt) {
      // a wreck burns; it glows hotter as it's about to go
      const fuse = v[vk(i, "fuse")] - now;
      const [cx, cy] = at([k.cx, k.by - k.h * 0.5]);
      if (fuse < 30) {
        ctx.save(); ctx.globalAlpha = 0.25 + 0.25 * Math.sin(now * 1.3);
        ctx.fillStyle = wash("#e4483f", 0.7);
        ctx.beginPath(); ctx.ellipse(cx, cy, k.half * 1.1, k.h * 0.8, 0, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
      const top = v[vk(i, "vy")] === 0 ? y - k.h + 6 : cy - 10;
      flames(ctx, x - k.half * 0.6, x + k.half * 0.6, top, now, i, slot.kind ? 6 : 4);
      smoke(ctx, x, top - 30, now, i, 4);
    }
    // landing: dust kicked up both ways
    const since = now - v[vk(i, "lt")];
    if (s === 1 && since >= 0 && since < 18) dust(ctx, x, y, since, k.half, tick);
  }

  function smoke(ctx, x, y, now, seed, n) {
    ctx.save();
    for (let p = 0; p < n; p++) {
      const t = ((now + p * 23 + seed * 11) % 60) / 60;
      ctx.globalAlpha = 0.55 * (1 - t);
      ctx.fillStyle = "#8f8a84";
      const r = 10 + t * 26;
      ctx.beginPath(); ctx.arc(x + Math.sin(t * 5 + p) * 12, y - t * 110, r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  function dust(ctx, x, y, t, half, tick) {
    const k = t / 18;
    ctx.save(); ctx.globalAlpha = 1 - k;
    for (const side of [-1, 1]) for (let n = 0; n < 3; n++) {
      const cx = x + side * (half * 0.5 + n * 30 + k * 60), r = 14 + k * 20 - n * 3;
      ctx.fillStyle = "#efe6d4"; ctx.beginPath(); ctx.ellipse(cx, y - r * 0.6, r, r * 0.7, 0, 0, Math.PI * 2); ctx.fill();
      marker(ctx, [[cx - r, y - r * 0.4], [cx, y - r * 1.3], [cx + r, y - r * 0.4]], 3, "#a8977d", 950 + n, tick);
    }
    ctx.restore();
  }

  // The horn before a vehicle leaps in: its headlights sweeping in from beyond the end of the deck, and honks.
  function horn(ctx, l, due, now, tick) {
    const lane = LANES[l], dir = lane.dir, edge = dir > 0 ? lane.deck.x1 : lane.deck.x2;
    const top = deckTop(l, dir > 0 ? lane.deck.x1 + 5 : lane.deck.x2 - 5);
    const k = 1 - due / HORN;
    const sx = edge - dir * (LEAP - 120), sy = top + LEAP_DROP - 40;
    ctx.save();
    ctx.globalAlpha = 0.3 + 0.45 * k;
    const g = ctx.createLinearGradient(sx, sy, edge + dir * 200, top - 40);
    g.addColorStop(0, "rgba(255,236,150,0.9)"); g.addColorStop(1, "rgba(255,236,150,0)");
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.moveTo(sx, sy - 12); ctx.lineTo(edge + dir * 260, top - 150); ctx.lineTo(edge + dir * 260, top + 10); ctx.lineTo(sx, sy + 12); ctx.closePath(); ctx.fill();
    ctx.restore();
    // honk honk: arcs opening toward the deck, in pairs
    const beat = (now % 16) / 16;
    for (let a = 0; a < 3; a++) {
      const r = 30 + a * 22 + beat * 14, cx = edge - dir * 40, cy = top - 110;
      const pts = [];
      for (let q = -3; q <= 3; q++) { const th = (q / 3) * 0.7; pts.push([cx + dir * Math.cos(th) * r, cy + Math.sin(th) * r]); }
      marker(ctx, pts, 5, a === 1 ? "#e4483f" : "black", 960 + a + l * 5, tick);
    }
  }

  function boom(ctx, x, y, t, seed, size, tick) {
    const k = t / 40, grow = Math.min(1, t / 8);
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - k * k);
    for (const [col, sc] of [["#e4483f", 1], ["#e98a2d", 0.72], ["#f6d84a", 0.45]]) {
      const pts = [];
      const n = 14;
      for (let q = 0; q <= n; q++) {
        const th = (q / n) * Math.PI * 2, r = size * sc * grow * (q % 2 ? 0.62 : 1) * (0.85 + noise(seed * 9 + q) * 0.3) * (1 + k * 0.3);
        pts.push([x + Math.cos(th) * r, y + Math.sin(th) * r * 0.85]);
      }
      ctx.fillStyle = col; ctx.beginPath(); pts.forEach(([px, py], q) => (q ? ctx.lineTo(px, py) : ctx.moveTo(px, py))); ctx.closePath(); ctx.fill();
      marker(ctx, pts, 5, sc === 1 ? "#292722" : col, 1000 + seed, tick);
    }
    // bits flying out: a wheel, panels
    for (let q = 0; q < 6; q++) {
      const th = Math.PI * (1.05 + q * 0.18), sp = 9 + (q % 3) * 4;
      const px = x + Math.cos(th) * sp * t, py = y + Math.sin(th) * sp * t + 0.45 * t * t;
      ctx.globalAlpha = Math.max(0, 1 - k);
      if (q % 3 === 0) { ctx.strokeStyle = PEN.black; ctx.lineWidth = 5; ctx.beginPath(); ctx.arc(px, py, 14, 0, Math.PI * 2); ctx.stroke(); }
      else marker(ctx, [[px - 12, py], [px, py - 6], [px + 12, py + 2]], 5, "#6d655c", 1100 + q, tick);
    }
    ctx.restore();
  }

  return {
    backdrop(ctx, cam) {
      const seen = cam.seen(), w = seen.x2 - seen.x1, h = seen.y2 - seen.y1;
      ctx.fillStyle = kit.PAPER; ctx.fillRect(seen.x1, seen.y1, w, h);
      const sw = Math.max(w, h * (16 / 9)) * 1.06, sh = sw * (sky.height / sky.width);
      ctx.drawImage(sky, seen.x1 + (w - sw) / 2 - cam.x * 0.03 * cam.zoom, seen.y1 + (h - sh) / 2 - cam.y * 0.02 * cam.zoom + h * 0.04, sw, sh);
    },

    stage(ctx, state) {
      const v = state.stageVars, now = state.frame, tick = Math.floor(now / 7);
      // the lower deck, its underside and the pillars
      for (const f of restFills) colorIn(ctx, f.p, CONCRETE);
      pieces.rest.strokes.forEach((s, n) => marker(ctx, s.p, s.w, s.c, 10 + n, tick));
      deckDashes(ctx, lower, 18, tick, 400);
      // scorch marks where things blew up, fading
      SLOTS.forEach((slot, i) => {
        const t = now - v[vk(i, "bt")];
        if (t < 0 || t > 900) return;
        const bx = v[vk(i, "bx")], top = deckTop(slot.lane, bx);
        if (top === null) return;
        ctx.save(); ctx.globalAlpha = 0.55 * (1 - t / 900); ctx.fillStyle = "#3a332c";
        ctx.beginPath(); ctx.ellipse(bx, top + 2, KINDS[slot.kind].half * 0.9, 9, 0, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      });
      // bottom-lane traffic in front of the pillars, then the top deck and its traffic
      const drawLane = (l) => SLOTS.forEach((slot, i) => { if (slot.lane === l && (v[vk(i, "s")] === 1 || v[vk(i, "s")] === 2)) vehicle(ctx, v, i, now, tick); });
      drawLane(1);
      for (const f of pieces.upper.fills) colorIn(ctx, f.p, CONCRETE);
      pieces.upper.strokes.forEach((s, n) => marker(ctx, s.p, s.w, s.c, 200 + n, tick));
      deckDashes(ctx, upper, 13, tick, 500);
      drawLane(0);
      LANES.forEach((_, l) => {
        const due = v[`L${l}next`] - now;
        if (due >= 0 && due <= HORN) horn(ctx, l, due, now, tick);
      });
    },

    front(ctx, state) {
      const v = state.stageVars, now = state.frame, tick = Math.floor(now / 4);
      SLOTS.forEach((slot, i) => {
        const t = now - v[vk(i, "bt")];
        if (t >= 0 && t < 40) boom(ctx, v[vk(i, "bx")], v[vk(i, "by")], t, i, KINDS[slot.kind].boom * 0.8, tick);
      });
    },
  };
}

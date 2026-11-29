// DEFAULT, drawn live from the maker's strokes (art/strokes.json: the island in "rest", the three platforms, the five
// grass tufts), straightened where they had to be floors. Nothing here changes play; it just keeps the island
// breathing: the tufts sway in a breeze and bend away from whoever walks through them, a butterfly sits on one and
// flutters up when someone comes close, and now and then flits to another. Behind it, a sky made from the drawing.
//
// Render only: everything is a function of the frame and where the fighters are.
export default function make(kit) {
  const { marker, piece, colorIn, shift, noise } = kit;
  const pieces = kit.art["art/strokes.json"], sky = kit.art["art/sky.webp"];
  const PLATS = ["platL", "platM", "platR"].map((k) => pieces[k]);
  const TUFTS = [0, 1, 2, 3, 4].map((k) => {
    const v = pieces[`tuft${k}`], [x1, y1, x2] = v.rect;
    return { v, x: (x1 + x2) / 2, h: -y1 };
  });

  const live = (f) => f.action !== "dead" && f.action !== "respawn" && f.stocks > 0;

  // How far (degrees, + leans right) tuft k leans: a breeze, plus pushed flat away from anyone in it.
  function tuftLean(state, t, k, now) {
    let lean = Math.sin(now * 0.045 + k * 1.9) * 5 + Math.sin(now * 0.017 + k) * 3;
    for (const f of state.fighters) {
      if (!live(f) || f.y < -140 || f.y > 20) continue;
      const dx = t.x - f.x, near = 1 - Math.min(1, Math.abs(dx) / 70);
      if (near > 0) lean += Math.sign(dx || 1) * near * 55 * (1 - Math.max(0, -f.y) / 140);
    }
    return Math.max(-65, Math.min(65, lean));
  }
  // A tuft's point bent about its root, more toward the tips.
  const bend = (t, lean) => ([x, y]) => {
    const k = Math.min(1, -y / t.h), a = (lean * k * Math.PI) / 180;
    return [t.x + (x - t.x) * Math.cos(a) - y * Math.sin(a), (x - t.x) * Math.sin(a) + y * Math.cos(a)];
  };

  // The butterfly: rests on one tuft a while (ORDER, HOLD frames), then flies to the next over FLY frames.
  const ORDER = [2, 4, 1, 3, 0], HOLD = 900, FLY = 200;
  function butterfly(ctx, state, now, tick, leans) {
    const cycle = Math.floor(now / (HOLD + FLY)), t = now % (HOLD + FLY);
    const from = TUFTS[ORDER[cycle % 5]], to = TUFTS[ORDER[(cycle + 1) % 5]];
    const perch = (tf, k) => bend(tf, leans[TUFTS.indexOf(tf)])([tf.x + 4, -tf.h - 4 + k]);
    let [x, y] = perch(from, 0), flying = 0;
    if (t >= HOLD) {
      const k = (t - HOLD) / FLY, e = k * k * (3 - 2 * k), [bx, by] = perch(to, 0);
      x = x + (bx - x) * e + Math.sin(k * 19) * 22;
      y = y + (by - y) * e - Math.sin(k * Math.PI) * 170 + Math.sin(k * 31) * 12;
      flying = 1;
    }
    // shy: lifts off its perch while anyone is close, settles when they go
    let shy = 0;
    for (const f of state.fighters) {
      if (!live(f)) continue;
      const d = Math.hypot(f.x - x, f.y - 60 - y);
      shy = Math.max(shy, 1 - Math.min(1, Math.max(0, d - 60) / 160));
    }
    const up = Math.max(flying, shy);
    y -= shy * 110 * (1 - flying) + Math.sin(now * 0.21) * 8 * up;
    x += Math.sin(now * 0.13) * 14 * shy * (1 - flying);
    const flap = up ? Math.abs(Math.sin(now * 0.75)) : 0.25 + Math.sin(now * 0.04) * 0.15;
    const dir = flying && to.x < from.x ? -1 : 1;
    ctx.save();
    ctx.translate(x, y); ctx.scale(dir * 1.7, 1.7);
    for (const s of [-1, 1]) {
      const w = 15 * (0.35 + 0.65 * (1 - flap));
      const wing = (ox, oy, r) => [[0, 0], [ox * s * w / 15, -oy], [(ox + r) * s * w / 15, -oy + r * 0.6], [0, 2]];
      ctx.beginPath(); wing(10, 14, 6).forEach(([a, b], i) => (i ? ctx.lineTo(a, b) : ctx.moveTo(a, b))); ctx.closePath();
      ctx.fillStyle = "#f6c64a"; ctx.fill();
      marker(ctx, wing(10, 14, 6), 2.5, "orange", 700 + s, tick);
      marker(ctx, [[0, 2], [s * w * 0.6, 10], [0, 6]], 2.5, "orange", 710 + s, tick);
    }
    marker(ctx, [[0, -6], [0, 6]], 3.5, "black", 720, tick);
    marker(ctx, [[0, -6], [-3, -13]], 1.5, "black", 721, tick);
    marker(ctx, [[0, -6], [3, -13]], 1.5, "black", 722, tick);
    ctx.restore();
  }

  // Two clouds of its own drifting across, slower than the fighters' world, in front of the sky's.
  function clouds(ctx, cam, now) {
    for (let k = 0; k < 2; k++) {
      const span = kit.VIEW_W + 600, x = ((now * (0.12 + k * 0.05) + k * 900) % span) - 300 - cam.x * 0.05 * cam.zoom;
      const y = kit.VIEW_H * (0.22 + k * 0.2) - cam.y * 0.04 * cam.zoom, r = 62 - k * 14;
      // puffs on a flat base, like the sky's own clouds: every shape stroked thick in blue, then filled white over
      // it, so only the outside edge shows
      const puffs = [[-1.5, 0.3, 0.5], [-0.75, 0.05, 0.7], [0.25, -0.1, 0.9], [1.2, 0.15, 0.65], [1.85, 0.35, 0.45]];
      const shapes = () => {
        ctx.beginPath();
        for (const [px, py, pr] of puffs) { ctx.moveTo(x + (px + pr) * r, y + py * r); ctx.arc(x + px * r, y + py * r, pr * r, 0, Math.PI * 2); }
        ctx.roundRect(x - 1.9 * r, y + 0.1 * r, 4.1 * r, 0.55 * r, 0.27 * r);
      };
      ctx.save(); ctx.globalAlpha = 0.92;
      shapes(); ctx.strokeStyle = "#8fb9e2"; ctx.lineWidth = 12; ctx.lineJoin = "round"; ctx.stroke();
      shapes(); ctx.fillStyle = "#f8fbff"; ctx.fill();
      ctx.restore();
    }
  }

  return {
    backdrop(ctx, cam, state) {
      const seen = cam.seen(), w = seen.x2 - seen.x1, h = seen.y2 - seen.y1;
      ctx.fillStyle = kit.PAPER; ctx.fillRect(seen.x1, seen.y1, w, h);
      const sw = Math.max(w, h * (16 / 9)) * 1.05, sh = sw * (9 / 16);
      ctx.drawImage(sky, seen.x1 + (w - sw) / 2 - cam.x * 0.03 * cam.zoom, seen.y1 + (h - sh) / 2 - cam.y * 0.02 * cam.zoom, sw, sh);
      clouds(ctx, cam, state.frame);
    },

    stage(ctx, state) {
      const now = state.frame, tick = Math.floor(now / 7);

      // the platforms: planks colored in under their outlines and hatching, so they read as something to stand on
      PLATS.forEach((v, k) => {
        colorIn(ctx, v.strokes[0].p, "#b08c5f");
        piece(ctx, v, (p) => p, tick, 10 + k);
      });

      // the island: soil under everything, then each area in the color around it
      colorIn(ctx, pieces.rest.base, "brown");
      piece(ctx, pieces.rest, (p) => p, tick, 1);

      const leans = TUFTS.map((t, k) => tuftLean(state, t, k, now));
      TUFTS.forEach((t, k) => piece(ctx, t.v, bend(t, leans[k]), tick, 30 + k));
      butterfly(ctx, state, now, tick, leans);
    },
  };
}

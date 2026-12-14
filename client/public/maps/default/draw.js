// DEFAULT, drawn live from the maker's strokes (art/strokes.json: the island in "rest", the three platforms, the five
// grass tufts), straightened where they had to be floors. Nothing here changes play; it just keeps the island
// breathing: the tufts sway in a breeze and bend away from whoever walks through them. Behind it, a sky made from the drawing.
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
      shapes(); ctx.strokeStyle = "#c2d4e3"; ctx.lineWidth = 12; ctx.lineJoin = "round"; ctx.stroke();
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
    },
  };
}

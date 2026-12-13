// Sky Island, drawn live from Ben's strokes (art/strokes.json: his drawing as marker paths and the areas they close
// off, cut into pieces: island, tree, fan0, fan1, tip0, tip1, plane). Paths are redrawn every frame, so they stay
// crisp at any zoom, boil a little, and move: the tree bends through stage.js's bendTree (the same points the sim
// uses), the propellers' own spokes spin, the plane slides along its path. Areas are colored in with a lighter
// marker of the color around them. Behind it, a sky and far islands generated from his drawing (art/sky.webp,
// art/far.webp).
//
// Render only: Math is fine here, the canvas is everything. What the sim decided is in state.stageVars and
// state.platOffsets; geometry and poses come from stage.js through kit.shared.
export default function make(kit) {
  const { marker, piece, colorIn, edgeColor, shift, trig, topNow, hubOf, isSpoke, spin, flames, wind, noise, PEN, wash, hatch } = kit;
  const { TREE, FANS, ROOTS, PLANE_I, BRANCHES, ground, bendTree, treePose, landingAt, lurch } = kit.shared;
  const pieces = kit.art["art/strokes.json"], sky = kit.art["art/sky.webp"], far = kit.art["art/far.webp"];
  const topAt = (x) => {
    const t = ground.top;
    if (x <= t[0][0]) return t[0][1];
    for (let k = 1; k < t.length; k++) if (x <= t[k][0]) return t[k - 1][1] + ((t[k][1] - t[k - 1][1]) * (x - t[k - 1][0])) / (t[k][0] - t[k - 1][0]);
    return t[t.length - 1][1];
  };
  const WOOD = "#f6e3bf";

  // The green of the grass, colored in along the top of the island under the grass line.
  function grassWash(ctx, jolt) {
    const area = (p) => Math.abs(p.reduce((t, q, i) => t + q[0] * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * q[1], 0)) / 2;
    const top = pieces.island.fills.filter((f) => f.tags.green).sort((x, y) => area(y.p) - area(x.p))[0];
    if (!top) return;
    const y0 = Math.min(...top.p.map((p) => p[1]));
    ctx.save();
    ctx.beginPath();
    top.p.forEach(([x, y], i) => (i ? ctx.lineTo(x, y + jolt) : ctx.moveTo(x, y + jolt)));
    ctx.closePath(); ctx.clip();
    const g = ctx.createLinearGradient(0, y0 + jolt, 0, y0 + jolt + 70);
    g.addColorStop(0, wash("green")); g.addColorStop(0.75, wash("green")); g.addColorStop(1, "rgba(205,231,178,0)");
    ctx.fillStyle = g; ctx.fillRect(-2000, y0 + jolt - 10, 4000, 90);
    ctx.fillStyle = hatch(ctx, "green"); ctx.fillRect(-2000, y0 + jolt - 10, 4000, 60);
    ctx.restore();
  }

  // A branch along a standable top: a brown limb with a few leaves on it (the drawing doesn't show where to stand).
  function branch(ctx, top, seed, tick) {
    marker(ctx, top, 9, "brown", seed, tick);
    const [x1, y1] = top[0], [x2, y2] = top[top.length - 1];
    for (let k = 1; k < 5; k++) {
      const x = x1 + ((x2 - x1) * k) / 5, y = y1 + ((y2 - y1) * k) / 5;
      marker(ctx, [[x, y - 4], [x + (k % 2 ? 9 : -9), y - 17]], 4.5, "green", seed * 10 + k, tick);
    }
  }

  // The chop cut: a wedge bitten into the trunk at the top of the stump, on the side the blows come from, deeper and
  // taller with `k` (0–1) of the damage, its pale inside showing with growth rings. The upper lip moves with the
  // tree, the lower stays on the stump, so it gapes open as the tree goes over. Chips heap up at the stump's foot.
  function wedge(ctx, at, k, side, jolt, tick) {
    const edge = TREE.edges[side > 0 ? 1 : 0], width = TREE.edges[1] - TREE.edges[0];
    const y = TREE.cut, depth = width * (0.18 + 0.62 * k), half = 12 + k * 30;
    const apex = [edge - side * depth, y];
    const upper = [[edge + side * 3, y - half], apex].map(at);
    const lower = [[apex[0], apex[1] + jolt], [edge + side * 3, y + half * 0.8 + jolt]];
    ctx.save();
    ctx.beginPath(); [...upper, ...lower].forEach(([x, wy], i) => (i ? ctx.lineTo(x, wy) : ctx.moveTo(x, wy))); ctx.closePath();
    ctx.fillStyle = WOOD; ctx.fill();
    ctx.clip();
    const c = at([edge - side * depth * 0.55, y]);
    for (let r = 6; r < depth + half; r += 9) marker(ctx, [[c[0] - r, c[1] - 2], [c[0], c[1] - r * 0.35], [c[0] + r, c[1] - 2]], 2, "#d7b27c", 60 + r, tick);
    ctx.restore();
    marker(ctx, upper, 7, "brown", 51, tick);
    marker(ctx, lower, 7, "brown", 52, tick);
    const heap = Math.round(k * 9);
    for (let i = 0; i < heap; i++) {
      const x = edge + side * (14 + (i % 5) * 13 + (i > 4 ? 6 : 0)), cy = topAt(x) + jolt - 4 - (i > 4 ? 8 : 0);
      ctx.save(); ctx.translate(x, cy); ctx.rotate(noise(i * 7) * 3);
      ctx.fillStyle = WOOD; ctx.fillRect(-6, -3, 12, 6);
      ctx.strokeStyle = PEN.brown; ctx.lineWidth = 2.5; ctx.strokeRect(-6, -3, 12, 6);
      ctx.restore();
    }
  }

  // The felled canopy hitting the grass: dust rolling out both ways, leaves bursting off it, impact lines, over 40 frames.
  function impact(ctx, at, t, jolt, tick) {
    const k = t / 40, y = at.y + jolt, ease = 1 - (1 - k) * (1 - k);
    ctx.save();
    for (let i = 0; i < 10; i++) {
      const side = i % 2 ? 1 : -1, n = Math.floor(i / 2);
      const x = at.x + side * (40 + n * 55 + ease * (120 + n * 50)), r = 34 + ease * 46 - n * 4, cy = y - 14 - ease * 26 - (n % 2) * 14;
      ctx.globalAlpha = Math.min(1, 1.4 * (1 - k));
      ctx.fillStyle = "#f1e7d4";
      ctx.beginPath(); ctx.ellipse(x, cy, r, r * 0.75, 0, 0, Math.PI * 2); ctx.fill();
      const loop = [];
      for (let a = 0; a <= 14; a++) loop.push([x + Math.cos((a / 14) * Math.PI * 2) * r * (a % 2 ? 0.9 : 1.02), cy + Math.sin((a / 14) * Math.PI * 2) * r * 0.72]);
      marker(ctx, loop, 4, "#a8977d", 80 + i, tick);
    }
    ctx.globalAlpha = Math.max(0, 1 - k);
    ctx.strokeStyle = PEN.green; ctx.lineWidth = 3.5; ctx.fillStyle = wash("green");
    for (let i = 0; i < 12; i++) {
      const a = Math.PI * (1.08 + (i / 11) * 0.84), sp = 7 + (i % 4) * 2.5;
      const x = at.x + Math.cos(a) * sp * t * 1.4, ly = y - 60 + Math.sin(a) * sp * t + 0.22 * t * t;
      ctx.beginPath(); ctx.ellipse(x, ly, 10, 5, t * 0.3 + i, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    ctx.globalAlpha = Math.max(0, 1 - k * 1.8);
    for (let i = 0; i < 7; i++) {
      const a = Math.PI + (i + 0.5) * (Math.PI / 7), r1 = 120 + ease * 90, r2 = r1 + 70;
      marker(ctx, [[at.x + Math.cos(a) * r1, y + Math.sin(a) * r1 * 0.7], [at.x + Math.cos(a) * r2, y + Math.sin(a) * r2 * 0.7]], 7, "black", 90 + i, tick);
    }
    ctx.restore();
  }

  // Leaves drifting off a tree that's close to coming down (more the closer it is).
  function fallingLeaves(ctx, now, k) {
    const [bx, by] = TREE.base;
    const n = Math.round((k - 0.35) * 14);
    ctx.save(); ctx.strokeStyle = PEN.green; ctx.lineWidth = 4; ctx.lineCap = "round"; ctx.fillStyle = wash("green");
    for (let i = 0; i < n; i++) {
      const period = 150 + i * 23, t = ((now + i * 61) % period) / period;
      const x = bx - 220 + ((i * 97) % 440) + Math.sin(t * 9 + i) * 18, y = by - 420 + t * 420;
      ctx.globalAlpha = 1 - t;
      ctx.beginPath(); ctx.ellipse(x, y, 8, 4, t * 6 + i, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    ctx.restore();
  }

  // Wood chips flying out of the cut, `since` frames after a hit.
  function chips(ctx, since, side, jolt) {
    const x0 = TREE.edges[side > 0 ? 1 : 0], y0 = TREE.cut + jolt;
    ctx.save(); ctx.fillStyle = WOOD; ctx.strokeStyle = PEN.brown; ctx.lineWidth = 2.5;
    for (let i = 0; i < 6; i++) {
      const vx = side * (3 + (i % 3) * 2.2), vy = -6 + i * 1.3;
      const x = x0 + vx * since, y = y0 + vy * since + 0.35 * since * since;
      ctx.globalAlpha = 1 - since / 18;
      ctx.save(); ctx.translate(x, y); ctx.rotate(since * 0.4 + i);
      ctx.fillRect(-6, -3, 12, 6); ctx.strokeRect(-6, -3, 12, 6);
      ctx.restore();
    }
    ctx.restore();
  }

  return {
    // The sky a little bigger than the view, drifting the least; the far islands a pale band across the lower middle.
    backdrop(ctx, cam) {
      const seen = cam.seen(), w = seen.x2 - seen.x1, h = seen.y2 - seen.y1;
      ctx.fillStyle = kit.PAPER; ctx.fillRect(seen.x1, seen.y1, w, h);
      const sw = Math.max(w, h * (16 / 9)) * 1.05, sh = sw * (9 / 16);
      ctx.drawImage(sky, seen.x1 + (w - sw) / 2 - cam.x * 0.03 * cam.zoom, seen.y1 + (h - sh) / 2 - cam.y * 0.02 * cam.zoom, sw, sh);
      const fw = kit.VIEW_W * 1.15, fh = fw * (9 / 16);
      ctx.save(); ctx.globalAlpha = 0.6;
      ctx.drawImage(far, kit.VIEW_W / 2 - fw / 2 - cam.x * 0.12 * cam.zoom, kit.VIEW_H * 0.66 - fh / 2 - cam.y * 0.06 * cam.zoom, fw, fh);
      ctx.restore();
    },

    stage(ctx, state, stage) {
      const v = state.stageVars, now = state.frame, tick = Math.floor(now / 7);
      const jolt = lurch(now - v.lurchT);

      // the plane, and marker speed lines behind it
      const plane = state.platOffsets[PLANE_I];
      if (plane && !plane.off) {
        piece(ctx, pieces.plane, shift(plane.dx, plane.dy), tick, 7);
        const [x1, y1, , y2] = pieces.plane.rect;
        for (let k = 0; k < 3; k++) {
          const y = y1 + plane.dy + (y2 - y1) * (0.4 + k * 0.14), x = x1 + plane.dx - 30 - k * 22;
          marker(ctx, [[x, y], [x - 90 - k * 25, y]], 4, "black", 900 + k, tick);
        }
      }

      // the tree: bends from the stump, more the higher up, and squashes onto the grass rather than through it
      const pose = treePose(v, now);
      let cut = null;
      if (pose.fade > 0) {
        const hurt = v.tree === 0 ? 1 - v.treeHp / TREE.hp : 0;
        const struck = now - v.treeStruck;
        const shake = v.tree === 0 && struck < 14 ? Math.sin(struck * 2.4) * (14 - struck) * 0.3 : 0;
        const sway = Math.sin(now * 0.025) * (1 + hurt * 4);
        const down = v.tree !== 0;
        const lean = down ? pose.lean : shake + sway;
        const at = (p) => { const [x, y] = bendTree(p[0], p[1], lean, pose.scale, down, trig); return [x, y + jolt]; };
        ctx.save();
        ctx.globalAlpha = pose.fade;
        piece(ctx, pieces.tree, at, tick, 2);
        ctx.restore();
        if (v.tree <= 1 && (hurt > 0 || v.tree === 1)) cut = () => wedge(ctx, at, v.tree === 1 ? 1 : hurt, v.treeCut, jolt, tick);
        if (v.tree === 2 && now - v.treeT < 40) impact(ctx, landingAt(v.treeDir), now - v.treeT, jolt, tick);
        if (hurt > 0.35) fallingLeaves(ctx, now, hurt);
        if (v.tree === 0 && struck < 18) chips(ctx, struck, v.treeCut, jolt);
      }

      // the island: soil colored brown, with the grass's green running along under the grass line; the cut goes over
      // the stump
      piece(ctx, pieces.island, shift(0, jolt), tick, 1, { colorOf: (f) => (f.tags.green ? "brown" : edgeColor(f)), between: () => grassWash(ctx, jolt) });
      if (cut) cut();

      // the branches you can stand on
      for (const i of BRANCHES) { const t = topNow(state, stage, i); if (t) branch(ctx, t, i, tick); }

      // cracks over a root that's been hit; the root tips, hanging or falling
      ROOTS.forEach((root, k) => {
        const hits = v[`root${k}`] === 0 ? v[`root${k}Hits`] : 0;
        const y = topAt(root.x) + jolt;
        for (let c = 0; c < hits; c++) {
          const s = c % 2 ? 1 : -1, x = root.x + s * (6 + c * 9);
          marker(ctx, [[x, y + 2], [x + s * 14, y + 22], [x + s * 6, y + 40 + c * 6]], 3.5, "black", 700 + c, tick);
        }
        const tip = pieces[`tip${k}`];
        if (v[`root${k}`] === 0) piece(ctx, tip, shift(0, jolt), tick, 20 + k);
        else if (v[`root${k}`] === 1) piece(ctx, tip, shift(0, v[`root${k}Y`] - root.tip), tick, 20 + k);
      });

      // the propellers: their own spokes spin inside the drawn housing; flames above say "hot", wind below says "down"
      FANS.forEach((fan, k) => {
        const vp = pieces[`fan${k}`], hub = hubOf(vp), cy = fan.y + jolt, turn = now * 0.33 * (k ? -1 : 1);
        vp.strokes.forEach((s, i) => {
          const spoke = isSpoke(s, hub);
          marker(ctx, s.p.map((p) => { const [x, y] = spoke ? spin(p, hub, turn) : p; return [x, y + jolt]; }), s.w, s.c, 500 + k * 50 + i, tick);
        });
        flames(ctx, fan.x1 + 20, fan.x2 - 20, cy - 40, now, k);
        wind(ctx, fan.x1 + 20, fan.x2 - 20, cy + 50, now, k);
      });
    },
  };
}

// DEFAULT: the maker's plain floating island with three ledges over it ("nothing special happens, keep it boring").
// So the sim is quiet on purpose: a flat main floor and three pass-through platforms, centered and level, nothing
// that hurts or moves. The life is all in the drawing (draw.js). World: 1.2 units a pad pixel, the grass at y 0.
export default function make(api) {
  const { topAt } = api;

  const LEFT = -607, RIGHT = 607;
  const ground = { x1: LEFT, x2: RIGHT, y: 0, solid: true, bottom: 60 };
  // The island under the grass narrows to a point: solid blocks stepping in along the drawn outline, so you can't
  // stand on air beside it or bump an invisible ceiling under its sides.
  const UNDER = [[-575, 575, 60, 150], [-490, 480, 150, 260], [-420, 360, 260, 340], [-330, 260, 340, 400], [-200, 150, 400, 460], [-100, 40, 460, 510]]
    .map(([x1, x2, y, bottom]) => ({ x1, x2, y, solid: true, bottom }));

  // The three platforms' tops, flattened and centered from the drawing (art/strokes.json is straightened to match).
  const PLATS = [
    { x1: -395, x2: -203, y: -190 },
    { x1: -92, x2: 98, y: -292 },
    { x1: 208, x2: 388, y: -190 },
  ];

  const BLAST = { left: LEFT - 760, right: RIGHT + 760, top: -1350, bottom: 980 };
  const spawnAt = (x, facing) => ({ x, y: topAt(ground, x), facing });

  return {
    stage: {
      platforms: [ground, ...UNDER, ...PLATS],
      ledges: [
        { x: LEFT, y: 0, side: -1, platform: 0 },
        { x: RIGHT, y: 0, side: 1, platform: 0 },
      ],
      blast: BLAST,
      camera: { left: BLAST.left + 200, right: BLAST.right - 200, top: BLAST.top + 150, bottom: BLAST.bottom - 180, minWidth: 1800 },
      spawns: [spawnAt(-420, 1), spawnAt(420, -1), spawnAt(-150, 1), spawnAt(150, -1)],
      respawn: { x: 0, y: -600 },
    },
    shared: { PLATS },
  };
}

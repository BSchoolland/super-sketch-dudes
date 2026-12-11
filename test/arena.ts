import type { Platform, PlatformMotion, Stage } from "../shared/types";
import { topAt } from "../shared/ground";

/**
 * Stages for engine tests, built from blocks and thin platforms. A sloped `top` is [dx, dy] points from the piece's
 * (x, y), dx running 0 to w; a block's bottom stays flat at y + h.
 */
export interface TestBlock { kind: "terrain"; x: number; y: number; w: number; h: number; top?: [number, number][] }
export interface TestPlatform { kind: "platform"; x: number; y: number; w: number; motion?: PlatformMotion }
export type TestPiece = TestBlock | TestPlatform;
export type TestSpawn = Stage["spawns"][number];

/** The floor most tests stand on: -560..560 at y 0, 260 deep. */
export const FLOOR: TestBlock = { kind: "terrain", x: -560, y: 0, w: 1120, h: 260 };

const BLAST = { side: 750, top: 850, bottom: 260 };
const CAMERA_INSET = { side: 200, top: 150, bottom: 140 };

const topSpan = (p: TestPiece) => p.kind === "terrain" && p.top ? { lo: Math.min(...p.top.map((v) => v[1])), hi: Math.max(...p.top.map((v) => v[1])) } : { lo: 0, hi: 0 };

/** Four spawns spread along a block's top, facing in. */
export function spawnsOn(b: TestBlock): TestSpawn[] {
  const cx = b.x + b.w / 2, half = b.w / 2;
  return [
    { x: cx - half * 0.7, y: b.y, facing: 1 },
    { x: cx + half * 0.7, y: b.y, facing: -1 },
    { x: cx - half * 0.23, y: b.y, facing: 1 },
    { x: cx + half * 0.23, y: b.y, facing: -1 },
  ];
}

/**
 * Platforms are the blocks in the order given, then the thin platforms; the first block is the ground (spawns default
 * onto it, respawn is over it). Every block corner open to the air is a ledge, and the blast zone and camera sit clear
 * of everything, moving platforms' whole paths included.
 */
export function testStage(id: string, pieces: TestPiece[], spawns?: TestSpawn[]): Stage {
  const blocks = pieces.filter((p): p is TestBlock => p.kind === "terrain");
  const thin = pieces.filter((p): p is TestPlatform => p.kind === "platform");
  const ground = blocks[0];
  if (!ground) throw new Error(`test stage ${id} has no block`);
  const topOf = (p: TestPiece): Pick<Platform, "y" | "top"> =>
    p.kind === "terrain" && p.top ? { y: p.y + topSpan(p).lo, top: p.top.map(([dx, dy]) => [p.x + dx, p.y + dy]) } : { y: p.y };
  const platforms: Platform[] = [
    ...blocks.map((b): Platform => ({ x1: b.x, x2: b.x + b.w, ...topOf(b), solid: true, bottom: b.y + b.h })),
    ...thin.map((p): Platform => ({ x1: p.x, x2: p.x + p.w, y: p.y, ...(p.motion ? { motion: p.motion } : {}) })),
  ];
  // a corner is a ledge unless another block fills the air beside it or stands on it
  const solidAt = (x: number, y: number) => blocks.some((b, i) => x > b.x && x < b.x + b.w && y > topAt(platforms[i], x) && y < b.y + b.h);
  const ledges = blocks.flatMap((b, i) => [
    { x: b.x, y: topAt(platforms[i], b.x), side: -1 as const, platform: i },
    { x: b.x + b.w, y: topAt(platforms[i], b.x + b.w), side: 1 as const, platform: i },
  ]).filter((l) => !solidAt(l.x + l.side * 2, l.y + 2) && !solidAt(l.x - l.side * 2, l.y - 2));
  let x1 = Infinity, x2 = -Infinity, y1 = Infinity, y2 = -Infinity;
  for (const b of blocks) { x1 = Math.min(x1, b.x); x2 = Math.max(x2, b.x + b.w); y1 = Math.min(y1, b.y + topSpan(b).lo); y2 = Math.max(y2, b.y + b.h); }
  for (const p of thin) {
    const m = p.motion;
    const box = !m ? { x1: p.x, x2: p.x + p.w, y1: p.y, y2: p.y }
      : m.kind === "line" ? { x1: Math.min(p.x, p.x + m.dx), x2: Math.max(p.x + p.w, p.x + p.w + m.dx), y1: Math.min(p.y, p.y + m.dy), y2: Math.max(p.y, p.y + m.dy) }
      : { x1: m.cx - m.rx - p.w / 2, x2: m.cx + m.rx + p.w / 2, y1: m.cy - m.ry, y2: m.cy + m.ry };
    x1 = Math.min(x1, box.x1); x2 = Math.max(x2, box.x2); y1 = Math.min(y1, box.y1); y2 = Math.max(y2, box.y2);
  }
  const blast = { left: x1 - BLAST.side, right: x2 + BLAST.side, top: y1 - BLAST.top, bottom: y2 + BLAST.bottom };
  return {
    id, name: id.toUpperCase(), platforms, ledges, blast,
    camera: { left: blast.left + CAMERA_INSET.side, right: blast.right - CAMERA_INSET.side, top: blast.top + CAMERA_INSET.top, bottom: blast.bottom - CAMERA_INSET.bottom, minWidth: 900 },
    spawns: spawns ?? spawnsOn(ground),
    respawn: { x: ground.x + ground.w / 2, y: ground.y + topSpan(ground).lo - 440 },
    theme: "test",
  };
}

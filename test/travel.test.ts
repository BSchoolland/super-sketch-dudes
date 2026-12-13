import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { buildGenerated } from "../shared/gen/load";
import { registerFighter } from "../shared/fighters/index";
import { SPRITE_CELLS } from "../shared/gen/sprite";
import { probeTravel, stalled } from "../generator/travel";

const source = readFileSync(new URL("../generator/exemplar/sword-guy.fighter.js", import.meta.url), "utf8");
const sprite = { px: 512, feetPx: 448, heightPx: 300, anims: {}, cells: Object.fromEntries(SPRITE_CELLS.map((c) => [c, `/gen/x/${c}.png`])) };
const LUNGE = "f.vx = f.moveFacing * (9 + c * 7);";
const fighter = async (id: string, src: string) => {
  const def = await buildGenerated({ id, source: src, sprite, description: "" });
  registerFighter(def);
  return def;
};

describe("the travel check", () => {
  it("leaves the exemplar's moves alone, the fixed-speed DRIVE lunge included", async () => {
    const probes = probeTravel(await fighter("gen-travel-ok", source));
    const drive = probes.find((p) => p.move === "sspecial")!;
    expect(drive.travel).toBeGreaterThan(drive.intended * 0.8);
    expect(stalled(probes)).toEqual([]);
  });

  it("flags a lunge that builds speed by reading f.vx back and adding to it", async () => {
    const src = source.replace(LUNGE, "f.vx = f.moveFacing * Math.min(9 + c * 7, Math.abs(f.vx) + 0.6);");
    expect(src).not.toBe(source);
    const def = await fighter("gen-travel-readback", src);
    const bad = stalled(probeTravel(def));
    expect(bad.map((p) => p.move)).toEqual(["sspecial"]);
    expect(Math.abs(bad[0].travel)).toBeLessThan(5);
    expect(bad[0].intended).toBeGreaterThan(80);
  });

  it("passes the same lunge when it keeps its own speed in f.special", async () => {
    const src = source
      .replace("special: () => ({ drop: 0 }),", "special: () => ({ drop: 0, speed: 0 }),")
      .replace("if (f.frame === 1) f.bars.drive = 0;", "if (f.frame === 1) { f.bars.drive = 0; f.special.speed = 0; }")
      .replace(LUNGE, "f.special.speed = Math.min(9 + c * 7, f.special.speed + 0.6);\n          f.vx = f.moveFacing * f.special.speed;");
    expect(src.match(/f\.special\.speed/g)?.length).toBe(4);
    const probes = probeTravel(await fighter("gen-travel-own-speed", src));
    expect(probes.find((p) => p.move === "sspecial")!.travel).toBeGreaterThan(80);
    expect(stalled(probes)).toEqual([]);
  });
});

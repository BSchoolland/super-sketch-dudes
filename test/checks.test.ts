import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { runChecks } from "../generator/checks";
import { SPRITE_CELLS } from "../shared/gen/sprite";

const source = readFileSync(new URL("../generator/exemplar/sword-guy.fighter.js", import.meta.url), "utf8");
const sprite = { px: 512, feetPx: 448, heightPx: 300, anims: {}, cells: Object.fromEntries(SPRITE_CELLS.map((c) => [c, `/gen/x/${c}.png`])) };
const bundle = (id: string, src: string) => ({ id, source: src, sprite, description: "" });

describe("generator checks", () => {
  it("passes the exemplar and reports the ladder, recovery and kill percents", async () => {
    const r = await runChecks({ bundle: bundle("gen-check-ok", source) });
    expect(r.failures).toEqual([]);
    expect(Object.keys(r.ladder)).toEqual(["woodstove", "slugbert", "rocket", "wizard"]);
    expect(r.recovery).toBeGreaterThanOrEqual(6);
    expect(r.killPercents.fsmash).toBeLessThan(300);
  });

  it("passes the second exemplar, the caster", async () => {
    const wizard = readFileSync(new URL("../generator/exemplar/fire-wizard.fighter.js", import.meta.url), "utf8");
    const r = await runChecks({ bundle: bundle("gen-check-wizard", wizard) });
    expect(r.failures).toEqual([]);
  });

  it("fails a fighter whose uspecial doesn't rise, and a throwing hook, each with a specific message", async () => {
    const broken = source
      .replace("f.vy = -11 + (f.frame - 5) * 0.3;", "f.vy = 2;").replace("jumps: 2", "jumps: 1")
      .replace("drive: ({ f, input, state }) => {", "drive: ({ f, input, state }) => {\n        if (f.frame === 3) throw new Error(\"kaboom\");");
    expect(broken).not.toBe(source);
    const r = await runChecks({ bundle: bundle("gen-check-bad", broken) });
    const msgs = r.failures.map((f) => f.msg).join("\n");
    expect(msgs).toMatch(/recovery: .* made it back [0-5]\/10/);
    expect(msgs).toMatch(/hook of move sspecial threw \d+x: "kaboom"/);
    expect(r.ok).toBe(false);
  });

  it("fails a fighter whose lunge reads f.vx back and adds to it, so it never leaves the spot on the ground", async () => {
    const stalls = source.replace("f.vx = f.moveFacing * (9 + c * 7);", "f.vx = f.moveFacing * Math.min(9 + c * 7, Math.abs(f.vx) + 0.6);");
    expect(stalls).not.toBe(source);
    const r = await runChecks({ bundle: bundle("gen-check-stall", stalls) });
    expect(r.failures.map((f) => f.msg)).toEqual([expect.stringMatching(/^travel: sspecial goes nowhere on the ground\. Its hook drive writes f\.vx on \d+ frames and asks for \d+ units of travel, but started standing it moved -?\d+\./)]);
  });

  it("stops at lint and build problems", async () => {
    const r = await runChecks({ bundle: bundle("gen-check-lint", source.replace("const stats = {", "const r0 = Math.random();\n  const stats = {")) });
    expect(r.failures.map((f) => f.msg)).toEqual([expect.stringMatching(/^lint: line \d+: non-deterministic Math/)]);
  });
});

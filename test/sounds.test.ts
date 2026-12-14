import { beforeAll, describe, expect, it } from "vitest";
import { createMatch, step } from "../shared/sim";
import { startMove } from "../shared/fighter";
import { B, EMPTY_INPUT } from "../shared/input";
import { buildGenerated } from "../shared/gen/load";
import type { GameEvent } from "../shared/types";
import { houseBundle, loadAllHouse } from "./house";

beforeAll(loadAllHouse);

describe("what a fighter's own sounds hang on", () => {
  it("a hit by the attacker's own hitbox names the move; one by its shot doesn't", () => {
    const hitsOf = (fighter: string, b: number) => {
      const s = createMatch({ stage: "proving", players: [{ fighter }, { fighter: "lampjack" }], seed: 2 });
      const [a, v] = s.fighters;
      const hits: Extract<GameEvent, { t: "hit" }>[] = [];
      const run = (n: number, press = 0) => { for (let i = 0; i < n; i++) { step(s, [{ ...EMPTY_INPUT, b: press }, EMPTY_INPUT]); for (const e of s.events) if (e.t === "hit" && e.attacker === 0) hits.push(e); s.events.length = 0; } };
      run(70);
      a.x = v.x - (b === B.ATTACK ? 70 : 500); a.facing = 1;
      run(1, b);
      run(150);
      return hits;
    };
    const jab = hitsOf("lampjack", B.ATTACK);
    expect(jab.length).toBeGreaterThan(0);
    expect(jab[0].move).toBe("jab1");
    // the wizard's jab is a burst of embers
    const shots = hitsOf("wizard", B.ATTACK);
    expect(shots.length).toBeGreaterThan(0);
    for (const e of shots) expect(e.move).toBeUndefined();
  });

  it("a grab catching someone names the move it caught with", () => {
    const s = createMatch({ stage: "proving", players: [{ fighter: "wizard" }, { fighter: "lampjack" }], seed: 2 });
    const [a, v] = s.fighters;
    const grabs: Extract<GameEvent, { t: "grab" }>[] = [];
    const run = (n: number, press = 0) => { for (let i = 0; i < n; i++) { step(s, [{ ...EMPTY_INPUT, b: press }, EMPTY_INPUT]); for (const e of s.events) if (e.t === "grab") grabs.push(e); s.events.length = 0; } };
    run(70);
    a.x = v.x - 50; a.facing = 1;
    startMove(s, a, "grab", { facing: 1 });
    run(40);
    expect(grabs.length).toBe(1);
    expect(grabs[0].move).toBe("grab");
  });

  it("the bundle's sounds ride on the fighter's def", async () => {
    const b = houseBundle("rocket");
    const def = await buildGenerated({ ...b, sounds: { ko: { url: "/gen/rocket/v/sfx/ko.mp3", on: "start", gain: 1 } } });
    expect(def.sounds?.ko.url).toBe("/gen/rocket/v/sfx/ko.mp3");
  });
});

// House fighters for tests, the character generator's checks and the headless scripts: the shipped bundles, built
// and registered the same way the client does (cell URLs don't matter headless).
import { readFileSync } from "node:fs";
import { registerFighter } from "../shared/fighters/index";
import { buildGenerated, type GeneratedBundle } from "../shared/gen/load";
import { HOUSE_ROSTER, houseBundlePath, type HouseId } from "../shared/house";
import type { FighterDef } from "../shared/types";

export function houseBundle(id: HouseId): GeneratedBundle {
  return JSON.parse(readFileSync(new URL(`../client/public/${houseBundlePath(id)}`, import.meta.url), "utf8")) as GeneratedBundle;
}

/** Builds a fresh def from the bundle and registers it under its house id. */
export async function loadHouse(id: HouseId): Promise<FighterDef> {
  const def = await buildGenerated(houseBundle(id));
  registerFighter(def);
  return def;
}

/** LAMPJACK, the old generator exemplar, registered under its own id: the fixture the mechanics tests are written against. */
export async function loadExemplar(): Promise<FighterDef> {
  const bundle = JSON.parse(readFileSync(new URL("./fixtures/exemplar-lampjack/bundle.json", import.meta.url), "utf8")) as GeneratedBundle;
  const def = await buildGenerated(bundle);
  registerFighter(def);
  return def;
}

/** Every house fighter plus the exemplar. */
export function loadAllHouse(): Promise<FighterDef[]> {
  return Promise.all([...HOUSE_ROSTER.map((h) => loadHouse(h.id)), loadExemplar()]);
}

/** Script arguments name house fighters; anything else is a typo. */
export function houseId(arg: string): HouseId {
  const h = HOUSE_ROSTER.find((x) => x.id === arg);
  if (!h) throw new Error(`${arg} is not a house fighter (${HOUSE_ROSTER.map((x) => x.id).join(", ")})`);
  return h.id;
}

/** LAMPJACK with a 60-frame taunt, registered as `tauntjack`: what the character generator's second pass adds. */
export async function loadTaunter(): Promise<FighterDef> {
  const base = await loadExemplar();
  const def: FighterDef = {
    ...base, id: "tauntjack", sprite: { ...base.sprite, cells: { ...base.sprite.cells, taunt: base.sprite.cells.idle } },
    moves: { ...base.moves, taunt: { id: "taunt", total: 60, hitboxes: [], poses: [{ frame: 0, pose: {} }, { frame: 30, pose: { sy: 1.1 } }, { frame: 60, pose: {} }], cell: "taunt" } },
  };
  registerFighter(def);
  return def;
}

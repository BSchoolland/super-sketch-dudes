import fs from "node:fs";
import path from "node:path";
import type { Stage } from "../types";
import { registerStage } from "../stages/index";
import { buildMapStage, checkBundle, type MapBundle } from "./map-load";

/**
 * A made map from a folder on disk (Node only: tests, the generator's tools, scripts): its bundle, built and registered
 * under `id` (the bundle's own id unless given) so createMatch can play it.
 */
export async function loadMapDir(dir: string, id?: string): Promise<{ stage: Stage; bundle: MapBundle; shared: Record<string, unknown> }> {
  const bundle = JSON.parse(fs.readFileSync(path.join(dir, "bundle.json"), "utf8")) as MapBundle;
  const problems = checkBundle(bundle);
  if (problems.length) throw new Error(`${dir}/bundle.json: ${problems.join("; ")}`);
  const built = await buildMapStage(id ?? bundle.id, bundle.name, fs.readFileSync(path.join(dir, bundle.stage), "utf8"));
  registerStage(built.stage);
  return { ...built, bundle };
}

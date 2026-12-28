import { ensureStage, loadMapBundle } from "./mapgen/load";
import type { DeviceId } from "./input/devices";
import { previewApi } from "./preview";
import type { SlotSource } from "./match";
import { fighterLoad } from "./gen";
import { houseChoice, isHouseId } from "./fighters";
import { HOUSE_ROSTER } from "../../shared/house";
import { roster } from "../../shared/fighters/index";
import { DEFAULT_TIER, SHOWMAN_TIER } from "../../shared/cpu-skill";
import { VersusScreen } from "./screens/versus";
import type { Screen } from "./screens/ui";

/** Registers the named fighters: house ids load their bundles, anything else must already be loaded (?gen=). */
export async function loadFighters(ids: string[]): Promise<void> {
  const loads = ids.map((id) => {
    if (roster[id]) return null;
    if (!isHouseId(id)) throw new Error(`fighter ${id}: not a house fighter (${HOUSE_ROSTER.map((h) => h.id).join(", ")}); load others with ?gen=<bundle url>`);
    return fighterLoad(houseChoice(id, id).bundleUrl);
  });
  await Promise.all(loads.map((l) => l?.promise));
  const failed = loads.find((l) => l?.state === "failed");
  if (failed) throw new Error(failed.error);
}

/**
 * ?quick=1&p2=cpu&cpu=9&f=slugbert,woodstove&stage=rooftops&seed=3&boxes=1 skips the menus into a
 * match; &training=1 makes it training; &teams=1 a team battle; cpu=showman is the CPU that fights for the camera (promo clips); &clean=1 draws only
 * the fight (no HUD, markers, countdown or banners). The seed is the sim's, so &seed=<n> replays showcase-pick's fight n. No sign-in needed.
 */
export async function quickMatch(params: URLSearchParams, exit: () => Screen): Promise<VersusScreen> {
  const ids = (params.get("f") ?? "slugbert,woodstove").split(",").filter(Boolean);
  await loadFighters(ids);
  const p2 = params.get("p2") ?? "cpu";
  const cpu = params.get("cpu") === "showman" ? SHOWMAN_TIER : Number(params.get("cpu") ?? DEFAULT_TIER);
  const p1 = params.get("p1") ?? "kb1";
  const sources: SlotSource[] = ids.map((_, i) =>
    i === 0 ? (p1 === "cpu" ? { device: null, cpu } : { device: p1 as DeviceId, cpu: 0 })
    : i === 1 && p2 !== "cpu" ? { device: "kb2", cpu: 0 }
    : { device: null, cpu });
  // ?mapbundle=<url>: a made map not yet in the game (the map generator's clip tool), played as stage "preview"
  const mapBundle = params.get("mapbundle");
  if (mapBundle) { await loadMapBundle(mapBundle, "preview"); params.set("stage", "preview"); }
  else await ensureStage(params.get("stage") ?? "proving");
  const training = params.get("training") === "1";
  const make = (): VersusScreen => {
    // &teams=1: a team battle, red against blue in turn
    const teams = params.get("teams") === "1";
    const cfg = { stage: params.get("stage") ?? "proving", players: ids.map((id, i) => ({ fighter: id, cpu: sources[i].cpu, ...(teams ? { team: i % 2 } : {}) })), rules: { stocks: Number(params.get("stocks") ?? 3), time: 0, teams }, seed: params.get("seed") ? Number(params.get("seed")) : (Math.random() * 0xffffffff) >>> 0 };
    return new VersusScreen(cfg, sources.map((s) => ({ ...s })), exit, make, training);
  };
  const v = make();
  v.countdown = 0;
  if (params.get("boxes") === "1") v.renderer.showHitboxes = true;
  if (params.get("clean") === "1") v.clean = true;
  if (params.get("preview") === "1") { v.frozen = true; v.countdown = 0; v.preview = previewApi(v); }
  return v;
}

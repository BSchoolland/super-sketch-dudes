import type { Platform, Stage } from "../types";
import type { StageScript } from "../stage-script";
import { checkTop } from "../ground";
import { codeOnly, importGenerated, lintGeneratedSource } from "./load";
import { mapApi, type MapApi } from "./map-api";

/**
 * A made map (docs/MAP-GENERATOR.md): bundle.json naming a stage module (sim, deterministic), a draw module (render
 * only) and its art. This side builds the Stage; the client adds the drawing (client/src/mapgen/load.ts).
 */
export interface MapBundle { format: 1; id: string; name: string; stage: string; draw: string; art: string[] }

/** What stage.js's make(api) returns. `shared`: values and functions its draw module may use too (geometry, poses). */
export interface StageModule { stage: Omit<Stage, "id" | "name" | "theme" | "script">; script?: StageScript; shared?: Record<string, unknown> }

export const MAP_BUNDLE_THEME = "bundle";
/** A made map's stage id: its map id. */
export const MADE_MAP_ID = /^fmap-[0-9a-f]{10}$/;
/** A made map's bundle as the site serves it, under the site's base path (staging's /super-sketch-staging); a match on one carries this so every client loads the same files. */
const MADE_MAP_BUNDLE = /^(?:\/[\w-]+)?\/map-gen\/(fmap-[0-9a-f]{10})\/[0-9a-f]{8}\/bundle\.json$/;
export const isMadeMapBundlePath = (url: string, stage: string): boolean => MADE_MAP_BUNDLE.exec(url)?.[1] === stage;

export function checkBundle(v: unknown): string[] {
  if (!v || typeof v !== "object") return ["bundle.json must be an object"];
  const b = v as Record<string, unknown>, p: string[] = [];
  if (b.format !== 1) p.push("bundle format must be 1");
  if (typeof b.id !== "string" || !b.id) p.push("bundle needs an id");
  if (typeof b.name !== "string" || !b.name.trim()) p.push("bundle needs a name");
  if (typeof b.stage !== "string" || typeof b.draw !== "string") p.push("bundle names its stage and draw modules");
  if (!Array.isArray(b.art) || !b.art.every((a) => typeof a === "string")) p.push("bundle art must be a list of paths");
  if (b.thumb !== undefined && (typeof b.thumb !== "string" || !/\.(png|webp|jpe?g)$/.test(b.thumb))) p.push("bundle thumb must be the path of a png, webp or jpg");
  return p;
}

/** Everything wrong with a made stage; empty when the sim can run it. */
export function checkMapStage(s: StageModule["stage"]): string[] {
  const p: string[] = [];
  const num = (v: unknown) => typeof v === "number" && isFinite(v);
  if (!Array.isArray(s.platforms) || !s.platforms.length) return ["a stage needs platforms"];
  s.platforms.forEach((pl: Platform, i) => {
    if (![pl.x1, pl.x2, pl.y].every(num) || !(pl.x2 > pl.x1)) p.push(`platform ${i}: x1 < x2 and y, as numbers`);
    if (pl.solid && !(num(pl.bottom) && pl.bottom! > pl.y)) p.push(`platform ${i}: a solid platform needs a bottom below its top`);
    for (const e of checkTop(pl)) p.push(`platform ${i}: ${e}`);
  });
  if (!s.platforms.some((pl) => pl.solid)) p.push("a stage needs at least one solid platform");
  if (!Array.isArray(s.ledges)) p.push("ledges must be a list (it may be empty)");
  else s.ledges.forEach((l, i) => { if (!(l.platform >= 0 && l.platform < s.platforms.length) || ![l.x, l.y].every(num) || (l.side !== 1 && l.side !== -1)) p.push(`ledge ${i} is malformed`); });
  const b = s.blast, c = s.camera;
  if (!b || ![b.left, b.right, b.top, b.bottom].every(num) || !(b.right > b.left && b.bottom > b.top)) p.push("blast zone is malformed");
  if (!c || ![c.left, c.right, c.top, c.bottom, c.minWidth].every(num)) p.push("camera is malformed");
  if (!Array.isArray(s.spawns) || s.spawns.length !== 4 || !s.spawns.every((sp) => num(sp.x) && num(sp.y) && (sp.facing === 1 || sp.facing === -1))) p.push("a stage needs four spawns");
  if (!s.respawn || !num(s.respawn.x) || !num(s.respawn.y)) p.push("a stage needs a respawn point");
  return p;
}

/** Banned in a draw module: anything that reaches past the canvas it is handed. Math is fine there; it never touches the sim. */
const DRAW_BANNED: [RegExp, string][] = [
  [/\b(fetch|XMLHttpRequest|WebSocket|document|window|globalThis|self|localStorage|sessionStorage|indexedDB|navigator|process|require|setTimeout|setInterval|requestAnimationFrame|queueMicrotask|eval|Function|Worker|importScripts|location|history|postMessage|Image)\b/, "reaches outside the canvas it is handed"],
  [/\bimport\s*\(|^\s*import\s/m, "imports are not allowed; everything comes from the kit argument"],
  [/\basync\b|\bawait\b|\.then\(/, "must be synchronous"],
];

export function lintDrawSource(src: string): string[] {
  const problems: string[] = [];
  codeOnly(src).split("\n").forEach((line, i) => {
    for (const [re, why] of DRAW_BANNED) if (re.test(line)) problems.push(`draw.js line ${i + 1}: ${why}: ${line.trim().slice(0, 80)}`);
  });
  if (!/export\s+default\s+function/.test(src)) problems.push("draw.js must `export default function make(kit) { ... }`");
  return problems;
}

/** Builds the sim's side of a made map from its stage module's source: the Stage (with its script) and `shared`. */
export async function buildMapStage(id: string, name: string, stageSrc: string): Promise<{ stage: Stage; shared: Record<string, unknown> }> {
  const make = await importGenerated<(api: MapApi) => StageModule>(stageSrc, lintGeneratedSource, "stage.js");
  const mod = make(mapApi);
  if (!mod || typeof mod !== "object" || !mod.stage) throw new Error("stage.js make(api) must return { stage, script?, shared? }");
  const problems = checkMapStage(mod.stage);
  if (problems.length) throw new Error(`stage.js: ${problems.join("; ")}`);
  const stage: Stage = { ...mod.stage, id, name, theme: MAP_BUNDLE_THEME, ...(mod.script ? { script: mod.script } : {}) };
  return { stage, shared: mod.shared ?? {} };
}

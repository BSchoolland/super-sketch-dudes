import { approach, atan2Deg, clamp, cosDeg, lerp, sign, sinDeg } from "../fixed";
import { FLOOR_GRADE, gradeAt, steep, topAt, walkRun, walkRuns } from "../ground";
import { stageHit } from "../hits";
import { stageFx } from "../fx";
import { defOf } from "../fighter";
import { platformOff, groundY } from "../physics";
import { C } from "../config";

/**
 * Everything a forged map's stage module (stage.js) may use: `export default function make(api) { … }`. It runs in
 * the sim, so it is held to the same determinism lint as fighter hooks (shared/gen/load.ts) and gets only this.
 */
export const mapApi = Object.freeze({
  // whole-degree trig and arithmetic helpers that give the same answer on every engine
  sinDeg, cosDeg, atan2Deg, approach, clamp, lerp, sign,
  // ground: sloped tops (shared/ground.ts) and where a platform's top is now
  topAt, gradeAt, steep, walkRun, walkRuns, FLOOR_GRADE, groundY, platformOff,
  // hazards and effects with no attacker, and a fighter's own numbers (width, height, weight…)
  stageHit, stageFx, defOf, C,
});
export type MapApi = typeof mapApi;

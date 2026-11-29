import type { Stage, StageId } from "../types";
import { provingGround } from "./proving-ground";
import { rooftops } from "./rooftops";
import { playground } from "./playground";
import { islands } from "./islands";
import { elevators } from "./elevators";
import { fairground } from "./fairground";
import { ship } from "./ship";
import { desk } from "./desk";
import { moon } from "./moon";
import { gym } from "./gym";
import { snow } from "./snow";
import { stadium } from "./stadium";
import { forest } from "./forest";
import { cliffs } from "./cliffs";
import { finalStage } from "./final";
import { menuStage } from "./menu";
import { skyIsland } from "./skyisland";
import { overpass } from "./overpass";

/** The stages a match can be played on. */
export const stageList: Stage[] = [rooftops, provingGround, playground, islands, elevators, fairground, ship, desk, moon, gym, snow, stadium, forest, cliffs, finalStage];
/** Playable by id (`?stage=`) but not in the stage select yet. */
export const previewStages: Stage[] = [skyIsland, overpass];
/** Every stage the sim knows, including the title screen's brawl stage. */
export const stages: Record<StageId, Stage> = Object.fromEntries([...stageList, menuStage, ...previewStages].map((s) => [s.id, s]));

/** Makes a player-made stage playable; its id must not be one of the shipped stages. */
export function registerStage(stage: Stage): void {
  if (stageList.some((s) => s.id === stage.id) || stage.id === menuStage.id || previewStages.some((s) => s.id === stage.id)) throw new Error(`stage ${stage.id} is built in`);
  stages[stage.id] = stage;
}

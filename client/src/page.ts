import { startAbout } from "./about";
import { loadBank } from "./audio/bank";
import { unlockOnPress } from "./audio/engine";
import { startKeys } from "./input/devices";
import { startTurn } from "./turn";

let started = false;

/**
 * Everything this build does to the page it's on, once per page: the shell mounts a build again when a room swaps
 * back to it. Modules themselves leave the page alone when they load, so tests can import any screen.
 */
export function startPage(): void {
  if (started) return;
  started = true;
  startAbout();
  startTurn();
  startKeys();
  unlockOnPress();
  loadBank().catch((error) => console.error("sound effects failed to load", error));
}

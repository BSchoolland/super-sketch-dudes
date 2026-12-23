import { forgetBounties } from "./bounties";
import { forgetLibrary } from "./fighters";
import { forgetMadeMaps } from "./mapgen/api";

/** Whoever was signed in is gone, by SIGN OUT or a session that ended: so is everything this page kept of theirs. */
export function forgetPlayer(): void {
  forgetLibrary();
  forgetBounties();
  forgetMadeMaps();
}

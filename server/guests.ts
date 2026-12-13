import crypto from "node:crypto";
import type { Player } from "../shared/account";
import { forgetPlayer, guestRecords, moveLibrary, starterIds, dummyEntry } from "./library";
import { forgetMapJobs, moveMapJobs } from "./map-jobs";
import { forgetGenerated, hasOpenJobs, moveJobs } from "./character-jobs";
import { moveReputation } from "./moderation";
import { endSessionsOf } from "./auth";
import { randomName } from "./names";
import { forgetBounties, moveBounties } from "./bounties";

/**
 * Guests: a real player (id `guest-…`) with a name picked here, made on a signed-out browser's first visit so
 * everything works without an account. Signing in moves what a guest made to the account; a guest who stops
 * coming back is deleted by `sweepGuests`.
 */
export function newGuest(): Player {
  return { id: `guest-${crypto.randomBytes(9).toString("hex")}`, name: randomName(), avatar: null };
}

/** The guest `from` signed in as `to`: everything they made is `to`'s and the guest is over. */
export function adoptGuest(from: string, to: Player): { characters: number; saved: number } {
  const moved = moveLibrary(from, to.id);
  moveJobs(from, to);
  moveMapJobs(from, to);
  moveReputation(from, to.id);
  moveBounties(from, to.id);
  endSessionsOf(from);
  return moved;
}

/** A guest who made or saved nothing is deleted after this long without playing; one who did, after GUEST_KEEP_DAYS. */
export const GUEST_EMPTY_DAYS = 7, GUEST_KEEP_DAYS = 60;

/** Deletes every guest who hasn't played for long enough: their sessions, record, maps, characters, drawings and character jobs. */
export function sweepGuests(now: number): { swept: number; kept: string[] } {
  let swept = 0;
  const kept: string[] = [];
  const pinned = new Set([...starterIds(), dummyEntry()?.id]);
  for (const g of guestRecords()) {
    if (now - g.lastPlayed < (g.made ? GUEST_KEEP_DAYS : GUEST_EMPTY_DAYS) * 86_400_000) continue;
    if (hasOpenJobs(g.id) || g.characters.some((id) => pinned.has(id))) { kept.push(g.id); continue; }
    endSessionsOf(g.id);
    forgetMapJobs(g.id);
    forgetGenerated(g.id, g.characters);
    moveReputation(g.id, null);
    forgetBounties(g.id);
    forgetPlayer(g.id);
    swept++;
  }
  return { swept, kept };
}

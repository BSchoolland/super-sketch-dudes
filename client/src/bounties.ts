import { account, api } from "./account";
import type { BountyBoard, MatchReport, Payout } from "../../shared/bounties";
import type { MatchConfig } from "../../shared/sim";
import type { State } from "../../shared/types";
import { refreshLibrary } from "./fighters";

/** The player's bounties and level, from the last fetch or match report. */
export const myBounties: { board: BountyBoard | null; error: string } = { board: null, error: "" };

export async function refreshBounties(): Promise<void> {
  try {
    myBounties.board = await api<BountyBoard>("/bounties");
    myBounties.error = "";
  } catch (error) {
    myBounties.error = error instanceof Error ? error.message : String(error);
    console.error("bounties failed", error);
  }
}

/** The player may send a map now: they hold a map generation, or don't need one. */
export function canSendMap(): boolean {
  const b = myBounties.board;
  return !!b && (b.mapsUnlimited || b.maps > 0);
}

/** They saw the map nudge, or went to make a map: it isn't shown again. */
export function seeMapNudge(): void {
  const b = myBounties.board;
  if (!b?.mapNudge) return;
  b.mapNudge = false;
  api<BountyBoard>("/bounties/map-nudge", { method: "POST" }).then(
    (board) => { myBounties.board = board; },
    (error: unknown) => console.error("marking the map nudge seen failed", error),
  );
}

export function forgetBounties(): void {
  myBounties.board = null;
  myBounties.error = "";
}

/**
 * A match ended with this player in `slot`: the server counts it toward their bounties and XP, and `paid` hears what
 * it paid. A map's test fight and practice never come here.
 */
export function reportMatch(trace: string, kind: MatchReport["kind"], cfg: MatchConfig, slot: number, state: State, paid: (p: Payout) => void): void {
  if (!account.session) return;
  const report: MatchReport = {
    trace, kind, slot, winner: state.winner, teams: !!state.rules.teams, frames: state.frame, stage: cfg.stage,
    slots: cfg.players.map((p, i) => ({ fighter: p.fighter, cpu: !!p.cpu, team: p.team ?? null, kos: state.fighters[i]?.kos ?? 0 })),
  };
  api<{ payout: Payout | null; skipped: string | null; board: BountyBoard }>("/bounties/match", { method: "POST", body: JSON.stringify(report) }).then(
    (r) => {
      myBounties.board = r.board;
      if (r.payout) paid(r.payout);
      if (r.payout?.draws) void refreshLibrary();
    },
    (error: unknown) => console.error("match report failed", error),
  );
}

async function onWaiting(id: string, act: "claim" | "convert"): Promise<void> {
  try {
    myBounties.board = await api<BountyBoard>(`/bounties/waiting/${encodeURIComponent(id)}/${act}`, { method: "POST" });
    if (act === "claim") void refreshLibrary();
  } catch (error) {
    myBounties.error = error instanceof Error ? error.message : String(error);
    console.error(`bounty ${act} failed`, error);
    await refreshBounties();
  }
}
/** A waiting reward into the pile, as much as fits. */
export const claimWaiting = (id: string): Promise<void> => onWaiting(id, "claim");
/** A waiting reward turned into XP. */
export const convertWaiting = (id: string): Promise<void> => onWaiting(id, "convert");

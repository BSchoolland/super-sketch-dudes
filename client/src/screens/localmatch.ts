import type { Screen } from "./ui";
import type { FighterChoice } from "../fighters";
import type { SlotSource } from "../match";
import type { MatchSetup } from "./stage";
import { LoadingScreen } from "./loading";
import { VersusScreen } from "./versus";
import { LocalMatchRecord, type LocalOrigin } from "../telemetry/localmatch";
import { account } from "../account";
import { LocalMatch } from "../match";
import { reportMatch } from "../bounties";

/** `team`: their side, when the match is a team battle. */
export interface LocalPlayer { fighter: FighterChoice; source: SlotSource; team?: number }

/**
 * A local match: loads every fighter, then fights; REMATCH replays the same setup with a new seed. Each fight is recorded
 * (LocalMatchRecord): the first person at the keyboard is the signed-in player, any other is P2, P3…
 */
export function localMatch(players: LocalPlayer[], setup: MatchSetup, exit: () => Screen, teams = false, origin: LocalOrigin = "play"): Screen {
  let people = 0;
  const names = players.map((p, i) => (p.source.cpu ? null : people++ === 0 ? (account.player?.name ?? "P1") : `P${i + 1}`));
  const make = (): Screen => {
    const cfg = { stage: setup.stage, players: players.map((p) => ({ fighter: p.fighter.id, cpu: p.source.cpu, team: p.team })), rules: { stocks: setup.stocks, time: setup.time, teams }, seed: (Math.random() * 0xffffffff) >>> 0, ...(setup.mapBundle ? { mapBundle: setup.mapBundle } : {}) };
    const driver = new LocalMatch(cfg, players.map((p) => ({ ...p.source })));
    const record = new LocalMatchRecord(cfg, names, players.map((p) => p.fighter.bundleUrl), driver.recorder, origin);
    const leave = (next: () => Screen) => (): Screen => { record.finish(driver.state, driver.state.ended ? "done" : "quit"); return next(); };
    const v: VersusScreen = new VersusScreen(cfg, driver.sources, leave(exit), leave(make), false, driver);
    v.record = record;
    // the signed-in player is the first person at the keyboard
    const you = players.findIndex((p) => !p.source.cpu);
    if (origin === "play" && you >= 0) v.reportEnd = (st, paid) => reportMatch(record.trace, "local", cfg, you, st, paid);
    return v;
  };
  return new LoadingScreen(players.map((p) => p.fighter.bundleUrl), make, exit, setup.mapBundle ? { stage: setup.stage, bundle: setup.mapBundle } : undefined);
}

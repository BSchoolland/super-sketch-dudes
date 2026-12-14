import type { SlotSource } from "../match";
import { guestSignIn, signOut, signedIn } from "../account";
import { activity } from "../activity";
import { crazyGames, crazyGamesLogin, crazyGamesPlayer } from "../crazygames";
import { allChoices, forgetLibrary, practiceDummy, refreshLibrary, type FighterChoice } from "../fighters";
import { forgetMadeMaps } from "../mapgen/api";
import { SHIPPED_MAPS } from "../mapgen/load";

import { MapMakingScreen } from "./mapmaking";
import { MapsScreen } from "./maps";
import { MapDrawScreen } from "./mapdraw";
import { settings } from "./ui";
import type { Nav } from "./nav";
import type { Screen } from "./ui";
import { TitleScreen } from "./title";
import { BountiesScreen } from "./bounties";
import { forgetBounties } from "../bounties";
import { SignInScreen } from "./signin";
import { SettingsScreen } from "./settings";
import { FeedbackScreen } from "./classtime";
import { CreateScreen } from "./create";
import { DescribeScreen } from "./describe";
import { GeneratingScreen } from "./generating";
import { LibraryScreen } from "./library";
import { CommunityScreen } from "./community";
import { BattleMenuScreen } from "./battle/menu";
import { OnlineScreen } from "./online";
import { StageScreen, type MatchSetup } from "./stage";
import { LoadingScreen, WaitScreen } from "./loading";
import { localMatch, type LocalPlayer } from "./localmatch";
import { VersusScreen } from "./versus";

/** Where PRACTICE is: the shipped map named Default. */
const PRACTICE_MAP = "default";

/** Signed in, or BACK: the Activity's room, else the title (a fresh guest's if there's no session). */
export function signInScreen(nav: Nav, error = ""): Screen {
  return new SignInScreen(() => (activity ? nav.call() : signedIn() ? nav.title() : nav.guest()), error);
}

/** Every menu path of the signed-in game, from the title down. */
export function menus(): Nav {
  const nav: Nav = {
    title: () => new TitleScreen((mode) => {
      if (mode === "battle") return nav.battle();
      if (mode === "create") return nav.create();
      if (mode === "library") return nav.library();
      if (mode === "maps") return nav.maps();
      if (mode === "bounties") return new BountiesScreen(() => nav.title());
      if (mode === "feedback") return new FeedbackScreen(() => nav.title());
      return new SettingsScreen(() => nav.title(), () => { signOut(); forgetLibrary(); forgetBounties(); forgetMadeMaps(); return activity ? signInScreen(nav) : nav.guest(); });
    }, (id) => nav.community(id), () => (crazyGames ? new WaitScreen(crazyGamesLogin(), () => nav.title(), (error) => signInScreen(nav, error)) : signInScreen(nav))),
    // inside CrazyGames a lost session goes back to the CrazyGames user, if there is one
    guest: () => new WaitScreen(crazyGames ? crazyGamesPlayer() : guestSignIn(), () => nav.title(), (error) => signInScreen(nav, error)),
    create: (pad, hint) => new CreateScreen(nav, pad, hint),
    describe: (pad, hint) => new DescribeScreen(nav, pad, hint),
    generating: (entry) => new GeneratingScreen(nav, entry),
    library: (focus) => new LibraryScreen(nav, focus),
    community: (open) => new CommunityScreen(nav, open),
    // the Activity opens here, not on the title screen that fetches these for the website
    call: () => { void refreshLibrary(); return new OnlineScreen(() => nav.title(), "call", null); },
    room: (code) => { void refreshLibrary(); return new OnlineScreen(() => nav.title(), code ? { join: code } : "private", null); },
    battle: (fighter) => new BattleMenuScreen((entry) => {
      const menu = () => nav.battle(fighter);
      // VS BOTS is a room like the others: one nobody else can find, started with a bot in it
      return new OnlineScreen(menu, entry, fighter ?? null);
    }, () => nav.title()),
    bots: (fighter) => new OnlineScreen(() => nav.battle(fighter), "bots", fighter ?? null),
    practice: (you, device, back) => {
      const dummy = practiceDummy.choice;
      if (!dummy) throw new Error("practice without a dummy");
      const make = (): Screen => {
        const cfg = { stage: PRACTICE_MAP, players: [{ fighter: you.id, cpu: 0 }, { fighter: dummy.id, cpu: 0 }], rules: { stocks: 99, time: 0 }, seed: (Math.random() * 0xffffffff) >>> 0 };
        const v = new VersusScreen(cfg, [{ device, cpu: 0 }, { device: null, cpu: 0 }], back, make, true);
        v.renderer.showHitboxes = false;
        return v;
      };
      return new LoadingScreen([you.bundleUrl, dummy.bundleUrl], make, back, { stage: PRACTICE_MAP, bundle: SHIPPED_MAPS[PRACTICE_MAP] });
    },
    maps: (open) => new MapsScreen(nav, open),
    mapMaking: (id) => new MapMakingScreen(nav, id),
    mapDraw: (from) => new MapDrawScreen(nav, from),
    playMap: (stageId, device, back) => {
      const { mine, house } = allChoices();
      const you = mine[0] ?? house[0];
      const rival = house.find((h) => h.id !== you.id) ?? house[0];
      const players: LocalPlayer[] = [{ fighter: you, source: { device, cpu: 0 } }, { fighter: rival, source: { device: null, cpu: settings.cpuTier } }];
      return localMatch(players, { stage: stageId, stocks: 3, time: 0 }, back, false, "maptest");
    },
  };

  return nav;
}

import type { CharacterHint, LibraryEntry, SharedCharacter } from "../../../shared/account";
import type { FighterChoice } from "../fighters";
import type { DrawPad } from "./pad";
import type { Screen } from "./ui";
import type { DeviceId } from "../input/devices";
import type { MakerOf } from "../account";
import type { CommunityMap, MapSource } from "../mapgen/api";
import type { PresetMap } from "./online";

export type { CharacterHint };

/** Something opened from its maker's page, which BACK returns to. */
export type FromMaker<T> = T & { back: () => Screen };

/** Where the account screens can go; app.ts builds it so screens don't import each other in a circle. */
export interface Nav {
  title(): Screen;
  /** A new guest's session, then the title. */
  guest(): Screen;
  /** The creator's pad; `pad` reopens an earlier drawing, `hint` what was typed about it so far. `back`: where leaving it goes, else the title. */
  create(pad?: DrawPad, hint?: CharacterHint, back?: () => Screen): Screen;
  /** After the pad: name it and describe it (both optional), then create it. `back`: where leaving the pad goes. */
  describe(pad: DrawPad, hint: CharacterHint | undefined, back: () => Screen): Screen;
  /** Watching a character the character generator is making (or has made). */
  generating(entry: LibraryEntry): Screen;
  /** `focus`: the character to pick out (one just saved), wherever the library's order puts it. */
  library(focus?: string): Screen;
  /** COMMUNITY: everyone's public characters, to save into your library; `open` one by id, or one a player's page has. */
  community(open?: string | FromMaker<{ character: SharedCharacter }>): Screen;
  /** Everything the maker of a character or a map shares. */
  maker(of: MakerOf, back: () => Screen): Screen;
  /** The Discord Activity's room: everyone in the voice channel who opened the game. */
  call(): Screen;
  /** CrazyGames: the room an invite link points at, or (null) a new private room to invite friends into. */
  room(code: string | null): Screen;
  /** BATTLE: quick match, a lobby, or bots; `fighter` starts out picked there (a character's FIGHT button). */
  battle(fighter?: FighterChoice): Screen;
  /** VS BOTS straight away, `fighter` picked if given, on `map` if given; leaving goes to `back`, else BATTLE. */
  bots(fighter?: FighterChoice, map?: PresetMap, back?: () => Screen): Screen;
  /** PRACTICE: Proving Ground against the practice dummy, which never fights back. `back`: where leaving it goes. */
  practice(fighter: Pick<FighterChoice, "id" | "bundleUrl">, device: DeviceId, back: () => Screen): Screen;
  /** MAPS: the maps the player drew, and how each is coming along; `open` one of theirs, or `linked`, a share link's, or one a player's page has. */
  maps(open?: string, linked?: string | FromMaker<{ map: CommunityMap }>): Screen;
  /** One of the player's maps while the map generator makes it; its page in MAPS once it's done. */
  mapMaking(id: string): Screen;
  /** DRAW A MAP: the map pad, empty or starting from a copy of a map (`from`). */
  mapDraw(from?: MapSource): Screen;
}

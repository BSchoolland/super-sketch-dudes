import type { Fresh } from "./releases";
import type { CommunityMap } from "./map-community";
import type { ChosenSettings } from "./settings";

/** The game's version. Each player's record keeps the last one they played. */
export const GAME_VERSION = "0.3.0";
export const GAME_STAGE = "Alpha";

/** When a player last played, and which version. */
export interface LastPlayed { version: string; at: number }
/** What opening the game tells a player: when they last played, their NEW stickers, and the newest release whose card they closed. */
/** `settings`: what they chose, kept on their account; null until their game first sends it. */
export interface Played { lastPlayed: LastPlayed | null; news: News | null; cardsSeen: string; settings: ChosenSettings | null }

/** NEW stickers for what changed since a returning player's last visit: `since` is when they first played this version; `seen` are the ones they've opened. */
export interface News { since: number; fresh: Fresh[]; seen: Fresh[] }

export type CharStatus = "queued" | "generating" | "ready" | "failed";

/** A player: a Discord or Google identity, an email account, or a guest (`guest-…`, a name the server picked). The id is the account. */
export interface Player {
  id: string;
  name: string;
  /** Avatar image URL, if Discord or Google has one; email accounts and guests never do. */
  avatar: string | null;
}

/** The longest a player's name can be, in characters (code points). */
export const NAME_MAX = 24;

/** A name an account asked to go by: waiting for the moderator's judges, or refused by them (`reason` is for the player). */
export type NameRequest = { name: string; status: "waiting" } | { name: string; status: "refused"; reason: string };
/** GET /me/name: who they are now, their request, and whether the judges are up to check a waiting one. */
export interface NameStanding { player: Player; request: NameRequest | null; checkerUp: boolean }

/** Guests play without an account; their characters stay out of COMMUNITY until they sign in. */
export const isGuest = (id: string): boolean => id.startsWith("guest-");

/** A CrazyGames user, keyed on their CrazyGames user id; their name is their CrazyGames username. */
export const CRAZYGAMES_PREFIX = "crazygames-";
export const isCrazyGames = (id: string): boolean => id.startsWith(CRAZYGAMES_PREFIX);

/** One character in a player's library: a character job's outcome, from queued to ready. */
export interface LibraryEntry {
  /** The fighter id (roster key), also the folder under /gen. */
  id: string;
  owner: string;
  status: CharStatus;
  stage: string;
  /** While it's queued or being made: when it moved onto `stage`, by the server's clock (ms). */
  stageAt?: number;
  error: string | null;
  name: string | null;
  tagline: string | null;
  description: string | null;
  drawingUrl: string;
  bundleUrl: string | null;
  sheetUrl: string | null;
  createdAt: number;
  /** Old entries may name the draw battle room they were drawn in. */
  origin: "creator" | { room: string; round: number };
  /** In every player's library from the start (a reference fighter); can't be deleted. */
  starter?: boolean;
  /** Listed in COMMUNITY for anyone to save. */
  public: boolean;
  /** In another player's library because they saved it, at this time; they can unsave it, not delete it. */
  saved?: number;
  /** When this player starred it: favorites lead their library. */
  favorite?: number;
  /** Its creator deleted it while others had it saved: gone from theirs and from COMMUNITY, kept for the savers. */
  deleted?: boolean;
  /** A moderator judge flagged it: kept out of COMMUNITY and the menu brawl, whatever `public` says, until Ben releases it. */
  held?: boolean;
  /** It failed through no fault of the player: TRY AGAIN generates it once more without using up a generation of theirs. */
  retryable?: boolean;
  /** The character is playable and the generator's second pass (its sounds and taunt) is still on it. */
  polishing?: true;
}

/**
 * Where a player stands with the character generator (server/budget.ts): what they may still start and, when they can't, why.
 * Times are epoch ms; the client words them in the player's own time zone.
 */
export interface GeneratorStanding {
  /** Whose: a signed-in player's, a guest's, or staff, who may fill their pile to try things. */
  kind: "player" | "guest" | "staff";
  /** Characters they may still start: the drawings they hold (server/bounties.ts), less any network cap. */
  left: number;
  /** Why they can't start one now, or null if they can: out of drawings, the network's guests used today's, or one is already waiting while the character generator rests. */
  wall: null | "empty" | "network" | "waiting";
  /** When "empty" or "network": when the next day starts, with its gift. */
  moreAt: number | null;
  /**
   * The character generator isn't taking jobs: Ben paused it (`reason`), the worker stopped polling, its agent's account is out of
   * usage (`until` it resets, null when it didn't say), or this week's generations are spent (`until` the next week).
   */
  resting: { kind: "paused"; reason: string } | { kind: "offline" } | { kind: "unavailable"; until: number | null } | { kind: "week"; until: number } | null;
  /** Bonus characters they have left (server/bonus.ts): spent once `left` is 0, never expiring. */
  bonus: number;
  /** A bonus grant's card they haven't closed: how many it gave, and the characters of theirs it's about. */
  gift: { characters: number; fighterIds: string[] } | null;
  /** Their drawings queued for the character generator (while it rests, waiting for it to open). */
  waiting: number;
  /** How many drawings one player may leave waiting while the character generator rests. */
  waitingPerPlayer: number;
}

/** A character in COMMUNITY, as the caller sees it. */
/** The library's order: favorites first, the last starred first; then the newest in, your own by when they were made and saved ones by when you saved them. */
export function libraryOrder(a: LibraryEntry, b: LibraryEntry): number {
  if ((a.favorite === undefined) !== (b.favorite === undefined)) return a.favorite === undefined ? 1 : -1;
  if (a.favorite !== undefined && b.favorite !== undefined) return b.favorite - a.favorite;
  return (b.saved ?? b.createdAt) - (a.saved ?? a.createdAt);
}

export interface CommunityCharacter extends Pick<LibraryEntry, "id" | "name" | "tagline" | "drawingUrl" | "createdAt"> {
  bundleUrl: string;
  creator: Pick<Player, "name">;
  /** Online matches it was picked for. */
  plays: number;
  /** Players who have it saved. */
  saves: number;
  /** Hand-picked: it leads BEST. */
  best: boolean;
  /** In the caller's library by reference. */
  saved: boolean;
  /** The caller made it. */
  mine: boolean;
}
/** A character someone opened a share link to: anyone's, as long as it's shareable (server/share.ts). */
export interface SharedCharacter extends CommunityCharacter {
  /** In COMMUNITY, so SAVE can take it (a guest's or a starter can be shared but not saved). */
  saveable: boolean;
}
/** A player's page: what they have in COMMUNITY, characters and maps, the newest first. */
export interface MakerPage { name: string; characters: SharedCharacter[]; maps: CommunityMap[] }
/** BEST: the hand-picked ones, newest pick first, then the rest by `bestScore`. */
export type CommunitySort = "best" | "saved" | "new";
export const COMMUNITY_SORTS: readonly CommunitySort[] = ["best", "saved", "new"];
export const COMMUNITY_PAGE = 36;

/** A looks grade runs 1 to LOOK_MAX; LOOK_PLAIN neither helps nor hurts, and each point either side is worth LOOK_WEIGHT saves. */
export const LOOK_MAX = 10, LOOK_PLAIN = 5, LOOK_WEIGHT = 0.6;
/** What BEST ranks the characters nobody picked by: how many players saved it, moved by how cool it looks (ungraded: not moved). */
export const bestScore = (saves: number, look: number | null): number => saves + (look === null ? 0 : (look - LOOK_PLAIN) * LOOK_WEIGHT);
/** How often the menu brawl draws a character: its BEST score, lifted so a 1-look character nobody saved still has LOOK_WEIGHT. */
export const brawlWeight = (saves: number, look: number | null): number => bestScore(saves, look) + LOOK_PLAIN * LOOK_WEIGHT;

/** A fighter in the release card's lineup. */
export type FeaturedCharacter = Pick<LibraryEntry, "id" | "drawingUrl"> & { bundleUrl: string };
export const FEATURED = 8, FEATURED_PER_CREATOR = 2;

/** Longest side of the drawing the client uploads; the server rejects bigger. */
export const DRAW_PNG_MAX_BYTES = 900_000;
/** The optional name, description and words on each special a player gives a new character. */
export const HINT_NAME_MAX = 28, HINT_DESCRIPTION_MAX = 720, HINT_MOVE_MAX = 200;
/** The moves a player can say something about, as the describe page and the generator name them. */
export const HINT_MOVES = { special: "special", side: "side special", up: "up special", down: "down special" } as const;
export type HintMove = keyof typeof HINT_MOVES;
export interface CharacterHint { name: string; description: string; moves?: Partial<Record<HintMove, string>> }

const oneLine = (v: unknown, max: number): string => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** What a player typed about a drawing they sent (POST /characters' body), cleaned; null if they typed nothing. */
export function parseHint(body: { name?: unknown; description?: unknown; moves?: unknown }): CharacterHint | null {
  const name = String(body.name ?? "").replace(/[^\w .'!?-]/g, "").trim().slice(0, HINT_NAME_MAX).toUpperCase();
  const description = oneLine(body.description, HINT_DESCRIPTION_MAX);
  const given = body.moves && typeof body.moves === "object" ? (body.moves as Record<string, unknown>) : {};
  const moves: Partial<Record<HintMove, string>> = {};
  for (const k of Object.keys(HINT_MOVES) as HintMove[]) {
    const text = oneLine(given[k], HINT_MOVE_MAX);
    if (text) moves[k] = text;
  }
  const any = Object.keys(moves).length > 0;
  return name || description || any ? { name, description, ...(any ? { moves } : {}) } : null;
}

/** The player's words for the generator: `The player named it "X". The player says: "…". About its up special, the player says: "…".` */
export function playerSaid(hint: CharacterHint, verb: "says" | "said"): string {
  return [
    hint.name ? `The player named it "${hint.name}".` : "",
    hint.description ? `The player ${verb}: "${hint.description}".` : "",
    ...(Object.keys(HINT_MOVES) as HintMove[]).map((k) => (hint.moves?.[k] ? `About its ${HINT_MOVES[k]}, the player ${verb}: "${hint.moves[k]}".` : "")),
  ].filter(Boolean).join(" ");
}

/** The Google OAuth client (project super-sketch-dudes) whose ID tokens the server accepts. */
export const GOOGLE_CLIENT_ID = "568376323404-395dbb6rf9c6p8n3mhnd1obh4u4r1gc3.apps.googleusercontent.com";

/** The Discord app players sign in with, on the website and as the Discord Activity. */
export const DISCORD_APP_ID = "1569520137055240272";

/** Header the client sends its session token in. */
export const SESSION_HEADER = "x-session";
/** The GAME_VERSION of the game code making the request: a tab still on an older build says so. */
export const VERSION_HEADER = "x-game-version";

/**
 * A fighter bundle a room member may name: a same-site path to a generated fighter or a house one,
 * whose folder is the fighter id. Bundles carry code every client runs, so nothing else is allowed.
 */
export function isBundlePath(url: string, fighter: string): boolean {
  const m = /^\/(?:[\w-]+\/)*(?:gen|house)\/([\w-]+)\/(?:[0-9a-f]{8}\/)?bundle\.json(?:\?v=[\w.-]+)?$/.exec(url);
  return !!m && m[1] === fighter;
}


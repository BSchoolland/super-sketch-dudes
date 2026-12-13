/**
 * The lobby's one rule about starting, shared by the relay and the client: having a fighter is being ready, and the
 * room can go to the stage screen once every slot (members and bots) has one.
 */
export interface LobbySlots {
  members: readonly { fighter: string; team: number }[];
  /** A bot's `fighter` is "" until someone puts its token on one; level 0 is a friend on the host's computer. */
  bots: readonly { fighter: string; team: number; level: number }[];
  teams: boolean;
}

/** What stops the room from fighting, or null when nothing does. */
export type FightBlock = "alone" | "picking" | "one team" | "friends online";

export function fightBlock(room: LobbySlots): FightBlock | null {
  const slots = [...room.members, ...room.bots];
  if (slots.length < 2) return "alone";
  if (slots.some((s) => s.fighter === "")) return "picking";
  if (room.teams && new Set(slots.map((s) => s.team)).size < 2) return "one team";
  // the relay only runs matches between computers; a friend on the host's keyboard plays locally
  if (room.members.length > 1 && room.bots.some((b) => b.level === 0)) return "friends online";
  return null;
}

/**
 * A player-made map a room offers on its stage screen: one of a member's (server/map-forge.ts roomMaps). `maker` is
 * their name; `thumbUrl` is its card picture under the API root; `bundleUrl` is what every client loads to play it.
 */
export interface RoomMap { id: string; name: string; maker: string; bundleUrl: string; thumbUrl: string }

/**
 * RANDOM on the stage screen: the room's maps (choices with a `map`) together come up as often as their share of the
 * cards, at most half the time, so a room full of them still lands on the game's own stages.
 */
export function rollStage<T extends { map?: unknown }>(choices: readonly T[], random: () => number): T {
  const maps = choices.filter((c) => c.map), own = choices.filter((c) => !c.map);
  const pool = maps.length && (!own.length || random() < Math.min(0.5, maps.length / choices.length)) ? maps : own;
  return pool[Math.floor(random() * pool.length)];
}

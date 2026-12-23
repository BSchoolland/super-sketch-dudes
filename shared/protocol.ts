import type { packInput } from "./input";
import type { RoomMap } from "./lobby";

/** The relay's WebSocket messages, both ways (server/lobby.ts and server/relay.ts, client/src/net/transport.ts). */
export type PackedInput = ReturnType<typeof packInput>;

export interface RoomMember {
  id: number;
  name: string;
  slot: number;
  /** "" while their token is in their hand: a member with a fighter is ready. */
  fighter: string;
  bundleUrl: string;
  /** Their side when the room plays teams. */
  team: number;
}

/**
 * A slot the host added; they come after the members'. A CPU at `level`, or (level 0) a friend playing on the host's
 * computer with `device` (keyboard 2, a pad). `fighter` is "" until the host puts its token on one.
 */
export interface RoomBot { fighter: string; bundleUrl: string; level: number; team: number; device?: string }

/** What the host has on the stage screen, for everyone to watch. */
export interface StagePick { stage: string; stocks: number; time: number; mapBundle?: string }

export interface PublicRoom { code: string; host: string; members: string[] }

export type ServerMessage =
  /** `token` proves a fresh socket is this client when it resumes. */
  | { t: "hello"; id: number; token: string }
  /**
   * `trace` is the room's wide-event trace. `call`: the Discord Activity's room for a voice channel. `maps`: the
   * members' maps on offer. All three, and `bots`, are absent from older servers. A member's `ready` is for bundles
   * from before picking was readying.
   */
  | { t: "room"; code: string; trace?: string; host: number; started: boolean; public: boolean; picking: StagePick | null; members: (RoomMember & { ready?: boolean })[]; game: string | null; bots?: RoomBot[]; teams: boolean; call?: boolean; maps?: RoomMap[] }
  /** The call's room is mid-match: this client joins when it reopens. */
  | { t: "waiting" }
  /** The call's room holds no more. */
  | { t: "full" }
  | { t: "start"; seed: number; config: unknown; members: Pick<RoomMember, "id" | "name" | "slot">[] }
  /** To the host: someone pressed FIGHT! with every slot picked; the host opens the stage screen. */
  | { t: "fight"; from: number }
  /** `frame`: the leaver's last input frame at the relay; every client has every input up to it, and drops the slot after it. */
  | { t: "left"; id: number; slot: number; duringMatch: boolean; frame: number }
  /** Every member's match screen is up: the countdown starts. */
  | { t: "go" }
  /** A run of one slot's inputs ending at `frame`; `ahead` and `acks` as its sender sent them (see InputsCallback). */
  | { t: "inputs"; slot: number; frame: number; inputs: PackedInput[]; ahead?: number[]; acks?: number[] }
  | { t: "hash"; slot: number; frame: number; hash: number }
  /** The relay's decisions, final everywhere: see RelayVerdicts. */
  | { t: "fill"; slot: number; from: number; through: number }
  | { t: "final"; frame: number }
  | { t: "pong"; at: number }
  /** ICE servers for peer-to-peer links, and the links' signaling (see PeerMesh). */
  | { t: "ice"; servers: unknown[] }
  | { t: "rtc"; from: number; gen: number }
  /** The room's game bundle changed; the host answers with gameAt. */
  | { t: "game"; hash: string }
  /** Everyone swaps to the bundle at this sim frame (or now, outside a match). */
  | { t: "gameAt"; hash: string; frame: number }
  /** Public rooms with a free slot, for JOIN ROOM. */
  | { t: "rooms"; rooms: PublicRoom[] }
  | { t: "error"; error: string }
  /** A fresh socket took this client over; mid-match the relay has every input of ours through `ack`. */
  | { t: "resumed"; ack: number };

export type ClientMessage =
  /** Who this page is: the relay shows the session's player, and closes their other tabs. */
  | { t: "name"; session: string }
  | { t: "ping"; at: number }
  /** A fresh socket taking client `id` over; `final`: per slot, the frame through which it holds the relay's final inputs. */
  | { t: "resume"; id: number; token: string; final: number[] }
  | { t: "create"; public: boolean }
  /** `key`: a digest of the Discord Activity's launch. */
  | { t: "call"; key: string }
  | { t: "rooms" }
  /** QUICK MATCH: the fullest open public room, or a new one. */
  | { t: "quick" }
  | { t: "join"; code: string }
  | { t: "leave" }
  /** This member's token onto a fighter, or (`fighter` "") back in hand. */
  | { t: "pick"; fighter: string; bundleUrl: string }
  /** The host's whole list of bots. */
  | { t: "bots"; bots: RoomBot[] }
  | { t: "teams"; on: boolean }
  | { t: "team"; team: number }
  /** The host, alone with bots, plays here: the room is busy until their `end`. */
  | { t: "local" }
  | { t: "fight" }
  /** The host on the stage screen, or (null) back in the lobby. */
  | { t: "picking"; pick: StagePick | null }
  | { t: "start"; config: { stage: string; rules: { stocks: number; time: number }; mapBundle?: string } }
  /** This member's match screen is up; `fills`: it plays the relay's fills. */
  | { t: "loaded"; fills: boolean }
  | { t: "inputs"; frame: number; inputs: PackedInput[]; ahead: number[]; acks?: number[] }
  | { t: "hash"; frame: number; hash: number }
  /** Peer-to-peer signaling for member `to`: an offer, an answer or an ICE candidate. */
  | { t: "rtc"; to: number; gen: number; offer?: string; answer?: string; cand?: unknown }
  | { t: "ice" }
  /** The round trip of each open peer-to-peer link, by member id. */
  | { t: "peers"; rtt: Record<string, number> }
  | { t: "gameAt"; hash: string; frame: number }
  /** The host ends the match, reopening the room. */
  | { t: "end" };

type Unchecked<M> = M extends { t: infer T } ? { t: T } & { [K in Exclude<keyof M, "t">]?: unknown } : never;
/** A client's message as it arrives: its fields can be anything. */
export type IncomingMessage = Unchecked<ClientMessage>;

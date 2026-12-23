import type { FighterId, StageId } from "../../../shared/types";
import { roster } from "../../../shared/fighters/index";
import { stageList } from "../../../shared/stages/index";
import { PICKABLE_MAPS } from "../mapgen/load";
import { isMadeMapBundlePath } from "../../../shared/gen/map-load";
import { MAX_PLAYERS, type MatchConfig } from "../../../shared/sim";
import { VIEW_W } from "../render/camera";
import { drawBanner } from "../render/hud";
import type { DeviceId, MenuInput } from "../input/devices";
import { consumeTaps } from "../input/pointer";
import type { MatchTelemetry } from "../telemetry/match";
import { reportMatch } from "../bounties";
import { RollbackMatch } from "../net/match";
import { RollbackSession, type SessionHandoff } from "../net/rollback";
import { swap } from "../handoff";
import type { RelayMessage, Unsubscribe, WebSocketTransport } from "../net/transport";
import type { RoomMember } from "../../../shared/protocol";
import type { PeerMesh } from "../net/mesh";
import { NetLink } from "../net/link";
import { VersusScreen } from "./versus";
import { label, type Screen, INK } from "./ui";
import { site } from "../base";
import { isBundlePath } from "../../../shared/account";
import { invitableRoom } from "../crazygames";

/**
 * The match a `start` message describes, and the bundle each player's fighter loads from ("" for
 * a fighter this client already has). Fighters with a bundle may not be
 * registered yet: load them before building the match.
 */
export function startConfig(value: unknown, seed: number): { match: MatchConfig; inputDelay: number; bundles: string[] } {
  if (!value || typeof value !== "object") throw new Error("online start missing config");
  const raw = value as Record<string, unknown>;
  const stage = String(raw.stage ?? "") as StageId;
  const mapBundle = typeof raw.mapBundle === "string" ? raw.mapBundle : undefined;
  if (mapBundle !== undefined && !isMadeMapBundlePath(mapBundle, stage)) throw new Error(`online start has a bad map bundle for ${stage}: ${mapBundle}`);
  if (!mapBundle && !stageList.some((s) => s.id === stage) && !PICKABLE_MAPS.includes(stage)) throw new Error(`online start has unknown stage ${stage}`);
  if (!Array.isArray(raw.players) || raw.players.length < 2 || raw.players.length > MAX_PLAYERS) throw new Error("online start has invalid players");
  const bundles: string[] = [];
  const players = raw.players.map((player) => {
    const p = player as Record<string, unknown>;
    const fighter = String(p.fighter ?? "") as FighterId;
    const bundleUrl = typeof p.bundleUrl === "string" ? p.bundleUrl : "";
    if (bundleUrl && !isBundlePath(bundleUrl, fighter)) throw new Error(`online start has a bad bundle for ${fighter}: ${bundleUrl}`);
    if (!bundleUrl && !roster[fighter]) throw new Error(`online start has unknown fighter ${fighter}`);
    bundles.push(bundleUrl);
    const cpu = Number(p.cpu ?? 0) | 0;
    const team = p.team === undefined ? {} : { team: Number(p.team) | 0 };
    return cpu > 0 ? { fighter, cpu, ...team } : { fighter, ...team };
  });
  if (!raw.rules || typeof raw.rules !== "object") throw new Error("online start has invalid rules");
  const rules = raw.rules as MatchConfig["rules"];
  const inputDelay = Math.max(1, Math.min(6, Number(raw.inputDelay ?? 2) | 0));
  return { match: { stage, players, rules, seed, ...(mapBundle ? { mapBundle } : {}) }, inputDelay, bundles };
}

/**
 * Why a networked match hands control back: "done" (the players left the result screen, or the
 * mode's `finished` said so), "quit" (this player left through the pause menu before the match
 * ended), "left" (a player dropped mid-match), "failure" (desync), "closed" (the relay connection is gone for good).
 */
export type LeftMessage = Extract<RelayMessage, { t: "left" }>;
export type NetExit = "done" | "quit" | "left" | "failure" | "closed";

export interface NetVersusOptions {
  transport: WebSocketTransport;
  /** Peer-to-peer links to the room; null without WebRTC. */
  mesh: PeerMesh | null;
  config: MatchConfig;
  members: Pick<RoomMember, "id" | "name" | "slot">[];
  localSlot: number;
  device: DeviceId;
  inputDelay: number;
  /** Each slot's fighter bundle, carried across a bundle swap so the next build can load them. */
  bundles?: string[];
  exit: (reason: NetExit) => Screen;
  onLobby?: (message: RelayMessage) => void;
  /** Polled every frame; true hands control back with "done" without waiting for a button. */
  finished?: () => boolean;
  /** Who left while this client was still loading. */
  left?: LeftMessage[];
  /** Continue a match another bundle was running. */
  resume?: SessionHandoff;
  /** Whether this client answers a `game` message with the swap frame (the room's host). */
  isHost: () => boolean;
  /** The room as this bundle last saw it, for the handoff. */
  roomState: () => RelayMessage & { t: "room" } | null;
  localId: () => number;
  /** The match's wide event, opened when the start arrived. */
  telemetry: MatchTelemetry;
}

/** A rollback match over peer-to-peer links and the relay. */
export class NetVersusScreen extends VersusScreen {
  readonly session: RollbackSession;
  readonly link: NetLink;
  /** The relay's go: every member's match screen is up. The countdown waits for it (a resumed match has it). */
  private go: boolean;
  private loadWait = 0;
  protected failure: { title: string; detail: string; automatic: boolean; exit: NetExit } | null = null;
  private failureTime = 0;
  private pingTime = 0;
  private waitingFor = 0;
  private unsubscribers: Unsubscribe[] = [];
  private cleanupMatch: (exit: string) => void;
  private swapAt: { hash: string; frame: number } | null = null;
  /** Handed to the next bundle: this screen only waits for the shell to replace it (a 27 MB bundle takes a while). */
  private handedOff = false;

  constructor(protected opts: NetVersusOptions) {
    let cleanup: ((exit: string) => void) | null = null;
    let ended = () => false;
    const leave = (how: "done" | "quit") => {
      if (!cleanup) throw new Error("online match cleanup is not initialized");
      cleanup(how);
      return opts.exit(how);
    };
    const done = () => leave("done");
    const exit = () => leave(ended() ? "done" : "quit");
    const telemetry = opts.telemetry;
    const link = new NetLink(opts.transport, opts.mesh, opts.members, opts.localSlot);
    const session = new RollbackSession({
      config: opts.config,
      localSlot: opts.localSlot,
      transport: link,
      inputDelay: opts.inputDelay,
      resume: opts.resume,
      onDesync: (info) => telemetry.issue("error", "desync", `frame ${info.frame}: local ${info.localHash} ≠ slot ${info.remoteSlot} ${info.remoteHash}`),
    });
    const driver = new RollbackMatch(session, opts.device);
    const names = opts.config.players.map((player, slot) => {
      if (player.cpu) return "CPU";
      const member = opts.members.find((candidate) => candidate.slot === slot);
      if (!member) throw new Error(`start message omitted slot ${slot}`);
      return member.name;
    });
    super(opts.config, driver.sources, exit, done, false, driver);
    this.session = session;
    this.link = link;
    this.go = !!opts.resume;
    ended = () => session.state.ended;
    this.renderer.names = names;
    if (opts.resume) this.countdown = 0;
    telemetry.attach(session, this.renderer, link);
    this.reportEnd = (st, paid) => reportMatch(telemetry.trace, "online", opts.config, opts.localSlot, st, paid);
    this.unsubscribers.push(
      opts.transport.onLobby((message) => {
        opts.onLobby?.(message);
        if (message.t === "left" && message.duringMatch) this.playerLeft(message);
        // a bundle switch: the host names a frame far enough ahead that everyone can confirm it
        if (message.t === "game" && opts.isHost()) opts.transport.sendLobby({ t: "gameAt", hash: message.hash, frame: this.session.state.frame + 90 });
        if (message.t === "gameAt" && message.hash !== swap.hash) { this.swapAt = { hash: message.hash, frame: message.frame }; this.session.keepFrom = message.frame; }
        if (message.t === "go" && !this.go) { this.go = true; telemetry.started(Math.round(this.loadWait * 1000)); }
      }),
      opts.transport.onClose((cause) => {
        telemetry.issue("warn", "closed", `the relay connection closed (${cause}) at frame ${this.session.state.frame}`);
        this.failure = cause === "elsewhere"
          ? { title: "OPENED IN ANOTHER TAB", detail: "This match goes on in your other tab", automatic: false, exit: "closed" }
          : { title: "CONNECTION LOST", detail: "The relay closed", automatic: false, exit: "closed" };
        this.session.waiting = true;
      }),
    );
    // the relay link heals itself mid-match (an older bundle's connection, handed across a swap, can't)
    opts.transport.watchMatch?.(() => this.session.finalFrames());
    // `fills`: this client plays the relay's away decisions (see checkFills on the server)
    const loaded = () => { if (!this.go) opts.transport.sendLobby({ t: "loaded", fills: true }); };
    loaded();
    const resumed = opts.transport.onResumed?.(loaded);
    if (resumed) this.unsubscribers.push(resumed);
    this.cleanupMatch = (exit) => {
      opts.transport.watchMatch?.(null);
      // leaving the finished match before the last inputs came: it counts as it ended here (after a swap, the next build reports it)
      if (session.state.ended && exit !== "swap") this.report(session.state);
      telemetry.finish(exit);
      this.session.close();
      this.link.close();
      for (const unsubscribe of this.unsubscribers) unsubscribe();
      this.unsubscribers.length = 0;
    };
    cleanup = this.cleanupMatch;
    for (const message of opts.left ?? []) this.playerLeft(message);
  }

  private playerLeft({ slot, frame }: LeftMessage): void {
    // a resumed relay link says every leave again
    if (this.session.hasLeft(slot)) return;
    // someone already out of stocks (or a finished match) can go without ending it for everyone else
    const out = (this.session.state.fighters[slot]?.stocks ?? 0) <= 0;
    const dropped = out || this.session.state.ended;
    this.opts.telemetry.left(slot, dropped);
    if (dropped) { this.session.drop(slot, frame); return; }
    this.failure = { title: "PLAYER DISCONNECTED", detail: "Returning to the room", automatic: true, exit: "left" };
    this.session.waiting = true;
  }

  protected override running(): boolean {
    return super.running() && this.go && !this.failure && !this.swapAt && !this.handedOff;
  }

  override update(dt: number, menu: MenuInput): Screen | null {
    if (this.handedOff) return null;
    this.opts.transport.watch?.();
    this.opts.telemetry.tick(this.link.rtt(), this.opts.transport.rtt(), this.session.waiting && !this.failure);
    this.pingTime += dt;
    if (this.pingTime >= 1 && !this.failure) {
      this.pingTime -= 1;
      this.opts.transport.ping();
    }
    this.waitingFor = this.session.waiting ? this.waitingFor + dt : 0;
    if (this.session.desync && !this.failure) {
      const desync = this.session.desync;
      this.failure = { title: "DESYNC", detail: `frame ${desync.frame} · ${desync.localHash} ≠ ${desync.remoteHash}`, automatic: false, exit: "failure" };
    }
    if (this.failure) {
      this.failureTime += dt;
      this.renderer.fx.update(dt);
      const leaving = this.failure.automatic ? this.failureTime >= 2 : menu.back || menu.confirm || consumeTaps().length > 0;
      if (!leaving) return null;
      const { exit } = this.failure;
      this.cleanupMatch(exit);
      return this.opts.exit(exit);
    }
    if (this.opts.finished?.()) {
      // the host moved on: a celebration still playing here goes quiet
      this.celebration?.skip();
      this.cleanupMatch("done");
      return this.opts.exit("done");
    }
    if (!this.go) {
      this.loadWait += dt;
      this.renderer.fx.update(dt);
      return null;
    }
    if (this.swapAt) {
      this.session.synchronize();
      const handoff = this.session.handoff(this.swapAt.frame);
      if (handoff) {
        const { hash } = this.swapAt;
        this.swapAt = null;
        this.handedOff = true;
        this.cleanupMatch("swap");
        this.opts.mesh?.release();
        swap.request(hash, {
          transport: this.opts.transport, mesh: this.opts.mesh, id: this.opts.localId(), room: this.opts.roomState(),
          match: { config: this.opts.config, bundles: this.opts.bundles ?? [], members: this.opts.members, localSlot: this.opts.localSlot, device: this.opts.device, inputDelay: this.opts.inputDelay, session: handoff },
        });
        return null;
      }
    }
    return super.update(dt, menu);
  }

  override draw(ctx: CanvasRenderingContext2D, dt: number): void {
    super.draw(ctx, dt);
    this.opts.telemetry.drew();
    const rollback = this.session.rollbackFramesPerSecond();
    const quality = this.session.connectionQuality();
    const color = quality > 0.72 ? "#4dff88" : quality > 0.38 ? INK : "#ff6b5c";
    const linked = this.link.linked();
    const status = this.session.waiting ? "WAITING" : `${Math.round(this.link.rtt())} ms · ${rollback} rb/s · p2p ${linked.open}/${linked.of}`;
    label(ctx, status, VIEW_W - 24, 34, 17, color, "right", 700);
    label(ctx, swap.hash ? `bundle ${swap.hash}` : `build ${site.build}`, VIEW_W - 24, 56, 15, "rgba(41,39,34,0.55)", "right", 400);
    if (this.swapAt) label(ctx, `switching at frame ${this.swapAt.frame}`, VIEW_W - 24, 78, 15, "#c8402c", "right", 700);
    if (this.handedOff) drawBanner(ctx, "SWITCHING GAME", "loading the new version", INK, 1);
    if (!this.go && !this.failure) label(ctx, "waiting for everyone to load", VIEW_W / 2, 140, 26, INK, "center", 700);
    if (this.failure) drawBanner(ctx, this.failure.title, this.failure.detail, "#ff4d2e", this.failureTime);
    else if (this.waitingFor > 0.5) drawBanner(ctx, "WAITING", this.waitingLine(), INK, 1);
  }

  /** Who the stall is on, by name; a long one says so, and the relay drops them after 20 s of silence. */
  private waitingLine(): string {
    const names = this.session.waitingOn().map((slot) => this.renderer.names[slot] ?? `P${slot + 1}`);
    if (!names.length) return "Connection is catching up";
    const who = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
    return this.waitingFor > 6 ? `${who} stopped responding · ${Math.ceil(20 - this.waitingFor)} s` : `Waiting for ${who}`;
  }

  /** The match's room, to invite a friend into for the next match. */
  invitable(): { code: string; joinable: boolean } | null {
    return invitableRoom(this.opts.roomState());
  }

  netDebug(frame = this.session.state.frame): { frame: number; hash: number | null } {
    return { frame, hash: this.session.stateHashAt(frame) };
  }
}

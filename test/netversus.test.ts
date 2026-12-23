import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { WideEvent } from "../shared/wide";
vi.mock("../client/src/telemetry/events", async (actual) => ({
  ...(await actual<object>()),
  clientEvent: () => new WideEvent("e1", "match", "client", "m-TEST-1", "s-test", () => 0),
  finishEvent: () => {}, sessionList: () => {},
}));
const reports: number[] = [];
vi.mock("../client/src/bounties", async (actual) => ({ ...(await actual<object>()), reportMatch: (_t: string, _k: string, _c: unknown, _slot: number, state: { frame: number }) => { reports.push(state.frame); } }));
import type { MenuInput } from "../client/src/input/devices";
import type { CloseCause, InputsCallback, RelayMessage, WebSocketTransport } from "../client/src/net/transport";
import { NetVersusScreen, type NetExit, type NetVersusOptions } from "../client/src/screens/netversus";
import type { Screen } from "../client/src/screens/ui";
import { MatchTelemetry } from "../client/src/telemetry/match";
import type { ClientMessage } from "../shared/protocol";
import { loadAllHouse } from "./house";

/** The online match screen on a relay connection the test plays. */
class FakeTransport {
  sent: ClientMessage[] = [];
  lobby = new Set<(m: RelayMessage) => void>();
  closes = new Set<(cause: CloseCause) => void>();
  resumes = new Set<(ack: number) => void>();
  inputs = new Set<InputsCallback>();
  onLobby(cb: (m: RelayMessage) => void) { this.lobby.add(cb); return () => this.lobby.delete(cb); }
  onClose(cb: (cause: CloseCause) => void) { this.closes.add(cb); return () => this.closes.delete(cb); }
  onResumed(cb: (ack: number) => void) { this.resumes.add(cb); return () => this.resumes.delete(cb); }
  onInputs(cb: InputsCallback) { this.inputs.add(cb); return () => this.inputs.delete(cb); }
  onHash() { return () => {}; }
  sendLobby(m: ClientMessage) { this.sent.push(m); }
  send() {} sendHash() {} watchMatch() {} watch() {} ping() {}
  rtt() { return 0; }
  hear(m: RelayMessage) { for (const cb of this.lobby) cb(m); }
}
const still: MenuInput = { up: false, down: false, left: false, right: false, confirm: false, back: false, start: false, any: false } as MenuInput;
const BACK = { back: true } as MenuInput;
const lobby = {} as Screen;
let transport: FakeTransport, exits: NetExit[];

function screen(over: Partial<NetVersusOptions> = {}, time = 0): NetVersusScreen {
  const config = { stage: "proving", seed: 1, rules: { stocks: 3, time }, players: ["lampjack", "slugbert", "woodstove"].map((fighter) => ({ fighter })) };
  const members = [0, 1, 2].map((slot) => ({ id: slot + 1, name: `P${slot + 1}`, slot }));
  return new NetVersusScreen({
    transport: transport as unknown as WebSocketTransport, mesh: null, config, members, localSlot: 0, device: "kb1", inputDelay: 2,
    exit: (reason) => { exits.push(reason); return lobby; }, isHost: () => false, roomState: () => null, localId: () => 1,
    telemetry: new MatchTelemetry({ room: { code: "TEST", trace: null }, config, members, localSlot: 0, inputDelay: 2, bundles: [] }), ...over,
  });
}
beforeAll(loadAllHouse);
beforeEach(() => {
  // the renderer asks for the fighters' drawings; none ever load here
  vi.stubGlobal("location", new URL("http://localhost/"));
  vi.stubGlobal("Image", class { addEventListener() {} decode() { return new Promise(() => {}); } });
  transport = new FakeTransport(); exits = []; reports.length = 0;
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("an online match", () => {
  it("says it loaded again on a fresh socket until the go: the first may have died with the old one", () => {
    screen();
    const loaded = () => transport.sent.filter((m) => m.t === "loaded").length;
    expect(loaded()).toBe(1);
    for (const cb of transport.resumes) cb(0);
    expect(loaded()).toBe(2);
    transport.hear({ t: "go" });
    for (const cb of transport.resumes) cb(0);
    expect(loaded()).toBe(2);
  });

  it("ends for someone who left while it was still loading here", () => {
    const s = screen({ left: [{ t: "left", id: 3, slot: 2, duringMatch: true, frame: 0 }] });
    s.update(1, still);
    expect(s.update(1.5, still)).toBe(lobby);
    expect(exits).toEqual(["left"]);
  });

  it("goes to the menu, not back to a room it can't reach, once the game is open in another tab", () => {
    const s = screen();
    for (const cb of transport.closes) cb("elsewhere");
    expect(s.update(0.016, BACK)).toBe(lobby);
    expect(exits).toEqual(["closed"]);
  });
});

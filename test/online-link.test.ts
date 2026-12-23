import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("../client/src/telemetry/events", async (actual) => ({ ...(await actual<object>()), sessionTrace: () => "s-test" }));
import { WebSocketTransport } from "../client/src/net/transport";
import { OnlineScreen } from "../client/src/screens/online";
import { account } from "../client/src/account";
import { CLOSE_ELSEWHERE } from "../shared/resume";
import type { Screen } from "../client/src/screens/ui";

/** A browser socket the test opens, feeds and closes. */
class FakeSocket extends EventTarget {
  static OPEN = 1; static CONNECTING = 0;
  static all: FakeSocket[] = [];
  readyState = 1;
  sent: { t: string }[] = [];
  closedWith: number | undefined | null = null;
  constructor(readonly url: string) { super(); FakeSocket.all.push(this); }
  send(raw: string): void { this.sent.push(JSON.parse(raw)); }
  close(code?: number): void { this.closedWith = code; this.readyState = 3; }
  hear(message: object): void { this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify(message) })); }
  drop(code: number): void { this.readyState = 3; this.dispatchEvent(Object.assign(new Event("close"), { code })); }
}
beforeEach(() => { FakeSocket.all = []; vi.stubGlobal("WebSocket", FakeSocket); });
afterEach(() => { vi.unstubAllGlobals(); account.session = null; });

function link(): { transport: WebSocketTransport; socket: FakeSocket } {
  const transport = new WebSocketTransport("ws://test");
  const socket = FakeSocket.all[0];
  socket.hear({ t: "hello", id: 7, token: "T" });
  return { transport, socket };
}

it("leaving says so to the relay: a close without a code would hold the seat for a player who is gone", () => {
  const { transport, socket } = link();
  transport.close();
  expect(socket.closedWith).toBe(1000);
});

it("a room whose connection ended during a match on this computer says why, and sends nothing on it", () => {
  const { transport, socket } = link();
  account.session = "s";
  socket.drop(CLOSE_ELSEWHERE);
  const menu = {} as Screen;
  const screen = new OnlineScreen(() => menu, null, null, { transport, mesh: null, id: 7, room: { t: "room", code: "ABCD", host: 7, started: false, public: false, picking: null, members: [], game: null, teams: false } });
  expect([screen.phase, screen.error]).toEqual(["error", "OPENED IN ANOTHER TAB"]);
  expect(socket.sent).toEqual([]);
});

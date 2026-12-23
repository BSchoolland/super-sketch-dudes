import { afterAll, beforeAll, expect, it, vi } from "vitest";
vi.mock("../client/src/telemetry/events", async (actual) => ({ ...(await actual<object>()), sessionTrace: () => "s-slow" }));
import { WebSocketTransport } from "../client/src/net/transport";
import type { RelayMessage } from "../client/src/net/transport";
import { RelayPeer, startRelay, until, wait, type TestRelay } from "./relay-peer";

let relay: TestRelay;
beforeAll(async () => { relay = await startRelay(); });
afterAll(async () => { vi.unstubAllGlobals(); await relay.stop(); });

it("a relay slow to answer a resume doesn't take the client giving up on that socket for quitting", async () => {
  const Real = globalThis.WebSocket;
  const sockets: WebSocket[] = [];
  let mute = 0, lag = 0;
  // the relay's "resumed" gets lost on the way for the first `mute` sockets that carry one
  vi.stubGlobal("WebSocket", class extends Real {
    constructor(url: string) {
      super(url);
      sockets.push(this);
      this.addEventListener("message", (e) => { if (JSON.parse(String(e.data)).t === "resumed" && mute > 0) { mute--; e.stopImmediatePropagation(); lag = 500; } });
    }
    /** After that the relay hears the close of the socket given up on before anything on the next one. */
    override send(data: string): void { if (lag) setTimeout(() => super.send(data), lag); else super.send(data); }
  });
  const heard: RelayMessage[] = [];
  const transport = new WebSocketTransport(`ws://127.0.0.1:${relay.port}/ws?trace=s-slow`);
  transport.onLobby((m) => heard.push(m));
  const next = <T extends RelayMessage["t"]>(t: T) => until(() => heard.find((m) => m.t === t) as Extract<RelayMessage, { t: T }> | undefined, t);
  await transport.ready;
  transport.sendLobby({ t: "create", public: false });
  const { code } = await next("room") as unknown as { code: string };
  const guest = new RelayPeer(relay.port, "s-guest");
  await guest.ready();
  guest.send({ t: "join", code });
  transport.sendLobby({ t: "pick", fighter: "slugbert", bundleUrl: "/house/slugbert/bundle.json" });
  guest.send({ t: "pick", fighter: "slugbert", bundleUrl: "/house/slugbert/bundle.json" });
  await guest.expect("room", (m) => m.members.length === 2 && m.members.every((p: { fighter: string }) => p.fighter));
  transport.sendLobby({ t: "start", config: { stage: "proving", rules: { stocks: 3, time: 0 } } } as never);
  await next("start");

  transport.watchMatch(() => [0, 0]);
  const ends: string[] = [];
  transport.onClose((cause) => ends.push(cause));
  mute = 1;
  const ticking = setInterval(() => transport.watch(), 50);
  sockets[0].close(3001);
  await until(() => transport.linkStats.resumes === 1, "the second attempt to resume", 12_000);
  clearInterval(ticking);
  await wait(100);
  expect(ends).toEqual([]);
  expect(guest.inbox.filter((m) => m.t === "left")).toEqual([]);
  transport.close();
  guest.ws.close(1000);
});

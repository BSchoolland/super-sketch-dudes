import { afterAll, beforeAll, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { openEvent } from "../server/events";
import { HANDOFF_FILE, restoreHandoff, saveHandoff } from "../server/handoff";
import { clients, rooms } from "../server/lobby";
import { RelayPeer, startRelay, type TestRelay } from "./relay-peer";

let relay: TestRelay;
beforeAll(async () => { relay = await startRelay(); });
afterAll(() => relay.stop());

it("a deploy carries on a match one of its players already left", async () => {
  const [a, b, c] = ["a", "b", "c"].map((n) => new RelayPeer(relay.port, `s-left-${n}`));
  await Promise.all([a.ready(), b.ready(), c.ready()]);
  a.send({ t: "create", public: false });
  const { code } = await a.expect("room");
  for (const guest of [b, c]) guest.send({ t: "join", code });
  await a.expect("room", (m) => m.members.length === 3);
  for (const p of [a, b, c]) p.send({ t: "pick", fighter: "slugbert", bundleUrl: "/house/slugbert/bundle.json" });
  await a.expect("room", (m) => m.members.every((x: any) => x.fighter));
  a.send({ t: "start", config: { stage: "proving", rules: { stocks: 3, time: 0 } } });
  await a.expect("start");
  for (const p of [a, b, c]) p.send({ t: "loaded", fills: true });
  await a.expect("go");
  c.ws.close(1000);
  await a.expect("left");

  saveHandoff(relay.dataDir);
  // a process from before this one named everyone who had loaded, the player who left too
  const file = path.join(relay.dataDir, HANDOFF_FILE), saved = JSON.parse(fs.readFileSync(file, "utf8"));
  saved.rooms[0].match.loaded = saved.rooms[0].match.fillers = [a.id, b.id, c.id];
  fs.writeFileSync(file, JSON.stringify(saved));
  rooms.clear();
  clients.clear();
  restoreHandoff(relay.dataDir, openEvent("process", "p-test"));
  expect(rooms.get(code)?.members.map((m) => m.id)).toEqual([a.id, b.id]);
  expect(rooms.get(code)?.match).not.toBeNull();
  for (const p of [a, b]) p.ws.close(1000);
});

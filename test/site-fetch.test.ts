import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { siteFetch } from "../generator/site-fetch";

/** The first poll's connection goes dead under it: open, never answering. */
let dead: Socket | null = null;
const server = http.createServer((req, res) => {
  dead ??= req.socket;
  if (req.socket !== dead) res.end("ok");
});
let url = "";
beforeAll(async () => {
  await new Promise<void>((r) => { server.listen(0, "127.0.0.1", r); });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(() => { server.closeAllConnections(); server.close(); });

it("a poll on a dead connection gives up and closes it, and the next one gets through", async () => {
  await expect(siteFetch(url, {}, 200)).rejects.toThrow(/timeout/i);
  expect(await (await siteFetch(url, {}, 1000)).text()).toBe("ok");
  expect(dead!.destroyed).toBe(true);
});

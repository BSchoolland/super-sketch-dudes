import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-sheet-alerts-"));
const work = path.join(dir, "gen-1234-abcdef"), sent = path.join(dir, "sent"), out = path.join(work, "win-sheet.png");
let api: { status: number; body: object };
const server = http.createServer((req, res) => {
  req.resume().on("end", () => res.writeHead(api.status, { "content-type": "application/json" }).end(JSON.stringify(api.body)));
});
let drawFromDrawing: typeof import("../generator/sheet").drawFromDrawing;

beforeAll(async () => {
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, "drawing.png"), "png");
  const said = JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "The image tool rejected it." } });
  fs.writeFileSync(path.join(dir, "codex"), `#!/bin/bash\ncat > /dev/null\necho '{"type":"thread.started","thread_id":"none"}'\necho '${said}'\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "discord-send"), `#!/bin/bash\nprintf '%s\\n' "$@" >> ${sent}\n`, { mode: 0o755 });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const env = {
    PATH: `${dir}:${process.env.PATH}`, CODEX_HOME: dir, DISCORD_SEND: path.join(dir, "discord-send"), MODERATION_CHANNEL: "111", MODERATION_PING: "222",
    GENERATOR_SHEET_BACKEND: "codex", GENERATOR_CHARACTER: "WEEGEE", OPENAI_API_KEY: "test", OPENAI_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  };
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  ({ drawFromDrawing } = await import("../generator/sheet"));
});
beforeEach(() => fs.rmSync(sent, { force: true }));
afterAll(() => {
  vi.unstubAllEnvs();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const draw = () => drawFromDrawing(path.join(work, "drawing.png"), out, "draw");

it("pings Ben, naming the character and the image, when the paid API drew what Codex couldn't", async () => {
  api = { status: 200, body: { data: [{ b64_json: Buffer.from("drawn").toString("base64") }] } };
  await draw();
  expect(fs.readFileSync(out, "utf8")).toBe("drawn");
  const text = fs.readFileSync(sent, "utf8");
  expect(text).toMatch(/^111\n<@222> .*WEEGEE.*gen-1234-abcdef.*win pose: .*the paid API drew it/);
  expect(text).toContain("The image tool rejected it.");
});

it("says an image the paid API refused wasn't drawn, without a ping, and still fails as a refusal", async () => {
  api = { status: 400, body: { error: { code: "moderation_blocked", message: "Your request was rejected by the safety system." } } };
  await expect(draw()).rejects.toMatchObject({ code: "moderation_blocked" });
  const text = fs.readFileSync(sent, "utf8");
  expect(text).toMatch(/WEEGEE.*win pose: not drawn\..*safety filter refused it/);
  expect(text).not.toContain("<@");
});

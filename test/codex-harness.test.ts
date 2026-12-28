import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let dir: string;
const stages: string[] = [];
const io = { progress: async (s: string) => { stages.push(s); }, log: () => {} };

/** runAgent on a stand-in codex that runs `script`. */
async function run(script: string, timeoutMs = 20_000) {
  const bin = path.join(dir, "codex");
  fs.writeFileSync(bin, `#!/bin/bash\nprintf '%s\\n' "$@" > args\ncat > prompt\n${script}\n`, { mode: 0o755 });
  process.env.GENERATOR_CODEX_BIN = bin;
  vi.resetModules();
  const { runAgent } = await import("../generator/agent");
  const { CHARACTER_AGENT } = await import("../generator/character");
  return runAgent(dir, "draw it", dir, io, () => false, { ...CHARACTER_AGENT, timeoutMs, model: "gpt-6.3-astra" });
}
const say = (e: unknown) => `echo '${JSON.stringify(e)}'`;
const command = (type: string, cmd: string) => say({ type, item: { type: "command_execution", command: `/bin/bash -lc "${cmd}"` } });

describe("a gpt model's agent session", () => {
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-codex-")); stages.length = 0; });
  afterEach(() => { delete process.env.GENERATOR_CODEX_BIN; fs.rmSync(dir, { recursive: true, force: true }); });

  it("runs in Codex without the user's config, and its commands move the player's progress along", async () => {
    const out = await run([
      say({ type: "thread.started", thread_id: "t-1" }),
      command("item.started", "cat generator/exemplar/sword-guy.fighter.js generator/tools/check.ts"),
      command("item.completed", "cat generator/tools/wait-sheet.sh; ls generator/work/gen-a"),
      command("item.started", "generator/tools/wait-sheet.sh generator/work/gen-a"),
      command("item.completed", "generator/tools/wait-sheet.sh generator/work/gen-a"),
      command("item.started", "cat > generator/work/gen-a/gen-a.fighter.js <<EOF"),
      command("item.started", "npx tsx generator/tools/check.ts generator/work/gen-a/gen-a.fighter.js"),
      command("item.started", "npx tsx generator/tools/deploy.ts generator/work/gen-a/gen-a.fighter.js"),
      say({ type: "item.completed", item: { type: "agent_message", text: "made it" } }),
    ].join("\n"));
    expect(out).toEqual({ costUsd: 0, text: "made it", sessionId: "t-1" });
    expect(stages).toEqual(["drawing the animation", "designing the moves", "writing the fighter", "balance testing", "final checks and upload"]);
    expect(fs.readFileSync(path.join(dir, "prompt"), "utf8")).toBe("draw it");
    expect(fs.readFileSync(path.join(dir, "args"), "utf8").split("\n")).toEqual(expect.arrayContaining(["--ignore-user-config", "gpt-6.3-astra", "model_reasoning_effort=high"]));
  });

  it("puts the job back in line when the account is out of usage", async () => {
    const msg = "You’ve hit your usage limit. Upgrade to Pro or try again at 2:04 PM.";
    await expect(run(`cat <<'X'\n${JSON.stringify({ type: "turn.failed", error: { message: msg } })}\nX\nexit 1`)).rejects.toMatchObject({ message: msg, until: expect.any(Number) });
  });

  it("stops everything the launcher started when time runs out", async () => {
    await expect(run("sleep 60 & echo $! > pid; wait", 1500)).rejects.toThrow("ran out of time");
    const pid = Number(fs.readFileSync(path.join(dir, "pid"), "utf8"));
    await vi.waitFor(() => {
      const stat = fs.existsSync(`/proc/${pid}/stat`) ? fs.readFileSync(`/proc/${pid}/stat`, "utf8") : "gone";
      expect(stat === "gone" || / Z /.test(stat)).toBe(true);
    });
  });
});

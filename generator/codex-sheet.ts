// Sheets through the codex CLI's image_generation tool on Ben's ChatGPT login, and a ping to Ben for each sheet
// the generator has to draw on the paid API instead.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { tellBen } from "./mod-alerts";
import type { SheetResult } from "./sheet";

const CODEX_DRIVER = "gpt-6-luna";

export async function codexFellBack(reason: string, apiModel: string): Promise<void> {
  await tellBen(`⚠️ a generator sheet went to the paid ${apiModel} API.\n\`${reason.slice(0, 300)}\``);
}

/** One `codex exec` turn whose only job is a single image_generation call; the image lands in ~/.codex/generated_images/<thread>/. */
export async function drawSheetCodex(drawingPath: string, outPath: string, prompt: string, timeoutMs = 5 * 60_000): Promise<SheetResult> {
  const t0 = Date.now();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "generator-codex-"));
  const instructions = `Call your image generation tool to edit the attached image, with the prompt below passed through verbatim. If the call errors, call it again, at most three calls in all. Do not run commands, write files or generate anything else. Then stop.\n\n<prompt>\n${prompt}\n</prompt>`;
  const args = ["exec", "--json", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "-s", "read-only", "-m", CODEX_DRIVER, "-c", "model_reasoning_effort=low", "-i", drawingPath, "-"];
  const { threadId, failure, said } = await new Promise<{ threadId: string; failure: string; said: string }>((resolve, reject) => {
    const p = spawn("codex", args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    // codex is a launcher: its child does the work and holds the output open. It stays in this process group, which
    // stopSheet (character.ts) kills as one.
    const timer = setTimeout(() => {
      const r = spawnSync("pkill", ["-KILL", "-P", String(p.pid)]);
      if (r.error) return reject(r.error);
      p.kill("SIGKILL");
    }, timeoutMs);
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code, signal) => {
      clearTimeout(timer);
      let threadId = "", failure = "", said = "";
      for (const line of out.split("\n").filter(Boolean)) {
        const e = JSON.parse(line);
        if (e.type === "thread.started") threadId = e.thread_id;
        if (e.item?.type === "agent_message" && e.item.text) said = e.item.text;
        if (e.type === "turn.failed" || e.type === "error") failure = e.error?.message ?? e.message;
      }
      if (signal) failure ||= `codex killed by ${signal} after ${((Date.now() - t0) / 1000).toFixed(0)}s`;
      else if (code !== 0) failure ||= `codex exited ${code}: ${err.trim().split("\n").slice(-3).join(" | ")}`;
      resolve({ threadId, failure, said });
    });
    p.stdin.end(instructions);
  });
  fs.rmSync(cwd, { recursive: true });
  if (!threadId) throw new Error(`codex sheet: ${failure || "codex never started a thread"}`);
  // the tool often tells the driver it failed when the image did land, so the files are the truth
  const dir = path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex"), "generated_images", threadId);
  const pngs = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".png")).map((f) => path.join(dir, f)) : [];
  if (!pngs.length) throw new Error(`codex sheet: no image${failure ? `: ${failure}` : ""}; codex said: ${said || "(nothing)"}`);
  fs.copyFileSync(pngs.sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs)[0], outPath);
  fs.rmSync(dir, { recursive: true });
  return { backend: "codex", ms: Date.now() - t0, tokens: null, costUsd: 0 };
}

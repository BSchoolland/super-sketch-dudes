// One agent session in a worktree: Claude Code, or Codex for OpenAI's models, streamed to <dir>/session.jsonl with its
// tool calls logged and turned into progress stages.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { agentLimit } from "./limit";

export const AGENT_MODEL = process.env.GENERATOR_MODEL ?? "claude-opus-5-5";
const AGENT_EFFORT = process.env.GENERATOR_EFFORT;

export interface GeneratorIO {
  progress(stage: string): Promise<void>;
  log(line: string): void;
}

/** A failure the job should be failed with, message as the players will see it. */
export class GenerationError extends Error {}

/** What one line of a session's stream says. `tools`: calls as (tool, command or path); "Bash done" is a command that finished. */
export interface AgentEvent { tools?: { tool: string; cmd: string }[]; text?: string; result?: string; sessionId?: string; costUsd?: number; error?: string }

/** A CLI that runs an agent on a prompt from stdin and streams JSON lines. */
export interface Harness {
  bin: string;
  args(model: string, resume?: string): string[];
  read(event: any): AgentEvent;
}

export const claudeCode: Harness = {
  bin: process.env.GENERATOR_CLAUDE_BIN ?? "claude",
  args: (model, resume) => ["-p", "--model", model, ...(AGENT_EFFORT ? ["--effort", AGENT_EFFORT] : []), ...(resume ? ["--resume", resume, "--fork-session"] : []), "--dangerously-skip-permissions", "--output-format", "stream-json", "--verbose"],
  read(e) {
    if (e.type === "assistant") {
      const blocks: any[] = e.message?.content ?? [];
      return {
        tools: blocks.filter((b) => b.type === "tool_use").map((b) => ({ tool: b.name, cmd: String(b.input?.command ?? b.input?.file_path ?? "") })),
        text: blocks.filter((b) => b.type === "text" && b.text).at(-1)?.text,
      };
    }
    if (e.type === "result") return { costUsd: Number(e.total_cost_usd ?? 0), sessionId: String(e.session_id ?? ""), result: e.result ? String(e.result) : undefined };
    return {};
  },
};

/** Codex on its own login ($CODEX_HOME, ~/.codex by default). The user's config stays out: it connects their mail and GitHub. */
export const codex: Harness = {
  bin: process.env.GENERATOR_CODEX_BIN ?? "codex",
  args(model, resume) {
    if (resume) throw new Error("the Codex harness doesn't resume sessions");
    return ["exec", "--json", "--ignore-user-config", "--dangerously-bypass-approvals-and-sandbox", "-m", model, "-c", `model_reasoning_effort=${AGENT_EFFORT ?? "high"}`, "-"];
  },
  read(e) {
    const item = e.item ?? {};
    if (e.type === "thread.started") return { sessionId: e.thread_id };
    if (e.type === "item.started" && item.type === "command_execution") return { tools: [{ tool: "Bash", cmd: item.command }] };
    if (e.type === "item.completed" && item.type === "command_execution") return { tools: [{ tool: "Bash done", cmd: item.command }] };
    if (e.type === "item.completed" && item.type === "file_change") return { tools: (item.changes ?? []).map((c: any) => ({ tool: "Write", cmd: String(c.path) })) };
    if (e.type === "item.completed" && item.type === "agent_message") return { text: item.text };
    if (e.type === "turn.failed" || e.type === "error") return { error: String(e.error?.message ?? e.message) };
    return {};
  },
};

const harnessFor = (model: string): Harness => (model.startsWith("gpt-") ? codex : claudeCode);

/** `costUsd` is 0 where the harness doesn't report one (Codex). */
export interface AgentResult { costUsd: number; text: string; sessionId: string }

/**
 * How long an agent may run, its progress stages in order, and which tool call puts it on which stage. `resume`: an
 * earlier session to carry on from (a copy of it: --fork-session), which only works from the working directory it ran in.
 * `character`: its name, for the alerts about its images. `model`: defaults to AGENT_MODEL. `harness`: defaults to the model's own.
 */
export interface AgentOptions { timeoutMs: number; stages: readonly string[]; stageOf(tool: string, cmd: string): string | null; harness?: Harness; resume?: string; model?: string; character?: string }

/**
 * Runs a session on `prompt` in the worktree. A non-zero exit is a failure unless `finished()` says the work landed
 * anyway; an agent stopped by its account's usage limit rejects with an AgentLimit (limit.ts).
 */
export function runAgent(wt: string, prompt: string, dir: string, io: GeneratorIO, finished: () => boolean, opts: AgentOptions): Promise<AgentResult> {
  const { timeoutMs, stages, stageOf, resume, character = "", model = AGENT_MODEL, harness = harnessFor(model) } = opts;
  const log = fs.createWriteStream(path.join(dir, "session.jsonl"));
  const ledger = path.join(dir, "sheet-cost.jsonl");
  return new Promise<AgentResult>((resolve, reject) => {
    // its own process group: codex is a launcher, and killing only that leaves the agent working
    const child = spawn(harness.bin, harness.args(model, resume), { cwd: wt, detached: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, GENERATOR_SHEET_LEDGER: ledger, GENERATOR_CHARACTER: character } });
    const kill = () => { try { process.kill(-child.pid!, "SIGKILL"); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e; } };
    let buf = "", err = "", timedOut = false, costUsd = 0, text = "", sessionId = "", lost = "", reached = -1;
    // a background task finishing wakes the agent for another turn with its own result: the first one is the answer
    const results: string[] = [], errors: string[] = [];
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    const onTool = (tool: string, cmd: string) => {
      const stage = stageOf(tool, cmd);
      const step = stage ? stages.indexOf(stage) : -1;
      // steps only move forward (a later look at the cells isn't a step back); the server no longer
      // having this job running (it gave it to someone else) stops the work
      if (stage && step > reached) {
        reached = step;
        io.progress(stage).catch((e: Error) => { lost = e.message; io.log(`progress rejected, stopping: ${e.message}`); kill(); });
      }
      if (tool !== "Bash done") io.log(`${tool} ${cmd.slice(0, 120)}`);
    };
    const onLine = (line: string) => {
      log.write(line + "\n");
      let e: any; try { e = JSON.parse(line); } catch { return; }
      const said = harness.read(e);
      for (const t of said.tools ?? []) onTool(t.tool, t.cmd);
      if (said.text) text = said.text;
      if (said.result) results.push(said.result);
      if (said.error) errors.push(said.error);
      if (said.sessionId !== undefined) sessionId = said.sessionId;
      if (said.costUsd !== undefined) costUsd = said.costUsd;
    };
    child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); } });
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer); log.end();
      if (timedOut) return reject(new GenerationError(`the agent ran out of time (${timeoutMs / 60000} minutes)`));
      if (lost) return reject(new Error(`the site stopped this job: ${lost}`));
      const limit = finished() ? null : agentLimit([err, text, ...results, ...errors].join("\n"), Date.now());
      if (limit) return reject(limit);
      if (code !== 0 && !finished()) return reject(new Error(`agent exited ${code}: ${(errors.at(-1) || err || text).trim().slice(-400)}`));
      resolve({ costUsd, text: results.length ? results.join("\n\n") : text, sessionId });
    });
    child.stdin.end(prompt);
  });
}

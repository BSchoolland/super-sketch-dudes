// The character generator: one Opus session with full tools in its own git worktree, driven by generator/PROMPT.md.
// It draws the sheet, writes the fighter, checks it and "deploys" it with the scripts in generator/tools;
// deploy writes payload.json, which is the only thing that leaves the worktree.
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { CheckReport } from "./checks";
import type { CpuStudy } from "../shared/cpu-study";
import { CHARACTER_JOB_MINUTES } from "../shared/config";
import { AGENT_STAGES } from "../shared/generation-steps";
import { agentLimit } from "./limit";

export const AGENT_MODEL = process.env.GENERATOR_MODEL ?? "claude-opus-5-5";
const AGENT_EFFORT = process.env.GENERATOR_EFFORT;
const AGENT_BIN = process.env.GENERATOR_CLAUDE_BIN ?? "claude";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const TIMEOUT_MS = Number(process.env.GENERATOR_TIMEOUT_MIN ?? CHARACTER_JOB_MINUTES) * 60_000;

export interface JobSpec { id: string; fighterId: string; playerName: string; hint?: { name: string; description: string } | null }

export interface CharacterReport {
  fighterId: string;
  name: string;
  wallMs: number;
  costUsd: number;
  /** gpt-image list-rate estimate, summed over every sheet drawn this run */
  sheetCostUsd: number;
  sessionId: string;
  checks: CheckReport | undefined;
  soft: string[];
  notes: string;
}

export interface CompletePayload {
  name: string;
  tagline: string;
  description: string;
  /** Lines the players read while the fight loads: attack, special, up+special. */
  source: string;
  cpu: CpuStudy;
  sprite: { px: number; feetPx: number; heightPx: number; anims: Record<string, string> };
  cells: Record<string, string>;
  sheet: string | undefined;
  report: CharacterReport;
}

export interface GeneratorIO {
  progress(stage: string): Promise<void>;
  log(line: string): void;
}

/** A failure the job should be failed with, message as the players will see it. */
export class GenerationError extends Error {}


/** A job's worktree with its drawing in place and its sheet already drawing, started while the judges look. */
export interface PreparedCharacter { wt: string; work: string; drawing: string; sheet: ChildProcess }

export function prepareCharacter(job: JobSpec, drawingSrc: string, dir: string): PreparedCharacter {
  fs.mkdirSync(dir, { recursive: true });
  const wt = makeWorktree(job.id);
  const work = path.join(wt, "generator", "work", job.fighterId);
  fs.mkdirSync(work, { recursive: true });
  const drawing = path.join(work, "drawing.png");
  fs.copyFileSync(drawingSrc, drawing);
  // generator/tools/wait-sheet.sh is how the agent waits for it: sheet.exit appears when it's done
  const sheet = spawn("bash", ["-c", 'npx tsx generator/tools/sheet.ts "$1" "$2/cells" > "$2/sheet.log" 2>&1; echo $? > "$2/sheet.exit"', "sheet", drawing, work],
    { cwd: wt, stdio: "ignore", detached: true, env: { ...process.env, GENERATOR_SHEET_LEDGER: path.join(dir, "sheet-cost.jsonl") } });
  return { wt, work, drawing, sheet };
}

/** Stops a sheet still drawing (sheet.ts and the image model call under it). */
export function stopSheet(p: PreparedCharacter): void {
  if (p.sheet.exitCode !== null || p.sheet.signalCode !== null || !p.sheet.pid) return;
  try { process.kill(-p.sheet.pid, "SIGKILL"); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e; }
}

/** A job the judges blocked: its sheet stopped and its worktree gone. */
export function abandonCharacter(p: PreparedCharacter): void {
  stopSheet(p);
  removeWorktree(p.wt);
}

export async function runCharacter(job: JobSpec, prep: PreparedCharacter, dir: string, io: GeneratorIO): Promise<CompletePayload> {
  const t0 = Date.now();
  const { wt, work, drawing } = prep;
  const rel = (p: string) => path.relative(wt, p);
  const notes = job.hint
    ? [job.hint.name ? `The player named it "${job.hint.name}".` : "", job.hint.description ? `The player says: "${job.hint.description}".` : ""].filter(Boolean).join(" ")
    : "The player didn't name or describe it.";
  // read per job, so a prompt edit reaches the next character without restarting the worker
  const prompt = fs.readFileSync(path.join(here, "PROMPT.md"), "utf8").replace(/\{\{DRAWING\}\}/g, rel(drawing)).replace(/\{\{WORK\}\}/g, rel(work)).replace(/\{\{ID\}\}/g, job.fighterId).replace("{{NOTES}}", notes);
  fs.writeFileSync(path.join(dir, "prompt.txt"), prompt);
  await io.progress("an agent is making it");

  const result = await runAgent(wt, prompt, dir, io, () => fs.existsSync(path.join(work, "payload.json"))).finally(() => stopSheet(prep));
  fs.writeFileSync(path.join(dir, "agent-final.txt"), result.text);

  const payloadFile = path.join(work, "payload.json");
  if (!fs.existsSync(payloadFile)) throw new GenerationError(`the agent finished without deploying: ${result.text.trim().slice(0, 300)}`);
  const p = JSON.parse(fs.readFileSync(payloadFile, "utf8"));
  // keep what it made
  for (const f of fs.readdirSync(work)) if (f.endsWith(".fighter.js") || f === "payload.json") fs.copyFileSync(path.join(work, f), path.join(dir, f));
  if (fs.existsSync(path.join(work, "cells"))) fs.cpSync(path.join(work, "cells"), path.join(dir, "cells"), { recursive: true });
  removeWorktree(wt);

  const report: CharacterReport = {
    fighterId: job.fighterId, name: p.name, wallMs: Date.now() - t0, costUsd: result.costUsd, sheetCostUsd: sheetCost(path.join(dir, "sheet-cost.jsonl")), sessionId: result.sessionId,
    checks: p.report?.checks, soft: p.report?.soft ?? [], notes: result.text.slice(0, 2000),
  };
  fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify(report, null, 1));
  return { name: p.name, tagline: p.tagline, description: p.description ?? "", source: p.source, cpu: p.cpu, sprite: p.sprite, cells: p.cells, sheet: p.sheet, report };
}

/** A fresh detached worktree of HEAD for one job at ../generator-worktrees/<id>, node_modules linked in. */
export function makeWorktree(id: string): string {
  const wt = path.join(root, "..", "generator-worktrees", id);
  fs.mkdirSync(path.dirname(wt), { recursive: true });
  const git = (...a: string[]) => { const r = spawnSync("git", a, { cwd: root, encoding: "utf8" }); if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr.trim()}`); return r.stdout; };
  // left behind by a worker that died mid-job: this attempt starts clean
  if (fs.existsSync(wt)) { spawnSync("git", ["worktree", "remove", "--force", wt], { cwd: root }); fs.rmSync(wt, { recursive: true, force: true }); }
  git("worktree", "add", "--detach", "--force", wt, "HEAD");
  fs.symlinkSync(path.join(root, "node_modules"), path.join(wt, "node_modules"));
  return wt;
}

export function removeWorktree(wt: string): void {
  spawnSync("git", ["worktree", "remove", "--force", wt], { cwd: root });
}

export interface AgentResult { costUsd: number; text: string; sessionId: string }

/**
 * One Opus session on `prompt` in the worktree, streamed to <dir>/session.jsonl, its tool calls logged and
 * turned into progress stages. A non-zero exit is a failure unless `finished()` says the work landed anyway; an
 * agent stopped by its account's usage limit rejects with an AgentLimit (limit.ts).
 */
export function runAgent(wt: string, prompt: string, dir: string, io: GeneratorIO, finished: () => boolean, opts: AgentOptions = { timeoutMs: TIMEOUT_MS, stages: AGENT_STAGES, stageOf: fighterStage }): Promise<AgentResult> {
  const { timeoutMs, stages, stageOf, resume, model = AGENT_MODEL } = opts;
  // stream the session so the room sees what it's doing
  const log = fs.createWriteStream(path.join(dir, "session.jsonl"));
  const ledger = path.join(dir, "sheet-cost.jsonl");
  return new Promise<AgentResult>((resolve, reject) => {
    const child = spawn(AGENT_BIN, ["-p", "--model", model, ...(AGENT_EFFORT ? ["--effort", AGENT_EFFORT] : []), ...(resume ? ["--resume", resume, "--fork-session"] : []), "--dangerously-skip-permissions", "--output-format", "stream-json", "--verbose"], { cwd: wt, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, GENERATOR_SHEET_LEDGER: ledger } });
    let buf = "", err = "", timedOut = false, costUsd = 0, text = "", sessionId = "", lost = "", reached = -1;
    // a background task finishing wakes the agent for another turn with its own result: the first one is the answer
    const results: string[] = [];
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
    const onLine = (line: string) => {
      log.write(line + "\n");
      let e: any; try { e = JSON.parse(line); } catch { return; }
      if (e.type === "assistant") for (const b of e.message?.content ?? []) {
        if (b.type === "tool_use") {
          const cmd = String(b.input?.command ?? b.input?.file_path ?? "");
          const stage = stageOf(b.name, cmd);
          const step = stage ? stages.indexOf(stage) : -1;
          // steps only move forward (a later look at the cells isn't a step back); the server no longer
          // having this job running (it gave it to someone else) stops the work
          if (stage && step > reached) {
            reached = step;
            io.progress(stage).catch((e: Error) => { lost = e.message; io.log(`progress rejected, stopping: ${e.message}`); child.kill("SIGKILL"); });
          }
          io.log(`${b.name} ${cmd.slice(0, 120)}`);
        } else if (b.type === "text" && b.text) text = b.text;
      }
      if (e.type === "result") { costUsd = Number(e.total_cost_usd ?? 0); sessionId = String(e.session_id ?? ""); if (e.result) results.push(String(e.result)); }
    };
    child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); } });
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer); log.end();
      if (timedOut) return reject(new GenerationError(`the agent ran out of time (${timeoutMs / 60000} minutes)`));
      if (lost) return reject(new Error(`the site stopped this job: ${lost}`));
      const limit = finished() ? null : agentLimit([err, text, ...results].join("\n"), Date.now());
      if (limit) return reject(limit);
      if (code !== 0 && !finished()) return reject(new Error(`agent exited ${code}: ${(err || text).trim().slice(-400)}`));
      resolve({ costUsd, text: results.length ? results.join("\n\n") : text, sessionId });
    });
    child.stdin.end(prompt);
  });
}

/**
 * How long an agent may run, its progress stages in order, and which tool call puts it on which stage. `resume`: an
 * earlier session to carry on from (a copy of it: --fork-session), which only works from the working directory it ran in.
 * `model`: defaults to AGENT_MODEL.
 */
export interface AgentOptions { timeoutMs: number; stages: readonly string[]; stageOf(tool: string, cmd: string): string | null; resume?: string; model?: string }

/** A generator tool counts when it runs, not when the agent greps or reads its source. */
export const runsTool = (tool: string, cmd: string, dir = "tools"): boolean => new RegExp(`tsx\\s+\\S*${dir}/${tool}\\b`).test(cmd);

function fighterStage(tool: string, cmd: string): string | null {
  const runs = (t: string) => tool === "Bash" && runsTool(t, cmd);
  // latest step first: one command often checks and then deploys
  return runs("deploy") ? "final checks and upload" : runs("check") ? "balance testing"
    : /\.fighter\.js/.test(cmd) && tool === "Write" ? "writing the fighter"
    // the agent opening the cut-out cells means the drawing is done and it's on to the moves
    : tool === "Read" && /\/cells\//.test(cmd) ? "designing the moves"
    : runs("sheet") || (tool === "Bash" && /tools\/wait-sheet\.sh/.test(cmd)) ? "drawing the animation" : null;
}

export function sheetCost(ledger: string): number {
  if (!fs.existsSync(ledger)) return 0;
  return fs.readFileSync(ledger, "utf8").split("\n").filter(Boolean).reduce((sum, l) => sum + (JSON.parse(l).costUsd ?? 0), 0);
}

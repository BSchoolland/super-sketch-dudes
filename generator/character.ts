// The character generator: one agent session (agent.ts) with full tools in its own git worktree, driven by generator/PROMPT.md.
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
import { playerSaid, type CharacterHint } from "../shared/account";
import { GenerationError, runAgent, type GeneratorIO } from "./agent";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const TIMEOUT_MS = Number(process.env.GENERATOR_TIMEOUT_MIN ?? CHARACTER_JOB_MINUTES) * 60_000;

export interface JobSpec { id: string; fighterId: string; playerName: string; hint?: CharacterHint | null }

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
    { cwd: wt, stdio: "ignore", detached: true, env: { ...process.env, GENERATOR_SHEET_LEDGER: path.join(dir, "sheet-cost.jsonl"), GENERATOR_CHARACTER: job.hint?.name ?? "" } });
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
  const notes = (job.hint && playerSaid(job.hint, "says")) || "The player didn't name or describe it.";
  // read per job, so a prompt edit reaches the next character without restarting the worker
  const prompt = fs.readFileSync(path.join(here, "PROMPT.md"), "utf8").replace(/\{\{DRAWING\}\}/g, rel(drawing)).replace(/\{\{WORK\}\}/g, rel(work)).replace(/\{\{ID\}\}/g, job.fighterId).replace("{{NOTES}}", notes);
  fs.writeFileSync(path.join(dir, "prompt.txt"), prompt);
  await io.progress("an agent is making it");

  const result = await runAgent(wt, prompt, dir, io, () => fs.existsSync(path.join(work, "payload.json")), { ...CHARACTER_AGENT, character: job.hint?.name }).finally(() => stopSheet(prep));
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

/** A generator tool counts when it runs, not when the agent greps or reads its source. */
export const runsTool = (tool: string, cmd: string, dir = "tools"): boolean => new RegExp(`tsx\\s+\\S*${dir}/${tool}\\b`).test(cmd);

/** Running it, on a work folder, not reading it. */
const waitsForSheet = (cmd: string): boolean => /tools\/wait-sheet\.sh\s+["']?(\$|\S*work\/)/.test(cmd);

export function fighterStage(tool: string, cmd: string): string | null {
  const runs = (t: string) => tool === "Bash" && runsTool(t, cmd);
  // latest step first: one command often checks and then deploys
  return runs("deploy") ? "final checks and upload" : runs("check") ? "balance testing"
    : tool === "Write" && /\.fighter\.js/.test(cmd) || tool === "Bash" && />\s*\S*\.fighter\.js/.test(cmd) ? "writing the fighter"
    // the agent opening the cut-out cells means the drawing is done and it's on to the moves
    : tool === "Read" && /\/cells\//.test(cmd) || tool === "Bash done" && waitsForSheet(cmd) ? "designing the moves"
    : runs("sheet") || (tool === "Bash" && waitsForSheet(cmd)) ? "drawing the animation" : null;
}

export const CHARACTER_AGENT = { timeoutMs: TIMEOUT_MS, stages: AGENT_STAGES, stageOf: fighterStage };

export function sheetCost(ledger: string): number {
  if (!fs.existsSync(ledger)) return 0;
  return fs.readFileSync(ledger, "utf8").split("\n").filter(Boolean).reduce((sum, l) => sum + (JSON.parse(l).costUsd ?? 0), 0);
}

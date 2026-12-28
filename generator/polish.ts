// The character generator's second pass: a made character gets its own sounds and a taunt, its gameplay untouched.
// One Opus session in a git worktree on POLISH-PROMPT.md, either the character's own first-pass session resumed (it
// already knows the character) or, when this machine no longer has that session, a fresh one briefed from the live
// bundle. polish-deploy writes polish.json, the only thing that leaves the worktree, and the worker checks it again here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { POLISH_JOB_MINUTES } from "../shared/config";
import { playerSaid, type CharacterHint } from "../shared/account";
import type { GeneratedBundle } from "../shared/gen/load";
import { AGENT_MODEL, GenerationError, runAgent, type GeneratorIO } from "./agent";
import { makeWorktree, removeWorktree, runsTool, sheetCost } from "./character";
import { polishGate, workOf } from "./polish-gate";

const here = path.dirname(fileURLToPath(import.meta.url));
const TIMEOUT_MS = Number(process.env.POLISH_TIMEOUT_MIN ?? POLISH_JOB_MINUTES) * 60_000;
const MODEL = process.env.GENERATOR_POLISH_MODEL ?? AGENT_MODEL;

export interface PolishJobSpec {
  id: string;
  fighterId: string;
  /** The first-pass job, whose run folder and session the resumed mode needs. */
  firstPassJobId: string | null;
  attempts: number;
  bundleUrl: string;
  drawingUrl: string;
  name: string | null;
  tagline: string | null;
  description: string | null;
  hint: CharacterHint | null;
}

export interface PolishReport { fighterId: string; mode: "resumed" | "fresh"; why: string; wallMs: number; costUsd: number; imageCostUsd: number; sessionId: string; sounds: string[]; taunt: string[]; notes: string }

/** What the agent is doing, for the job's timeline (players only see that it's still being polished). */
export const POLISH_STAGES = ["drawing the taunt", "finding sounds", "final checks and upload"] as const;

function polishStage(tool: string, cmd: string): string | null {
  const runs = (t: string) => tool === "Bash" && runsTool(t, cmd);
  return runs("polish-deploy") ? "final checks and upload" : runs("sound") ? "finding sounds" : runs("taunt") ? "drawing the taunt" : null;
}

/** Where Claude Code keeps a session run in `cwd` (every character but letters and digits a dash); it purges old ones. */
export function sessionFile(cwd: string, sessionId: string): string {
  const home = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude");
  return path.join(home, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);
}

/** The session to resume and the worktree it ran in, or why there's none (the fresh mode runs then). */
export function resumable(firstPassJobId: string | null, runs: string, worktreeOf: (id: string) => string): { sessionId: string; cwd: string } | { why: string } {
  if (!firstPassJobId) return { why: "no first-pass job on record (a character made elsewhere)" };
  const report = path.join(runs, firstPassJobId, "report.json");
  if (!fs.existsSync(report)) return { why: `no run folder for first-pass job ${firstPassJobId} on this machine` };
  const sessionId = String(JSON.parse(fs.readFileSync(report, "utf8")).sessionId ?? "");
  if (!sessionId) return { why: `first-pass job ${firstPassJobId}'s report has no session id` };
  const cwd = worktreeOf(firstPassJobId);
  const file = sessionFile(cwd, sessionId);
  if (!fs.existsSync(file)) return { why: `session ${sessionId} is gone from ${path.dirname(file)} (Claude Code purges old sessions)` };
  const first = fs.readFileSync(file, "utf8").split("\n").find((l) => l.includes('"cwd"'));
  const ran = first ? JSON.parse(first).cwd : null;
  if (ran !== cwd) return { why: `session ${sessionId} ran in ${ran ?? "an unknown folder"}, not ${cwd}` };
  return { sessionId, cwd };
}

async function download(url: string, to: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  fs.writeFileSync(to, Buffer.from(await res.arrayBuffer()));
}

/** The live bundle, its cells (with a cells.json for them) and the drawing, into `dir`. */
export async function fetchLive(site: string, job: PolishJobSpec, dir: string): Promise<GeneratedBundle> {
  // fighter URLs stored before the game moved to the site root carry its old base
  const at = (u: string) => (/^https?:/.test(u) ? u : `${site}${u.replace(/^\/(?:sketch-battle|play)\/(?=gen\/)/, "/")}`);
  fs.mkdirSync(path.join(dir, "cells"), { recursive: true });
  await download(at(job.bundleUrl), path.join(dir, "bundle.json"));
  const base = JSON.parse(fs.readFileSync(path.join(dir, "bundle.json"), "utf8")) as GeneratedBundle;
  for (const [c, u] of Object.entries(base.sprite.cells)) await download(at(u), path.join(dir, "cells", `${c}.png`));
  await download(at(job.drawingUrl), path.join(dir, "drawing.png"));
  const meta = spawnSync("python3", [path.join(here, "img", "cells_json.py"), path.join(dir, "cells"), String(base.sprite.px), String(base.sprite.feetPx), String(base.sprite.heightPx)], { encoding: "utf8" });
  if (meta.status !== 0) throw new Error(`cells.json: ${meta.stderr.trim()}`);
  return base;
}

export async function runPolish(job: PolishJobSpec, live: string, dir: string, runs: string, io: GeneratorIO): Promise<{ payload: unknown; report: PolishReport }> {
  const t0 = Date.now();
  const base = JSON.parse(fs.readFileSync(path.join(live, "bundle.json"), "utf8")) as GeneratedBundle;
  const worktreeOf = (id: string) => path.join(path.resolve(here, ".."), "..", "generator-worktrees", id);
  // A resumed session re-reads the whole first pass every turn: about 7x a fresh one. POLISH_MODE=auto resumes when it can.
  const forced = process.env.POLISH_MODE ?? "fresh";
  if (forced !== "auto" && forced !== "fresh") throw new Error(`POLISH_MODE must be auto or fresh, not ${forced}`);
  const r = forced === "fresh" ? { why: "POLISH_MODE is fresh" } : resumable(job.firstPassJobId, runs, worktreeOf);
  const mode = "sessionId" in r ? "resumed" : "fresh";
  const resume = "sessionId" in r ? r.sessionId : undefined, why = "why" in r ? r.why : "";
  io.log(resume ? `resuming first-pass session ${resume}` : `FRESH SESSION (nothing to resume): ${why}`);
  const wt = makeWorktree(mode === "resumed" ? job.firstPassJobId! : `polish-${job.id}`);
  const work = path.join(wt, "generator", "work", job.fighterId);
  fs.mkdirSync(path.join(work, "base"), { recursive: true });
  fs.copyFileSync(path.join(live, "bundle.json"), path.join(work, "base", "bundle.json"));
  fs.copyFileSync(path.join(live, "drawing.png"), path.join(work, "drawing.png"));
  fs.writeFileSync(path.join(work, `${job.fighterId}.fighter.js`), base.source);
  fs.cpSync(path.join(live, "cells"), path.join(work, "cells"), { recursive: true });
  fs.mkdirSync(path.join(work, "sfx"), { recursive: true });

  const rel = path.relative(wt, work);
  const said = job.hint ? playerSaid(job.hint, "said") || "The player didn't name or describe it." : "What the player typed about it isn't on record.";
  // read per job, so a prompt edit reaches the next pass without restarting the worker
  const read = (f: string) => fs.readFileSync(path.join(here, f), "utf8");
  const prompt = (read(mode === "resumed" ? "POLISH-RESUMED.md" : "POLISH-FRESH.md") + "\n" + (base.sounds ? read("POLISH-REDO.md") + "\n" : "") + read("POLISH-PROMPT.md"))
    .replace(/\{\{WORK\}\}/g, rel).replace(/\{\{ID\}\}/g, job.fighterId)
    .replace(/\{\{NAME\}\}/g, job.name ?? "?").replace(/\{\{TAGLINE\}\}/g, job.tagline ?? "").replace(/\{\{DESCRIPTION\}\}/g, job.description ?? "")
    .replace("{{NOTES}}", said);
  fs.writeFileSync(path.join(dir, "prompt.txt"), prompt);
  await io.progress("an agent is on it");

  const payloadFile = path.join(work, "polish.json");
  try {
    const result = await runAgent(wt, prompt, dir, io, () => fs.existsSync(payloadFile),
      { timeoutMs: TIMEOUT_MS, stages: POLISH_STAGES, stageOf: polishStage, resume, model: MODEL, character: job.name ?? undefined });
    fs.writeFileSync(path.join(dir, "agent-final.txt"), result.text);
    // keep what it made, payload or not
    for (const f of ["polish.json", `${job.fighterId}.fighter.js`]) if (fs.existsSync(path.join(work, f))) fs.copyFileSync(path.join(work, f), path.join(dir, f));
    for (const d of ["sfx", "cells", "clip"]) if (fs.existsSync(path.join(work, d))) fs.cpSync(path.join(work, d), path.join(dir, d), { recursive: true });
    if (!fs.existsSync(payloadFile)) throw new GenerationError(`the agent finished without deploying: ${result.text.trim().slice(0, 300)}`);
    // the agent ran polish-deploy in its own checkout: the same gate again, on the live bundle as fetched here
    const gate = await polishGate(workOf(work, job.fighterId, JSON.parse(fs.readFileSync(path.join(live, "bundle.json"), "utf8"))), { requireTaunt: false });
    if (gate.problems.length) throw new GenerationError(`what the agent left doesn't pass the gate: ${gate.problems.join("; ")}`);
    const payload = JSON.parse(fs.readFileSync(payloadFile, "utf8"));
    if (payload.source !== gate.bundle.source) throw new GenerationError("polish.json's module isn't the fighter file the gate passed");
    const report: PolishReport = {
      fighterId: job.fighterId, mode, why, wallMs: Date.now() - t0, costUsd: result.costUsd, imageCostUsd: sheetCost(path.join(dir, "sheet-cost.jsonl")),
      sessionId: result.sessionId, sounds: Object.keys(payload.sounds ?? {}), taunt: Object.keys(payload.cells ?? {}), notes: result.text.slice(0, 2000),
    };
    fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify(report, null, 1));
    return { payload: { ...payload, report: { ...payload.report, run: report } }, report };
  } finally {
    removeWorktree(wt);
  }
}

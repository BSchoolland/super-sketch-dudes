// The map generator: one Opus session with full tools in its own git worktree, driven by generator/MAP-PROMPT.md. It traces
// the maker's strokes into art, writes the map's stage and draw modules, checks and watches it play, and deploys it
// with generator/map-tools; deploy writes payload.json, which is the only thing that leaves the worktree.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MAP_JOB_MINUTES } from "../shared/config";
import { claudeCode, GenerationError, runAgent, type GeneratorIO } from "./agent";
import { makeWorktree, removeWorktree, runsTool } from "./character";

const here = path.dirname(fileURLToPath(import.meta.url));
const TIMEOUT_MS = Number(process.env.MAP_GENERATOR_TIMEOUT_MIN ?? MAP_JOB_MINUTES) * 60_000;

export interface MapJobSpec { id: string; mapId: string; name: string; description: string; playerName: string; attempts: number; moderated: boolean }
export interface MapPayload { name: string; files: Record<string, string>; report: MapReport }
export interface MapReport { mapId: string; name: string; wallMs: number; costUsd: number; sessionId: string; check: unknown; notes: string }

/** What the maker sees while their map is made, in order. */
export const MAP_STAGES = ["reading the drawing", "tracing the drawing", "drawing what's missing", "building the map", "watching it play", "final checks and upload"] as const;

function mapStage(tool: string, cmd: string): string | null {
  const bash = tool === "Bash";
  // latest step first: one command often checks and then deploys
  if (bash && runsTool("deploy", cmd, "map-tools")) return "final checks and upload";
  if (bash && runsTool("clip", cmd, "map-tools")) return "watching it play";
  if ((tool === "Write" || tool === "Edit") && /\/map\/(stage|draw)\.js$/.test(cmd)) return "building the map";
  if (bash && runsTool("image", cmd, "map-tools")) return "drawing what's missing";
  if (bash && /map-tools\/art\.py\b/.test(cmd)) return "tracing the drawing";
  if (tool === "Read" && /\/(drawing|markup)\.png$/.test(cmd)) return "reading the drawing";
  return null;
}

/** The maker's words as the prompt gives them: their description, and every text they wrote on the notes layer. */
export function notesLine(description: string, strokes: { texts: { text: string }[] }): string {
  const t = strokes.texts.map((x) => x.text.trim()).filter(Boolean);
  const said = description.trim() ? `They describe it: "${description.trim()}"` : "They didn't describe it.";
  return `${said} ${t.length ? `They wrote on it: ${t.map((x) => `"${x}"`).join(", ")} (\`{{WORK}}/art/notes.txt\` says where, once you've run art.py).` : "They didn't write anything on it."}`;
}

export async function runMap(job: MapJobSpec, inputs: { drawing: string; markup: string; strokes: string }, dir: string, io: GeneratorIO): Promise<MapPayload> {
  const t0 = Date.now();
  fs.mkdirSync(dir, { recursive: true });
  const wt = makeWorktree(job.id);
  const work = path.join(wt, "generator", "work", job.mapId);
  fs.mkdirSync(work, { recursive: true });
  fs.copyFileSync(inputs.drawing, path.join(work, "drawing.png"));
  fs.copyFileSync(inputs.markup, path.join(work, "markup.png"));
  fs.copyFileSync(inputs.strokes, path.join(work, "strokes.json"));
  const strokes = JSON.parse(fs.readFileSync(inputs.strokes, "utf8")) as { size: [number, number]; texts: { text: string }[] };
  const rel = path.relative(wt, work);
  // read per job, so a prompt edit reaches the next map without restarting the worker
  const prompt = fs.readFileSync(path.join(here, "MAP-PROMPT.md"), "utf8")
    .replace("{{NOTES}}", notesLine(job.description ?? "", strokes))
    .replace(/\{\{WORK\}\}/g, rel).replace(/\{\{ID\}\}/g, job.mapId).replace(/\{\{NAME\}\}/g, job.name.replace(/"/g, "'"))
    .replace(/\{\{PAD\}\}/g, `${strokes.size[0]}x${strokes.size[1]}`);
  fs.writeFileSync(path.join(dir, "prompt.txt"), prompt);
  await io.progress(MAP_STAGES[0]);

  const payloadFile = path.join(work, "payload.json");
  const result = await runAgent(wt, prompt, dir, io, () => fs.existsSync(payloadFile), { timeoutMs: TIMEOUT_MS, stages: MAP_STAGES, stageOf: mapStage, harness: claudeCode });
  fs.writeFileSync(path.join(dir, "agent-final.txt"), result.text);
  if (!fs.existsSync(payloadFile)) throw new GenerationError(`the agent finished without deploying: ${result.text.trim().slice(0, 300)}`);
  const p = JSON.parse(fs.readFileSync(payloadFile, "utf8")) as { name: string; files: Record<string, string>; report?: { check?: unknown } };
  // keep everything it made: the map, its clips, its art working files
  fs.cpSync(work, path.join(dir, "work"), { recursive: true });
  removeWorktree(wt);

  const report: MapReport = { mapId: job.mapId, name: p.name, wallMs: Date.now() - t0, costUsd: result.costUsd, sessionId: result.sessionId, check: p.report?.check, notes: result.text.slice(0, 4000) };
  fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify(report, null, 1));
  return { name: p.name, files: p.files, report };
}

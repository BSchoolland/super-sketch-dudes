// The generator worker: polls the site for character jobs, runs the character generator, posts the fighter back; for
// names players asked for, which its judges decide; for maps; and for made characters' second passes (their sounds and taunt).
// Usage: npx tsx generator/worker.ts   (SITE, GENERATOR_TOKEN, OPENAI_API_KEY from the env, generator/.env or ~/.config/sketch-generator/env)
import "./load-env";
import { reach } from "./reach";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pollMaps } from "./map-worker";
import { pollPolish } from "./polish-worker";
import { abandonCharacter, prepareCharacter, runCharacter, stopSheet, type JobSpec, type PreparedCharacter } from "./character";
import { ClaimPause, endUnmade } from "./claim-pause";
import { draining, drainCounts } from "./drain";
import { moderate, moderateName, ModerationUnavailable } from "./moderate";
import { alertFlagged, alertFlaggedName, alertUnavailable, checkAlertConfig, queueReview, tellBen, type Submission } from "./mod-alerts";

const SITE = (process.env.SITE ?? "").replace(/\/$/, "");
const TOKEN = process.env.GENERATOR_TOKEN ?? "";
if (!SITE || !TOKEN) throw new Error("SITE and GENERATOR_TOKEN must be set (env, generator/.env or ~/.config/sketch-generator/env)");
if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY must be set (generator/.env)");
checkAlertConfig();
const CONCURRENCY = Number(process.env.GENERATOR_CONCURRENCY ?? 6);
const POLL_MS = 2000;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNS = path.join(HERE, "runs");

// Before the rename the runs and work folders were forge/runs and forge/work (pass 2 resumes sessions found in runs,
// BenBot's nightly spend report reads them): they move here, with a symlink left at the old path. Drop with the forge/ shims.
for (const dir of ["runs", "work"]) {
  const old = path.join(HERE, "..", "forge", dir), now = path.join(HERE, dir);
  if (!fs.existsSync(old) || fs.lstatSync(old).isSymbolicLink()) continue;
  if (fs.existsSync(now)) throw new Error(`${old} and ${now} both exist: move what's in ${old} into ${now}, then start again`);
  fs.renameSync(old, now);
  fs.symlinkSync(path.join("..", "generator", dir), old);
  console.log(`moved ${old} to ${now} (a symlink stays at the old path)`);
}

const stamp = () => new Date().toISOString().slice(11, 19);
const log = (tag: string, line: string) => console.log(`${stamp()} [${tag}] ${line}`);

/** The site's worker API. Polls are tried once (their loop tries again anyway); the rest wait out a short outage (reach.ts): a 40 s one used to stop a job five minutes into its agent run. */
async function api(p: string, init?: RequestInit, patient = true): Promise<Response> {
  const go = () => fetch(`${SITE}/api/worker${p}`, { ...init, headers: { "x-generator-token": TOKEN, "content-type": "application/json", ...(init?.headers ?? {}) } });
  return reach(go, `${init?.method ?? "GET"} ${p}`, (line) => log("site", line), patient ? undefined : []);
}
async function post(p: string, body: unknown): Promise<Response> {
  const res = await api(p, { method: "POST", body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`POST ${p}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res;
}

/** Shut while the generator agent's account is out of usage (claim-pause.ts). */
const pause = new ClaimPause();

/** Jobs this worker is on right now, so a job handed out twice (a server that lost track) isn't run twice. */
const active = new Set<string>();

type Claimed = JobSpec & { attempts: number; moderated: boolean };

async function handle(job: Claimed): Promise<void> {
  const tag = job.fighterId;
  if (active.has(job.id)) { log(tag, `claimed job ${job.id} again (attempt ${job.attempts}) while still running it: carrying on with the one in progress`); return; }
  active.add(job.id);
  const dir = path.join(RUNS, job.id);
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  log(tag, `claimed job ${job.id} for ${job.playerName} (attempt ${job.attempts})`);
  let prep: PreparedCharacter | undefined;
  try {
    const res = await api(`/jobs/${job.id}/drawing.png`);
    if (!res.ok) throw new Error(`drawing download: HTTP ${res.status}`);
    const drawing = path.join(dir, "drawing.png");
    fs.writeFileSync(drawing, Buffer.from(await res.arrayBuffer()));
    // the sheet draws while the judges look; a blocked drawing's sheet is thrown away
    prep = prepareCharacter(job, drawing, dir);
    const verdict = job.moderated ? "judged" : await moderated(job, drawing, dir);
    if (verdict === "blocked") { abandonCharacter(prep); return; }
    const payload = await runCharacter(job, prep, dir, {
      progress: async (stage) => { await post(`/jobs/${job.id}/progress`, { stage }); },
      log: (line) => log(tag, line),
    });
    await post(`/jobs/${job.id}/complete`, payload);
    if (verdict === "unjudged") await queueReview(submissionOf(job, drawing)).catch((e) => log(tag, `REVIEW QUEUE FAILED: ${e instanceof Error ? e.message : String(e)}`));
    log(tag, `DONE ${payload.name} in ${((Date.now() - t0) / 1000).toFixed(0)}s, agent $${payload.report.costUsd.toFixed(2)}, sheets $${payload.report.sheetCostUsd.toFixed(2)}`);
  } catch (e) {
    fs.writeFileSync(path.join(dir, "error.txt"), e instanceof Error ? e.stack ?? e.message : String(e));
    const paused = await endUnmade({ post, log }, job, e, pause, Math.round((Date.now() - t0) / 1000));
    if (paused) await tellBen(`⏸️ the generator agent is out of usage (${paused.until ? "it resets" : "no reset time given, trying again"} <t:${Math.floor(pause.until / 1000)}:R>): drawings wait in line until then`)
      .catch((err) => log(tag, `ALERT FAILED (out of usage): ${err instanceof Error ? err.message : String(err)}`));
  } finally {
    if (prep) stopSheet(prep);
    active.delete(job.id);
  }
}

const submissionOf = (job: Claimed, drawing: string): Submission => ({ jobId: job.id, fighterId: job.fighterId, playerName: job.playerName, name: job.hint?.name ?? "", drawing });

/** Runs the judges. Judges that can't run let the character through, loudly ("unjudged"). */
async function moderated(job: Claimed, drawing: string, dir: string): Promise<"judged" | "blocked" | "unjudged"> {
  const tag = job.fighterId;
  const s = submissionOf(job, drawing);
  const alert = (what: string, p: Promise<void>) => p.catch((e) => log(tag, `ALERT FAILED (${what}): ${e instanceof Error ? e.message : String(e)}`));
  await post(`/jobs/${job.id}/progress`, { stage: "auto moderator" });
  let judgements;
  try { judgements = await moderate(drawing, s.name, dir); } catch (e) {
    if (!(e instanceof ModerationUnavailable)) throw e;
    log(tag, `MODERATION UNAVAILABLE, making it unjudged: ${e.message}`);
    await alert("unavailable", alertUnavailable(s, e.message));
    return "unjudged";
  }
  const d = (await (await post(`/jobs/${job.id}/moderation`, judgements)).json()) as { blocked: boolean; held: boolean; before: number; after: number };
  log(tag, `moderation: harsh ${judgements.harsh.verdict}, lenient ${judgements.lenient.verdict}, reputation ${d.before} -> ${d.after}${d.blocked ? ": BLOCKED" : d.held ? ": held out of Community" : ""}`);
  if (judgements.harsh.verdict !== "pass" || judgements.lenient.verdict !== "pass") await alert("flagged", alertFlagged(s, judgements, d));
  return d.blocked ? "blocked" : "judged";
}

interface NameClaim { id: string; name: string; player: string; playerName: string | null }
/** Names judged at once: each is two judges, beside the drawings' own. */
const NAME_CONCURRENCY = 2;
/** After the judges couldn't run, names wait this long before the next try. */
const NAMES_BACKOFF_MS = 5 * 60_000;
let namesDown = false, namesDownUntil = 0;

/** Judges a name; nothing is approved without both judges, so judges that can't run put it back to wait. */
async function judgeName(n: NameClaim): Promise<void> {
  const t0 = Date.now();
  let j;
  try { j = await moderateName(n.name, path.join(RUNS, "names", n.id)); } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    log("names", `JUDGES UNAVAILABLE for "${n.name}", it waits: ${why}`);
    await post(`/names/${n.id}/release`, { error: why });
    namesDownUntil = Date.now() + NAMES_BACKOFF_MS;
    if (namesDown) return;
    namesDown = true;
    await tellBen(`⚠️ the judges couldn't check a player name, so names are waiting (retrying every ${NAMES_BACKOFF_MS / 60_000} min): \`${why.slice(0, 300)}\``)
      .catch((err) => log("names", `ALERT FAILED (unavailable): ${err instanceof Error ? err.message : String(err)}`));
    return;
  }
  namesDown = false;
  const d = (await (await post(`/names/${n.id}/verdict`, j)).json()) as { blocked: boolean; held: boolean; before: number; after: number };
  log("names", `"${n.name}" for ${n.playerName}: harsh ${j.harsh.verdict}, lenient ${j.lenient.verdict} in ${((Date.now() - t0) / 1000).toFixed(0)}s, reputation ${d.before} -> ${d.after}${d.blocked ? ": REFUSED" : ""}`);
  if (j.harsh.verdict !== "pass" || j.lenient.verdict !== "pass") await alertFlaggedName(n, j, d).catch((e) => log("names", `ALERT FAILED (flagged): ${e instanceof Error ? e.message : String(e)}`));
}

/** Names never wait behind character jobs: their own loop, judges and slots. */
async function pollNames(): Promise<void> {
  let judging = 0;
  drainCounts(() => judging);
  for (;;) {
    if (draining || judging >= NAME_CONCURRENCY || Date.now() < namesDownUntil) { await sleep(500); continue; }
    let n: NameClaim | null = null;
    try {
      const res = await api("/names/next", undefined, false);
      if (res.status === 200) n = await res.json();
      else if (res.status !== 204) log("names", `poll: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    } catch (e) {
      log("names", `poll failed: ${(e as Error).message}`);
    }
    if (!n) { await sleep(POLL_MS); continue; }
    judging++;
    const claim = n;
    void judgeName(claim)
      .catch((e) => log("names", `FAILED judging "${claim.name}": ${e instanceof Error ? e.stack ?? e.message : String(e)}`))
      .finally(() => judging--);
  }
}

let running = 0;
drainCounts(() => running);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
log("characters", `polling ${SITE} with ${CONCURRENCY} slots, and for names, maps and second passes`);
void pollNames();
void pollMaps({ api, post, log, runs: RUNS, pause });
void pollPolish({ site: SITE, api, post, log, runs: RUNS, pause });
for (;;) {
  if (draining || running >= CONCURRENCY || !pause.open(Date.now())) { await sleep(500); continue; }
  let job: Claimed | null = null;
  try {
    const res = await api("/jobs/next", undefined, false);
    if (res.status === 200) job = await res.json();
    else if (res.status !== 204) log("characters", `poll: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  } catch (e) {
    log("characters", `poll failed: ${(e as Error).message}`);
  }
  if (!job) { await sleep(POLL_MS); continue; }
  running++;
  void handle(job).finally(() => running--);
}

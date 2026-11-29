// The map half of the forge worker: claims map jobs, has the judges look at the map, runs the map forge, posts the
// map back. Its own loop and slots beside the character forge's, so a long map never holds up a character.
import fs from "node:fs";
import path from "node:path";
import { ForgeError } from "./forge";
import { runMapForge, type MapJobSpec } from "./map-forge";
import { moderateMap, ModerationUnavailable } from "./moderate";
import { alertFlagged, alertUnavailable, queueReview, type Submission } from "./mod-alerts";

export interface MapWorkerIO {
  api(p: string, init?: RequestInit, patient?: boolean): Promise<Response>;
  post(p: string, body: unknown): Promise<Response>;
  log(tag: string, line: string): void;
  runs: string;
}

/** One map at a time by default: a map run is long, and it's a developer tool for now. */
const MAP_CONCURRENCY = Number(process.env.MAP_FORGE_CONCURRENCY ?? 1);
const POLL_MS = 5000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const active = new Set<string>();

async function handle(io: MapWorkerIO, job: MapJobSpec): Promise<void> {
  const tag = job.mapId;
  if (active.has(job.id)) { io.log(tag, `claimed ${job.id} again while still on it: carrying on with the one in progress`); return; }
  active.add(job.id);
  const dir = path.join(io.runs, "maps", job.id);
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  io.log(tag, `claimed map ${job.name} for ${job.playerName} (attempt ${job.attempts})`);
  try {
    const files: Record<string, string> = {};
    for (const f of ["drawing.png", "markup.png", "strokes.json"]) {
      const res = await io.api(`/map-jobs/${job.id}/${f}`);
      if (!res.ok) throw new Error(`${f} download: HTTP ${res.status}`);
      files[f] = path.join(dir, f);
      fs.writeFileSync(files[f], Buffer.from(await res.arrayBuffer()));
    }
    // the judges read the description as well as every note written on it
    const notes = [...(job.description ? [job.description] : []), ...(JSON.parse(fs.readFileSync(files["strokes.json"], "utf8")) as { texts: { text: string }[] }).texts.map((t) => t.text)];
    const submission: Submission = { jobId: job.id, fighterId: job.mapId, playerName: job.playerName, name: job.name, drawing: files["markup.png"] };
    let verdict: "judged" | "blocked" | "unjudged" = "judged";
    if (!job.moderated) {
      await io.post(`/map-jobs/${job.id}/progress`, { stage: "being judged" });
      try {
        const j = await moderateMap(files["markup.png"], job.name, notes, dir);
        const d = (await (await io.post(`/map-jobs/${job.id}/moderation`, j)).json()) as { blocked: boolean; held: boolean; before: number; after: number };
        io.log(tag, `moderation: harsh ${j.harsh.verdict}, lenient ${j.lenient.verdict}, reputation ${d.before} -> ${d.after}${d.blocked ? ": BLOCKED" : ""}`);
        if (j.harsh.verdict !== "pass" || j.lenient.verdict !== "pass") await alertFlagged(submission, j, d).catch((e) => io.log(tag, `ALERT FAILED (flagged): ${e instanceof Error ? e.message : String(e)}`));
        if (d.blocked) verdict = "blocked";
      } catch (e) {
        if (!(e instanceof ModerationUnavailable)) throw e;
        // like characters: judges that can't run let it through, loudly, and it's reviewed afterwards
        io.log(tag, `MODERATION UNAVAILABLE, making it unjudged: ${e.message}`);
        await alertUnavailable(submission, e.message).catch((err) => io.log(tag, `ALERT FAILED (unavailable): ${err instanceof Error ? err.message : String(err)}`));
        verdict = "unjudged";
      }
    }
    if (verdict === "blocked") return;
    const payload = await runMapForge(job, { drawing: files["drawing.png"], markup: files["markup.png"], strokes: files["strokes.json"] }, dir, {
      progress: async (stage) => { await io.post(`/map-jobs/${job.id}/progress`, { stage }); },
      log: (line) => io.log(tag, line),
    });
    await io.post(`/map-jobs/${job.id}/complete`, payload);
    if (verdict === "unjudged") await queueReview(submission).catch((e) => io.log(tag, `REVIEW QUEUE FAILED: ${e instanceof Error ? e.message : String(e)}`));
    io.log(tag, `DONE map ${payload.name} in ${((Date.now() - t0) / 1000).toFixed(0)}s, agent $${payload.report.costUsd.toFixed(2)}`);
  } catch (e) {
    const msg = e instanceof ForgeError ? e.message : `something broke: ${e instanceof Error ? e.message : String(e)}`;
    fs.writeFileSync(path.join(dir, "error.txt"), e instanceof Error ? e.stack ?? e.message : String(e));
    io.log(tag, `FAILED after ${((Date.now() - t0) / 1000).toFixed(0)}s: ${msg}`);
    await io.post(`/map-jobs/${job.id}/fail`, { error: msg }).catch((err) => io.log(tag, `could not report the failure: ${err.message}`));
  } finally {
    active.delete(job.id);
  }
}

/** The map loop: never behind the character loop, never in its slots. */
export async function pollMaps(io: MapWorkerIO): Promise<void> {
  let running = 0;
  for (;;) {
    if (running >= MAP_CONCURRENCY) { await sleep(500); continue; }
    let job: MapJobSpec | null = null;
    try {
      const res = await io.api("/map-jobs/next", undefined, false);
      if (res.status === 200) job = await res.json();
      else if (res.status !== 204) io.log("maps", `poll: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    } catch (e) {
      io.log("maps", `poll failed: ${(e as Error).message}`);
    }
    if (!job) { await sleep(POLL_MS); continue; }
    running++;
    const claim = job;
    void handle(io, claim).finally(() => running--);
  }
}

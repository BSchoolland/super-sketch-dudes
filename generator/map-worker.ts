// The map half of the generator worker: claims map jobs, has the judges look at the map, runs the map generator, posts the
// map back. Its own loop and slots beside the character generator's, so a long map never holds up a character; the
// site hands out map jobs only while the character generator isn't resting, and each spends its weekly budget.
import fs from "node:fs";
import path from "node:path";
import { endUnmade, type ClaimPause } from "./claim-pause";
import { runMap, type MapJobSpec } from "./map";
import { draining, drainCounts } from "./drain";
import { moderateMap, ModerationUnavailable } from "./moderate";
import { alertFlagged, tellBen, type Submission } from "./mod-alerts";

/** `pause`: the character loop's, shared: an agent account out of usage stops both. */
export interface MapWorkerIO {
  api(p: string, init?: RequestInit, patient?: boolean): Promise<Response>;
  post(p: string, body: unknown): Promise<Response>;
  log(tag: string, line: string): void;
  runs: string;
  pause: ClaimPause;
}

/** Maps at once: each is a 10-15 minute Opus session out of the characters' subscription, so maps never crowd them out. */
const MAP_CONCURRENCY = Number(process.env.MAP_GENERATOR_CONCURRENCY ?? 2);
const POLL_MS = 5000;
/** After the judges couldn't run, maps wait this long before the next claim: none is made unjudged. */
const JUDGES_BACKOFF_MS = 5 * 60_000;
let judgesDownUntil = 0, judgesDown = false;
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
    if (!job.moderated) {
      await io.post(`/map-jobs/${job.id}/progress`, { stage: "being judged" });
      let j;
      try { j = await moderateMap(files["markup.png"], job.name, notes, dir); } catch (e) {
        if (!(e instanceof ModerationUnavailable)) throw e;
        // other players see a map, so unlike a character none is made unchecked: it waits for the judges
        io.log(tag, `JUDGES UNAVAILABLE, back in line: ${e.message}`);
        await io.post(`/map-jobs/${job.id}/release`, {});
        judgesDownUntil = Date.now() + JUDGES_BACKOFF_MS;
        if (!judgesDown) {
          judgesDown = true;
          await tellBen(`⚠️ the judges couldn't check a map, so maps are waiting (retrying every ${JUDGES_BACKOFF_MS / 60_000} min): \`${e.message.slice(0, 300)}\``)
            .catch((err) => io.log(tag, `ALERT FAILED (unavailable): ${err instanceof Error ? err.message : String(err)}`));
        }
        return;
      }
      judgesDown = false;
      const d = (await (await io.post(`/map-jobs/${job.id}/moderation`, j)).json()) as { blocked: boolean; held: boolean; before: number; after: number };
      io.log(tag, `moderation: harsh ${j.harsh.verdict}, lenient ${j.lenient.verdict}, reputation ${d.before} -> ${d.after}${d.blocked ? ": BLOCKED" : d.held ? ": held out of other players' rooms" : ""}`);
      if (j.harsh.verdict !== "pass" || j.lenient.verdict !== "pass") await alertFlagged(submission, j, d).catch((e) => io.log(tag, `ALERT FAILED (flagged): ${e instanceof Error ? e.message : String(e)}`));
      if (d.blocked) return;
    }
    const payload = await runMap(job, { drawing: files["drawing.png"], markup: files["markup.png"], strokes: files["strokes.json"] }, dir, {
      progress: async (stage) => { await io.post(`/map-jobs/${job.id}/progress`, { stage }); },
      log: (line) => io.log(tag, line),
    });
    await io.post(`/map-jobs/${job.id}/complete`, payload);
    io.log(tag, `DONE map ${payload.name} in ${((Date.now() - t0) / 1000).toFixed(0)}s, agent $${payload.report.costUsd.toFixed(2)}`);
  } catch (e) {
    fs.writeFileSync(path.join(dir, "error.txt"), e instanceof Error ? e.stack ?? e.message : String(e));
    const paused = await endUnmade(io, { id: job.id, fighterId: tag }, e, io.pause, Math.round((Date.now() - t0) / 1000), Date.now(), "map-jobs");
    if (paused) await tellBen(`⏸️ the generator agent is out of usage (${paused.until ? "it resets" : "no reset time given, trying again"} <t:${Math.floor(io.pause.until / 1000)}:R>): maps wait in line until then`)
      .catch((err) => io.log(tag, `ALERT FAILED (out of usage): ${err instanceof Error ? err.message : String(err)}`));
  } finally {
    active.delete(job.id);
  }
}

/** The map loop: never behind the character loop, never in its slots. */
export async function pollMaps(io: MapWorkerIO): Promise<void> {
  let running = 0;
  drainCounts(() => running);
  for (;;) {
    if (draining || running >= MAP_CONCURRENCY || !io.pause.open(Date.now()) || Date.now() < judgesDownUntil) { await sleep(500); continue; }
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

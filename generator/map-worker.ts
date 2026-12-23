// The map half of the generator worker: claims map jobs, has the judges look at the map, runs the map generator, posts the
// map back. Its own loop and slots beside the character generator's, so a long map never holds up a character; the
// site hands out map jobs only while the character generator isn't resting, and each spends its weekly budget.
import fs from "node:fs";
import path from "node:path";
import { endUnmade } from "./claim-pause";
import { claimLoop, type WorkerIO } from "./claims";
import { runMap, type MapJobSpec } from "./map";
import { moderateMap, ModerationUnavailable } from "./moderate";
import { alertFlagged, alertOutOfUsage, sendAlert, tellBen, type JudgeOutcome, type Submission } from "./mod-alerts";

/** Maps at once: each is a 10-15 minute Opus session out of the characters' subscription, so maps never crowd them out. */
const MAP_CONCURRENCY = Number(process.env.MAP_GENERATOR_CONCURRENCY ?? 2);
/** After the judges couldn't run, maps wait this long before the next claim: none is made unjudged. */
const JUDGES_BACKOFF_MS = 5 * 60_000;
let judgesDownUntil = 0, judgesDown = false;

async function handle(io: WorkerIO, job: MapJobSpec): Promise<void> {
  const tag = job.mapId;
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
          await sendAlert(io, tag, "unavailable", tellBen(`⚠️ the judges couldn't check a map, so maps are waiting (retrying every ${JUDGES_BACKOFF_MS / 60_000} min): \`${e.message.slice(0, 300)}\``));
        }
        return;
      }
      judgesDown = false;
      const d = (await (await io.post(`/map-jobs/${job.id}/moderation`, j)).json()) as JudgeOutcome;
      io.log(tag, `moderation: harsh ${j.harsh.verdict}, lenient ${j.lenient.verdict}, reputation ${d.before} -> ${d.after}${d.blocked ? ": BLOCKED" : d.held ? ": held out of other players' rooms" : ""}`);
      if (j.harsh.verdict !== "pass" || j.lenient.verdict !== "pass") await sendAlert(io, tag, "flagged", alertFlagged(submission, j, d));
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
    if (paused) await sendAlert(io, tag, "out of usage", alertOutOfUsage("maps", paused.until, io.pause.until));
  }
}

export const pollMaps = (io: WorkerIO): Promise<never> => claimLoop<MapJobSpec>(io, {
  name: "maps", next: "/map-jobs/next", slots: MAP_CONCURRENCY, pollMs: 5000,
  held: () => !io.pause.open(Date.now()) || Date.now() < judgesDownUntil,
  run: (job) => handle(io, job),
});

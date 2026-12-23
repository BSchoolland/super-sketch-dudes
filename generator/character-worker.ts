// The character half of the generator worker: claims a drawing, has the judges look at it while its sheet draws, runs the
// character generator, posts the fighter back.
import fs from "node:fs";
import path from "node:path";
import { abandonCharacter, prepareCharacter, runCharacter, stopSheet, type JobSpec, type PreparedCharacter } from "./character";
import { endUnmade } from "./claim-pause";
import { claimLoop, type WorkerIO } from "./claims";
import { alertFlagged, alertOutOfUsage, alertUnavailable, queueReview, sendAlert, type JudgeOutcome, type Submission } from "./mod-alerts";
import { moderate, ModerationUnavailable } from "./moderate";

type Claimed = JobSpec & { attempts: number; moderated: boolean };

const submissionOf = (job: Claimed, drawing: string): Submission => ({ jobId: job.id, fighterId: job.fighterId, playerName: job.playerName, name: job.hint?.name ?? "", drawing });

/** Runs the judges. Judges that can't run let the character through, loudly ("unjudged"). */
async function moderated(io: WorkerIO, job: Claimed, drawing: string, dir: string): Promise<"judged" | "blocked" | "unjudged"> {
  const tag = job.fighterId;
  const s = submissionOf(job, drawing);
  await io.post(`/jobs/${job.id}/progress`, { stage: "auto moderator" });
  let judgements;
  try { judgements = await moderate(drawing, s.name, dir); } catch (e) {
    if (!(e instanceof ModerationUnavailable)) throw e;
    io.log(tag, `MODERATION UNAVAILABLE, making it unjudged: ${e.message}`);
    await sendAlert(io, tag, "unavailable", alertUnavailable(s, e.message));
    return "unjudged";
  }
  const d = (await (await io.post(`/jobs/${job.id}/moderation`, judgements)).json()) as JudgeOutcome;
  io.log(tag, `moderation: harsh ${judgements.harsh.verdict}, lenient ${judgements.lenient.verdict}, reputation ${d.before} -> ${d.after}${d.blocked ? ": BLOCKED" : d.held ? ": held out of Community" : ""}`);
  if (judgements.harsh.verdict !== "pass" || judgements.lenient.verdict !== "pass") await sendAlert(io, tag, "flagged", alertFlagged(s, judgements, d));
  return d.blocked ? "blocked" : "judged";
}

async function handle(io: WorkerIO, job: Claimed): Promise<void> {
  const tag = job.fighterId;
  const dir = path.join(io.runs, job.id);
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  io.log(tag, `claimed job ${job.id} for ${job.playerName} (attempt ${job.attempts})`);
  let prep: PreparedCharacter | undefined;
  try {
    const res = await io.api(`/jobs/${job.id}/drawing.png`);
    if (!res.ok) throw new Error(`drawing download: HTTP ${res.status}`);
    const drawing = path.join(dir, "drawing.png");
    fs.writeFileSync(drawing, Buffer.from(await res.arrayBuffer()));
    // the sheet draws while the judges look; a blocked drawing's sheet is thrown away
    prep = prepareCharacter(job, drawing, dir);
    const verdict = job.moderated ? "judged" : await moderated(io, job, drawing, dir);
    if (verdict === "blocked") { abandonCharacter(prep); return; }
    const payload = await runCharacter(job, prep, dir, {
      progress: async (stage) => { await io.post(`/jobs/${job.id}/progress`, { stage }); },
      log: (line) => io.log(tag, line),
    });
    await io.post(`/jobs/${job.id}/complete`, payload);
    if (verdict === "unjudged") await queueReview(submissionOf(job, drawing)).catch((e) => io.log(tag, `REVIEW QUEUE FAILED: ${e instanceof Error ? e.message : String(e)}`));
    io.log(tag, `DONE ${payload.name} in ${((Date.now() - t0) / 1000).toFixed(0)}s, agent $${payload.report.costUsd.toFixed(2)}, sheets $${payload.report.sheetCostUsd.toFixed(2)}`);
  } catch (e) {
    fs.writeFileSync(path.join(dir, "error.txt"), e instanceof Error ? e.stack ?? e.message : String(e));
    const paused = await endUnmade(io, job, e, io.pause, Math.round((Date.now() - t0) / 1000));
    if (paused) await sendAlert(io, tag, "out of usage", alertOutOfUsage("drawings", paused.until, io.pause.until));
  } finally {
    if (prep) stopSheet(prep);
  }
}

export const pollCharacters = (io: WorkerIO, slots: number): Promise<never> => claimLoop<Claimed>(io, {
  name: "characters", next: "/jobs/next", slots, pollMs: 2000,
  held: () => !io.pause.open(Date.now()),
  run: (job) => handle(io, job),
});

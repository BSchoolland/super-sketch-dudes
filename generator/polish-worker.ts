// The second-pass half of the generator worker: claims a made character's second pass, runs it, posts the polished
// version back. Its own loop and slots beside the character and map loops; the site only hands one out while no
// character is waiting, so this never takes the generator from making characters.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { endUnmade } from "./claim-pause";
import { claimLoop, type WorkerIO } from "./claims";
import { fetchLive, runPolish, type PolishJobSpec } from "./polish";

const POLISH_CONCURRENCY = Number(process.env.POLISH_CONCURRENCY ?? 2);
/** generator/live/update.sh leaves this while it waits for a gap to move the worker to a new build: no new second passes till it's gone. */
export const UPDATE_WAITING = path.join(os.homedir(), ".local/state/sketch-generator/update-waiting");

async function handle(io: WorkerIO, site: string, job: PolishJobSpec): Promise<void> {
  const tag = `${job.fighterId} pass 2`;
  const dir = path.join(io.runs, "polish", job.id);
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  const secs = () => Math.round((Date.now() - t0) / 1000);
  io.log(tag, `claimed second pass ${job.id} of ${job.name ?? job.fighterId} (attempt ${job.attempts})`);
  try {
    const live = path.join(dir, "live");
    await fetchLive(site, job, live);
    const { payload, report } = await runPolish(job, live, dir, io.runs, {
      progress: async (stage) => { await io.post(`/polish/${job.id}/progress`, { stage }); },
      log: (line) => io.log(tag, line),
    });
    await io.post(`/polish/${job.id}/complete`, payload);
    io.log(tag, `DONE ${report.mode} in ${secs()}s: ${report.sounds.length} sounds, ${report.taunt.length ? "a taunt" : "no taunt"}, agent $${report.costUsd.toFixed(2)}, images $${report.imageCostUsd.toFixed(2)}`);
  } catch (e) {
    fs.writeFileSync(path.join(dir, "error.txt"), e instanceof Error ? e.stack ?? e.message : String(e));
    await endUnmade(io, { id: job.id, fighterId: tag }, e, io.pause, secs(), Date.now(), "polish");
  }
}

export const pollPolish = (io: WorkerIO, site: string): Promise<never> => claimLoop<PolishJobSpec>(io, {
  name: "polish", next: "/polish/next", slots: POLISH_CONCURRENCY, pollMs: 5000,
  held: () => !io.pause.open(Date.now()) || fs.existsSync(UPDATE_WAITING),
  run: (job) => handle(io, site, job),
});

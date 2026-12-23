// The names half of the generator worker: judges the names players ask for, in its own slots, so a name never waits
// behind a character.
import path from "node:path";
import { claimLoop, type WorkerIO } from "./claims";
import { alertFlaggedName, sendAlert, tellBen, type JudgeOutcome } from "./mod-alerts";
import { moderateName } from "./moderate";

interface NameClaim { id: string; name: string; player: string; playerName: string | null }
/** Names judged at once: each is two judges, beside the drawings' own. */
const NAME_CONCURRENCY = 2;
/** After the judges couldn't run, names wait this long before the next try. */
const JUDGES_BACKOFF_MS = 5 * 60_000;
let judgesDown = false, judgesDownUntil = 0;

/** Judges a name; nothing is approved without both judges, so judges that can't run put it back to wait. */
async function judgeName(io: WorkerIO, n: NameClaim): Promise<void> {
  const t0 = Date.now();
  let j;
  try { j = await moderateName(n.name, path.join(io.runs, "names", n.id)); } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    io.log("names", `JUDGES UNAVAILABLE for "${n.name}", it waits: ${why}`);
    await io.post(`/names/${n.id}/release`, { error: why });
    judgesDownUntil = Date.now() + JUDGES_BACKOFF_MS;
    if (judgesDown) return;
    judgesDown = true;
    await sendAlert(io, "names", "unavailable", tellBen(`⚠️ the judges couldn't check a player name, so names are waiting (retrying every ${JUDGES_BACKOFF_MS / 60_000} min): \`${why.slice(0, 300)}\``));
    return;
  }
  judgesDown = false;
  const d = (await (await io.post(`/names/${n.id}/verdict`, j)).json()) as JudgeOutcome;
  io.log("names", `"${n.name}" for ${n.playerName}: harsh ${j.harsh.verdict}, lenient ${j.lenient.verdict} in ${((Date.now() - t0) / 1000).toFixed(0)}s, reputation ${d.before} -> ${d.after}${d.blocked ? ": REFUSED" : ""}`);
  if (j.harsh.verdict !== "pass" || j.lenient.verdict !== "pass") await sendAlert(io, "names", "flagged", alertFlaggedName(n, j, d));
}

export const pollNames = (io: WorkerIO): Promise<never> => claimLoop<NameClaim>(io, {
  name: "names", next: "/names/next", slots: NAME_CONCURRENCY, pollMs: 2000,
  held: () => Date.now() < judgesDownUntil,
  run: (n) => judgeName(io, n).catch((e) => io.log("names", `FAILED judging "${n.name}": ${e instanceof Error ? e.stack ?? e.message : String(e)}`)),
});

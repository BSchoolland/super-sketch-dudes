// How a character job that made no fighter ends: failed, or, when the agent's account ran out of usage, handed back to
// the queue with the worker claiming nothing until the account resets.
import { GenerationError } from "./agent";
import { AgentLimit } from "./limit";

/** How long to wait when the limit didn't say when it resets. */
export const LIMIT_BACKOFF_MS = 30 * 60_000;
/** Past the reset before claiming again, so the first claim isn't on a clock a little ahead of the account's. */
const RESET_SLACK_MS = 60_000;

/** The worker's claims, held shut until an instant. */
export class ClaimPause {
  until = 0;
  open(now: number): boolean { return now >= this.until; }
  /** Holds claims until `at`; true when this starts a pause rather than extending one. */
  hold(at: number, now: number): boolean {
    const starts = this.open(now);
    this.until = Math.max(this.until, at);
    return starts;
  }
}

export interface EndIO {
  post(p: string, body: unknown): Promise<Response>;
  log(tag: string, line: string): void;
}

/**
 * Fails the job, or releases it when the agent hit its limit. Returns the pause it started, if it started one. `route`:
 * the worker API's jobs, characters', maps' or second passes'.
 */
export async function endUnmade(io: EndIO, job: { id: string; fighterId: string }, e: unknown, pause: ClaimPause, elapsedS: number, now = Date.now(), route: "jobs" | "map-jobs" | "polish" = "jobs"): Promise<{ until: number | null } | null> {
  const tag = job.fighterId;
  if (e instanceof AgentLimit) {
    const retryAt = e.until !== null && e.until > now ? e.until + RESET_SLACK_MS : now + LIMIT_BACKOFF_MS;
    const starts = pause.hold(retryAt, now);
    io.log(tag, `OUT OF USAGE after ${elapsedS}s, back in line; no claims until ${new Date(pause.until).toISOString()}: ${e.message}`);
    await io.post(`/${route}/${job.id}/release`, { until: e.until, retryAt: pause.until }).catch((err) => io.log(tag, `could not hand the job back: ${err.message}`));
    return starts ? { until: e.until } : null;
  }
  const msg = e instanceof GenerationError ? e.message : `something broke: ${e instanceof Error ? e.message : String(e)}`;
  io.log(tag, `FAILED after ${elapsedS}s: ${msg}`);
  await io.post(`/${route}/${job.id}/fail`, { error: msg }).catch((err) => io.log(tag, `could not report the failure: ${err.message}`));
  return null;
}

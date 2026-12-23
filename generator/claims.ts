// What the generator worker's loops share: how they reach the site, and claiming jobs into a loop's own slots.
import type { ClaimPause } from "./claim-pause";
import { draining, drainCounts } from "./drain";

export interface WorkerIO {
  /** The site's worker API; `patient` (the default) waits out a short outage. */
  api(p: string, init?: RequestInit, patient?: boolean): Promise<Response>;
  /** Throws on any answer but a 2xx. */
  post(p: string, body: unknown): Promise<Response>;
  log(tag: string, line: string): void;
  /** Where each job's working files go. */
  runs: string;
  /** Shut while the generator agent's account is out of usage: one account, so it holds characters, maps and second passes. */
  pause: ClaimPause;
}

export interface ClaimLoop<Job> {
  name: string;
  /** The worker API's claim endpoint: a job, or 204 when none waits. */
  next: string;
  /** Jobs at once. */
  slots: number;
  /** Between claims while nothing waits. */
  pollMs: number;
  /** Claims nothing while true. */
  held(): boolean;
  run(job: Job): Promise<void>;
}

const HELD_MS = 500;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Claims jobs and runs them side by side until the worker drains. */
export async function claimLoop<Job extends { id: string }>(io: WorkerIO, loop: ClaimLoop<Job>): Promise<never> {
  const active = new Set<string>();
  drainCounts(() => active.size);
  for (;;) {
    if (draining || active.size >= loop.slots || loop.held()) { await sleep(HELD_MS); continue; }
    let job: Job | null = null;
    try {
      const res = await io.api(loop.next, undefined, false);
      if (res.status === 200) job = await res.json();
      else if (res.status !== 204) io.log(loop.name, `poll: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    } catch (e) {
      io.log(loop.name, `poll failed: ${(e as Error).message}`);
    }
    if (!job) { await sleep(loop.pollMs); continue; }
    const { id } = job;
    // a server that lost track hands a job out twice
    if (active.has(id)) { io.log(loop.name, `claimed ${id} again while still on it: carrying on with the one in progress`); continue; }
    active.add(id);
    void loop.run(job).finally(() => active.delete(id));
  }
}

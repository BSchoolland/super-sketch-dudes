/** Waits between tries when the site can't be reached at all (not when it answers no): about two minutes in all. */
export const UNREACHABLE_WAITS_MS = [2000, 4000, 8000, 16000, 30000, 30000, 30000];

/** The site's proxy answering for an app that's down (a deploy restarts it): as good as not reaching it. */
const APP_DOWN = new Set([502, 503, 504]);

/**
 * A request that never reaches the site (the network or the site blinked, or a deploy has the app down) is tried
 * again, logged, after each wait in turn, then once more, returning or throwing whatever that gets. Any other
 * answer, a refusal included, comes straight back.
 */
export async function reach(go: () => Promise<Response>, what: string, log: (line: string) => void, waits = UNREACHABLE_WAITS_MS): Promise<Response> {
  for (const wait of waits) {
    let why: string;
    try {
      const res = await go();
      if (!APP_DOWN.has(res.status)) return res;
      why = `HTTP ${res.status}`;
    } catch (e) {
      why = e instanceof Error ? e.message : String(e);
    }
    log(`${what} didn't reach the site (${why}), trying again in ${wait / 1000}s`);
    await new Promise((r) => setTimeout(r, wait));
  }
  return go();
}

// A worker told to drain (SIGUSR2, from generator/live/run-worker.sh when a newer worker takes over) claims nothing
// more, finishes the jobs it has and exits.
const counts: (() => number)[] = [];
export let draining = false;

/** Each claim loop registers how many jobs it has running; the worker exits once draining and they're all 0. */
export function drainCounts(count: () => number): void {
  counts.push(count);
}

process.on("SIGUSR2", () => {
  if (draining) return;
  draining = true;
  const left = () => counts.reduce((n, c) => n + c(), 0);
  console.log(`draining: claiming nothing more, ${left()} job(s) to finish`);
  setInterval(() => {
    if (left() > 0) return;
    console.log("drained: exiting");
    process.exit(0);
  }, 1000);
});

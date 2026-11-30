import type { Replay } from "../../../shared/replay";
import { api } from "../account";

/** Sends a finished match's replay to the server, gzipped (a few KB to tens of KB). A failure is said, not retried. */
export function uploadReplay(replay: Replay): void {
  const body = new Blob([JSON.stringify(replay)]).stream().pipeThrough(new CompressionStream("gzip"));
  new Response(body).arrayBuffer()
    .then((gz) => api<void>(`/replays/${replay.trace}`, { method: "POST", body: gz, headers: { "content-type": "application/gzip" } }))
    .catch((error: unknown) => console.error(`replay ${replay.trace} didn't upload`, error));
}

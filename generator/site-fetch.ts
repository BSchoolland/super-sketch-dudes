import { Agent, fetch as undiciFetch } from "undici";

/** A poll the site hasn't answered by now is on a dead connection. */
export const POLL_TIMEOUT_MS = 15_000;

// HTTP/2 puts every request on one connection, and a request that times out leaves it open: after a network drop they all
// keep going down the dead one until TCP gives up, about 15 minutes. On HTTP/1.1 a timed-out request closes its own.
const http1 = new Agent({ allowH2: false });

/** fetch over HTTP/1.1; `timeoutMs` ends it, and its connection, when there's no answer by then. */
export async function siteFetch(url: string, init: RequestInit = {}, timeoutMs?: number): Promise<Response> {
  const signal = timeoutMs === undefined ? init.signal : AbortSignal.timeout(timeoutMs);
  return (await undiciFetch(url, { ...init, signal, dispatcher: http1 } as Parameters<typeof undiciFetch>[1])) as unknown as Response;
}

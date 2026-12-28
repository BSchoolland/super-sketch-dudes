import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import express from "express";
import { recordProblem, TRACE_RE, WideEvent, type EventKind, type WideEventRecord } from "../shared/wide";
import { EVENTS_FILE } from "./eventlog";
import { ingestLive, initFacts } from "./facts";
import { archiveRotated } from "./archive";
import { playerOf } from "./auth";

/**
 * Server side of the wide events: the store writer, the client ingest endpoint, one event per API
 * request, and the long-lived events (process, rooms, connections, matches, character jobs), which
 * are rewritten every 30 s while they change so a crash still leaves them on disk.
 */
let file = "", carriedFile = "";
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_RECORD = 48 * 1024;
const open = new Set<WideEvent>();
const written = new WeakMap<WideEvent, string>();
const tier = { build: process.env.BUILD ?? "dev", pid: process.pid };

export const newId = (): string => crypto.randomBytes(8).toString("hex");
export const newTrace = (prefix: string): string => `${prefix}-${crypto.randomBytes(6).toString("hex")}`;

/** Opens the event store in `dataDir`, and the facts (facts.ts) every record is projected into as it's written. */
export function initEvents(dataDir: string): void {
  if (!file) setInterval(flushOpen, 30_000).unref();
  file = path.join(dataDir, EVENTS_FILE);
  initFacts(dataDir);
  carriedFile = path.join(dataDir, CARRIED_FILE);
  handedOver.clear();
  carried.clear();
  if (fs.existsSync(carriedFile)) {
    const was = JSON.parse(fs.readFileSync(carriedFile, "utf8")) as Record<string, Carried>;
    for (const [key, c] of Object.entries(was)) handedOver.set(key, c);
    fs.rmSync(carriedFile);
  }
}

/**
 * Work that outlives the process (a character job, a second pass: the worker carries on through a restart) keeps one
 * event across it. When the process ends, each one is written out still open, with how the process ended; the next
 * process opens it again under the same id, its `restarts` noting each one it lived through.
 */
const CARRIED_FILE = "carried-events.json";
interface Carried { record: WideEventRecord; exit: string; at: number }
const handedOver = new Map<string, Carried>();
const carried = new Map<WideEvent, string>();

/** The event carried over a restart under `key`, open again, or a new one when there's none. */
export function carryEvent(key: string, kind: EventKind, trace: string, parent: string | null = null): { event: WideEvent; resumed: boolean } {
  const was = handedOver.get(key);
  handedOver.delete(key);
  const event = was ? resumeEvent(was.record) : openEvent(kind, trace, parent);
  if (was) {
    const restarts = (was.record.business.restarts as { exit: string; at: number; gapMs: number }[] | undefined) ?? [];
    event.set("restarts", [...restarts, { exit: was.exit, at: was.at - event.t0, gapMs: Date.now() - was.at }]);
  }
  carried.set(event, key);
  return { event, resumed: !!was };
}

/** After boot: an event handed over that nothing carried on is the work's last record, so it ends saying so. */
export function endUncarried(): void {
  for (const [key, c] of handedOver) {
    const e = resumeEvent(c.record);
    e.issue("error", "lost", `${key} was open when the process ended (${c.exit}) and nothing took it up after the restart`);
    finish(e);
  }
  handedOver.clear();
}

function append(records: WideEventRecord[]): void {
  if (!file) throw new Error("initEvents was never called");
  if (fs.existsSync(file) && fs.statSync(file).size > MAX_BYTES) {
    // the older half goes to the archive, compressed, instead of being overwritten
    if (fs.existsSync(file + ".1")) archiveRotated(file + ".1");
    fs.renameSync(file, file + ".1");
  }
  const at = new Date().toISOString();
  fs.appendFileSync(file, records.map((r) => JSON.stringify({ at, ...r })).join("\n") + "\n");
  ingestLive(records);
}

const fingerprint = (e: WideEvent): string => JSON.stringify([e.level, e.issues, e.business]);
function write(e: WideEvent): void {
  written.set(e, fingerprint(e));
  append([e.snapshot()]);
}

export function serverEvent(kind: EventKind, trace: string, parent: string | null = null): WideEvent {
  const e = new WideEvent(newId(), kind, "server", trace, parent, Date.now);
  e.server = tier;
  return e;
}

/** A unit of work that outlives one call: rewritten while it changes, until `finish`. */
export function openEvent(kind: EventKind, trace: string, parent: string | null = null): WideEvent {
  const e = serverEvent(kind, trace, parent);
  open.add(e);
  write(e);
  return e;
}

export function finish(e: WideEvent): void {
  if (e.final) {
    console.error(`wide event ${e.kind} ${e.trace} finished twice`);
    e.issue("error", "impossible", "finished twice");
  }
  e.final = true;
  open.delete(e);
  carried.delete(e);
  write(e);
}

export function flushOpen(): void {
  for (const e of open) if (written.get(e) !== fingerprint(e)) write(e);
}

/** The last snapshot of an event the next process carries on (see resumeEvent): it stays open, under the same id. */
export function handOver(e: WideEvent): WideEventRecord {
  if (!open.has(e)) throw new Error(`handing over ${e.kind} ${e.trace}, which isn't open`);
  open.delete(e);
  const r = e.snapshot();
  append([r]);
  return r;
}

/** An event the previous process handed over, open again here. */
export function resumeEvent(r: WideEventRecord): WideEvent {
  const e = WideEvent.from(r, Date.now);
  e.server = tier;
  open.add(e);
  write(e);
  return e;
}

/** Everything still open ends with the process, except what carries on after it (carryEvent): that's written out for the next one. */
export function finishOpen(exit: string): void {
  if (carried.size) {
    const out: Record<string, Carried> = {};
    for (const [e, key] of carried) out[key] = { record: handOver(e), exit, at: Date.now() };
    carried.clear();
    fs.writeFileSync(carriedFile + ".tmp", JSON.stringify(out));
    fs.renameSync(carriedFile + ".tmp", carriedFile);
  }
  for (const e of [...open]) { e.business.exit ??= exit; finish(e); }
}

/** The process itself is a unit of work: boot to exit, with the crash that ended it if one did. */
/** `onSignal` runs first when SIGINT or SIGTERM ends the process (pm2 restart sends SIGINT). */
export function watchProcess(details: Record<string, unknown>, onSignal: () => void = () => {}): WideEvent {
  const e = openEvent("process", newTrace("p")).set("boot", details);
  process.on("uncaughtExceptionMonitor", (err, origin) => {
    e.issue("error", origin, err.message, err.stack);
    finishOpen("crash");
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { onSignal(); finishOpen(signal); process.exit(0); });
  return e;
}

/** Client wide events arrive here, from fetch or sendBeacon (text/plain either way). */
export function attachEvents(api: express.Router): void {
  api.post("/events", express.text({ type: "text/plain", limit: "256kb" }), (req, res) => {
    let body: unknown = req.body;
    const event = res.locals.event as WideEvent | undefined;
    const reject = (error: string, accepted = 0): void => {
      event?.issue("warn", "ingest", error);
      res.status(400).json({ error, accepted });
    };
    if (typeof body === "string") {
      try { body = JSON.parse(body); } catch { return reject("body is not JSON"); }
    }
    const list = (body as { events?: unknown } | null)?.events;
    if (!Array.isArray(list) || !list.length || list.length > 20) return reject("expected { events: [1..20 wide events] }");
    const problems = list.map((r) => recordProblem(r) ?? (JSON.stringify(r).length > MAX_RECORD ? "too large" : null));
    const good = list.filter((_, i) => !problems[i]) as WideEventRecord[];
    if (good.length) append(good);
    const bad = problems.filter(Boolean);
    if (bad.length) return reject(`${bad.length} of ${list.length} rejected: ${bad[0]}`, good.length);
    res.status(204).end();
  });
}

/** One event per API request, traced by the caller's `x-trace-id`. Quiet ones (successful reads, event ingest, the generator worker) are kept only when slow. */
export function requestEvents(): express.RequestHandler {
  return (req, res, next) => {
    const header = req.get("x-trace-id");
    const e = serverEvent("request", header && TRACE_RE.test(header) ? header : newTrace("q"));
    res.locals.event = e;
    res.setHeader("x-trace-id", e.trace);
    const start = performance.now();
    let done = false;
    const end = (): void => {
      if (done) return;
      done = true;
      const ms = Math.round(performance.now() - start);
      const status = res.statusCode;
      const aborted = !res.writableFinished;
      if (aborted) e.issue("warn", "aborted", "the client went away before the response");
      if (status >= 500) e.escalate("error");
      else if (status >= 400) e.escalate("warn");
      const quiet = status < 400 && !aborted && (req.method === "GET" || req.path === "/events" || req.path.startsWith("/worker/"));
      if (quiet && ms < 1000) return;
      e.request = { method: req.method, path: req.baseUrl + req.path, status, ms };
      const player = playerOf(req);
      if (player) e.set("player", { id: player.id, name: player.name });
      e.final = true;
      write(e);
    };
    res.on("finish", end);
    res.on("close", end);
    next();
  };
}

export function requestErrors(): express.ErrorRequestHandler {
  return (err: Error, _req, res, next) => {
    (res.locals.event as WideEvent | undefined)?.issue("error", err.name || "Error", err.message, err.stack);
    next(err);
  };
}

// The generator worker: polls the site for character jobs, runs the character generator, posts the fighter back; for
// names players asked for, which its judges decide; for maps; and for made characters' second passes (their sounds and taunt).
// Usage: npx tsx generator/worker.ts   (SITE, GENERATOR_TOKEN, OPENAI_API_KEY from the env, generator/.env or ~/.config/sketch-generator/env)
import "./load-env";
import { reach } from "./reach";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pollCharacters } from "./character-worker";
import { ClaimPause } from "./claim-pause";
import type { WorkerIO } from "./claims";
import { pollMaps } from "./map-worker";
import { checkAlertConfig } from "./mod-alerts";
import { pollNames } from "./name-worker";
import { pollPolish } from "./polish-worker";

const SITE = (process.env.SITE ?? "").replace(/\/$/, "");
const TOKEN = process.env.GENERATOR_TOKEN ?? "";
if (!SITE || !TOKEN) throw new Error("SITE and GENERATOR_TOKEN must be set (env, generator/.env or ~/.config/sketch-generator/env)");
if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY must be set (generator/.env)");
checkAlertConfig();
const CONCURRENCY = Number(process.env.GENERATOR_CONCURRENCY ?? 6);

const stamp = () => new Date().toISOString().slice(11, 19);
const log = (tag: string, line: string) => console.log(`${stamp()} [${tag}] ${line}`);

/** The site's worker API. Polls are tried once (their loop tries again anyway); the rest wait out a short outage (reach.ts): a 40 s one used to stop a job five minutes into its agent run. */
async function api(p: string, init?: RequestInit, patient = true): Promise<Response> {
  const go = () => fetch(`${SITE}/api/worker${p}`, { ...init, headers: { "x-generator-token": TOKEN, "content-type": "application/json", ...(init?.headers ?? {}) } });
  return reach(go, `${init?.method ?? "GET"} ${p}`, (line) => log("site", line), patient ? undefined : []);
}
async function post(p: string, body: unknown): Promise<Response> {
  const res = await api(p, { method: "POST", body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`POST ${p}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res;
}

const runs = path.join(path.dirname(fileURLToPath(import.meta.url)), "runs");
const io: WorkerIO = { api, post, log, runs, pause: new ClaimPause() };
log("characters", `polling ${SITE} with ${CONCURRENCY} slots, and for names, maps and second passes`);
void pollNames(io);
void pollMaps(io);
void pollPolish(io, SITE);
void pollCharacters(io, CONCURRENCY);

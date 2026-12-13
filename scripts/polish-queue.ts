// Queues the character generator's second pass (a character's own sounds and its taunt) on characters that already exist.
// Usage: npx tsx scripts/polish-queue.ts <fighterId>... [--again] [--forge-job <jobId>]
//        npx tsx scripts/polish-queue.ts --unpolished      lists every finished character without them; queues nothing
// --again redoes a character that has them; --forge-job names the first-pass job whose session to resume (one id only;
// the site knows it for characters it made itself). SITE and FORGE_TOKEN come from the forge's env (forge/env.ts).
import { loadForgeEnv } from "../forge/env";

loadForgeEnv();
const args = process.argv.slice(2);
const again = args.includes("--again"), unpolished = args.includes("--unpolished");
const jobAt = args.indexOf("--forge-job");
const forgeJob = jobAt >= 0 ? args.splice(jobAt, 2)[1] : undefined;
const ids = args.filter((a) => !a.startsWith("--"));
const site = process.env.SITE, token = process.env.FORGE_TOKEN;
if (!site || !token) throw new Error("SITE and FORGE_TOKEN must be set (~/.config/sketch-forge/env)");
if ((!ids.length && !unpolished) || (forgeJob && ids.length !== 1)) { console.error("usage: npx tsx scripts/polish-queue.ts <fighterId>... [--again] [--forge-job <jobId>] | --unpolished"); process.exit(2); }
const origin = new URL(site).origin, api = `${site.replace(/\/$/, "")}/api`;
const headers = { "x-forge-token": token, "content-type": "application/json" };

if (unpolished) {
  const res = await fetch(`${api}/characters/everyone`, { headers });
  if (!res.ok) throw new Error(`GET /api/characters/everyone: HTTP ${res.status}`);
  const { characters } = (await res.json()) as { characters: { id: string; name: string; bundleUrl: string }[] };
  for (const c of characters) {
    const b = await fetch(new URL(c.bundleUrl.replace(/^\/(?:sketch-battle|play)\/(?=gen\/)/, "/"), origin));
    if (!b.ok) throw new Error(`${c.id}: GET ${c.bundleUrl}: HTTP ${b.status}`);
    const bundle = await b.json();
    if (!bundle.sounds && !bundle.sprite?.cells?.taunt) console.log(`${c.id}\t${c.name}`);
  }
} else {
  let failed = 0;
  for (const id of ids) {
    const res = await fetch(`${api}/forge/polish/queue`, { method: "POST", headers, body: JSON.stringify({ fighterId: id, again, ...(forgeJob ? { forgeJob } : {}) }) });
    const body = await res.json();
    if (res.ok) console.log(`${id}: queued (${body.job.id}${body.job.forgeJobId ? `, first pass ${body.job.forgeJobId}` : ", no first pass on record"})`);
    else { failed++; console.log(`${id}: NOT queued: ${body.error}`); }
  }
  process.exit(failed ? 1 : 0);
}

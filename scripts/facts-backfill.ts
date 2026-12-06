// Rebuilds the facts (server/facts.ts) from every event log there is; see USAGE. Bundled to dist/facts-backfill.mjs to run on the server.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import zlib from "node:zlib";
import { FactStore, FACTS_FILE } from "../server/facts";
import { archivedFiles } from "../server/archive";
import { eventFiles } from "../server/eventlog";
import type { WideEventRecord } from "../shared/wide";
import { cliArgs, dataDir } from "./lib/cli";

const USAGE = `node dist/facts-backfill.mjs [--data <dir>]
Replays <data>/archive/*, events.jsonl.1 and events.jsonl, oldest first, into <data>/${FACTS_FILE}, then works out the local
matches of sessions from before clients recorded them. Safe beside the running server and safe to run again: a record seen
twice changes nothing. Exits non-zero if any record couldn't be taken.`;
const { value } = cliArgs(["--data"], USAGE);
const data = dataDir(value("--data"), import.meta.url);
const store = new FactStore(path.join(data, FACTS_FILE));
const files = [...archivedFiles(data), ...eventFiles(data)];
const BATCH = 2000;

let records = 0, failed = 0;
for (const file of files) {
  const input = file.endsWith(".gz") ? fs.createReadStream(file).pipe(zlib.createGunzip()) : fs.createReadStream(file);
  let n = 0, inBatch = 0;
  store.db.exec("BEGIN");
  for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
    if (!line) continue;
    n++;
    try {
      store.ingest(JSON.parse(line) as WideEventRecord);
    } catch (error) {
      if (failed++ < 10) console.error(`${path.basename(file)}:${n}: ${(error as Error).message}`);
    }
    if (++inBatch === BATCH) { store.db.exec("COMMIT; BEGIN"); inBatch = 0; }
  }
  store.db.exec("COMMIT");
  records += n;
  console.log(`${path.basename(file)}: ${n} records`);
}
const derived = store.deriveLocalMatches();
store.setMeta("backfilledAt", new Date().toISOString());
const count = (table: string): number => (store.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as { n: number }).n;
console.log(`${records} records from ${files.length} files, ${failed} refused; ${derived} local matches worked out from screens`);
console.log(`sessions ${count("sessions")} · adoptions ${count("adoptions")} · trace players ${count("trace_players")} · forges ${count("forges")} · matches ${count("matches")} · slots ${count("match_slots")}`);
if (failed) process.exit(1);

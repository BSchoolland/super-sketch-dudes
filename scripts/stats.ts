// Who's playing: actives, drawing and retention (server/stats.ts), from the facts (server/facts.ts); see USAGE. Bundled to dist/stats.mjs.
import fs from "node:fs";
import path from "node:path";
import { FactStore, FACTS_FILE } from "../server/facts";
import { playerStats } from "../server/stats";
import { SPANS, type Actives, type Returned } from "../shared/stats";
import { cliArgs, dataDir } from "./lib/cli";

const USAGE = `npm run stats -- [--days 14] [--tz America/Chicago] [--json] [--data <dir>]
Active players per calendar day (in --tz, default this machine's zone) for the last --days days (at most 30), the last 7 and
30 days, then weekly cohorts by first day seen and how many came back. --json prints everything as the STATS screen gets it.
A player is a guest or an account; a guest who signed in is the account, on every day. Page loads that never got a player,
bots and <data>/staff.json are left out. guest: never signed in · account: signed in · opened pad: opened the draw pad · drew: sent a drawing to the character generator ·
vs bots: played a local match against the CPU · online: played an online match with other people ·
was guest: accounts that played as a guest first. A return cell is back/players whose span is over.`;
const { flag, value } = cliArgs(["--days", "--tz", "--json", "--data"], USAGE);
const days = Number(value("--days") ?? "14");
if (!Number.isInteger(days) || days < 1 || days > 30) throw new Error(`--days wants a whole number from 1 to 30, not ${value("--days")}`);
const timeZone = value("--tz") ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
const data = dataDir(value("--data"), import.meta.url);
const staff = new Set<string>(JSON.parse(fs.readFileSync(path.join(data, "staff.json"), "utf8")));
const s = playerStats(new FactStore(path.join(data, FACTS_FILE)), Date.now(), timeZone, staff);

if (flag("--json")) {
  process.stdout.write(JSON.stringify(s));
} else {
  const pct = (v: number, of: number): string => (of ? `${Math.round((100 * v) / of)}%` : "-").padStart(4);
  const row = (label: string, a: Actives): string =>
    `${label.padEnd(12)} ${String(a.active).padStart(6)}  ${[a.guests, a.accounts, a.startedDrawing, a.drew, a.bots, a.online].map((v) => `${String(v).padStart(6)} ${pct(v, a.active)}`).join("  ")}  ${String(a.wasGuest).padStart(9)}`;
  const back = (r: Returned): string => (r.of ? `${r.back}/${r.of} ${pct(r.back, r.of)}` : "").padStart(14);

  console.log(`Players from ${data}, calendar days in ${timeZone}, sessions recorded since ${s.firstDay}`);
  console.log(`${s.merged} players in the last 30 days played as a guest, then signed in: each counts once, as the account.\n`);
  console.log(`${"day".padEnd(12)} ${"active".padStart(6)}  ${["guest", "account", "opened pad", "drew", "vs bots", "online"].map((h) => h.padStart(11)).join("  ")}  was guest`);
  for (const d of s.days.slice(-days).filter((d) => d.day >= s.firstDay)) console.log(row(d.day === s.today ? `${d.day}*` : d.day, d));
  console.log(`\n${row("last 7d", s.week)}\n${row("last 30d", s.month)}\n* today, so far\n`);

  console.log(`${"week of".padEnd(10)}  ${"new".padStart(5)}  ${"signed in".padStart(9)}  ${SPANS.map((p) => p.id.padStart(14)).join("  ")}`);
  for (const c of s.cohorts) console.log(`${c.week.padEnd(10)}  ${String(c.players).padStart(5)}  ${String(c.signedIn).padStart(9)}  ${SPANS.map((p) => back(c.returned[p.id])).join("  ")}`);
  console.log(`(${SPANS.map((p) => `${p.id}: ${p.name}`).join(", ")}; the first week holds everyone already playing when recording began)`);
  console.log(`\nMatches with players in them since yesterday: ${s.matches.filter((m) => m.online).length} online, ${s.matches.filter((m) => !m.online).length} local`);
  console.log(`Facts last rebuilt from the logs: ${s.facts.backfilledAt ?? "never"}`);
  console.log(`New players in the last 30 days who ever came back: guests ${back(s.returning.guests).trim()}, signed in ${back(s.returning.signedIn).trim()}`);
}

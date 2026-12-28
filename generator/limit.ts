// The generator agent's account out of usage: Claude Code exits with "You've hit your weekly limit · resets 1pm
// (America/Chicago)" (or "5-hour limit", "resets 3:20am", "resets Dec 14, 1pm"), Codex with
// "You’ve hit your usage limit. … or try again at 2:04 PM." (or "at Sep 6th, 2026 12:09 AM"), this machine's time.
// A gpt model through the proxy (maps) says "The usage limit has been reached", with no reset time.
// Not the job's fault: it goes back in line and the worker stops claiming until the reset.

/** The agent stopped on its account's usage limit; `until` is when it resets, null when it didn't say. */
export class AgentLimit extends Error {
  constructor(message: string, readonly until: number | null) { super(message); }
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** `zone`'s offset from UTC at instant `t`, ms. */
function offsetAt(zone: string, t: number): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(t);
  const n = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - (t - (t % 1000));
}

/** The instant a wall-clock time in `zone` names. */
function zoned(zone: string, y: number, mo: number, d: number, h: number, mi: number): number {
  const wall = Date.UTC(y, mo, d, h, mi);
  const first = wall - offsetAt(zone, wall);
  return wall - offsetAt(zone, first);
}

/** The limit the agent's output says it hit, or null when it says nothing of the kind. */
export function agentLimit(said: string, now: number): AgentLimit | null {
  const line = said.split("\n").find((l) => /hit your .*limit|usage limit (?:has been )?reached/i.test(l));
  if (!line) return null;
  const message = line.trim().slice(0, 300);
  const epoch = /limit reached\|(\d{9,})/i.exec(line);
  if (epoch) return new AgentLimit(message, Number(epoch[1]) * 1000);
  const m = /(?:resets|try again at)\s+(?:([a-z]{3})[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?(?:,\s+\d{4}|,|\s+at)?\s+)?(\d{1,2})(?::(\d\d))?\s*(am|pm)(?:\s*\(([^)]+)\))?/i.exec(line);
  if (!m) return new AgentLimit(message, null);
  const [, mon, day, hh, mm, ampm, tz] = m;
  const zone = tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const h = (Number(hh) % 12) + (ampm.toLowerCase() === "pm" ? 12 : 0), mi = Number(mm ?? 0);
  const today = new Date(now + offsetAt(zone, now));
  const y = today.getUTCFullYear();
  if (mon) {
    const mo = MONTHS.indexOf(mon.toLowerCase());
    if (mo < 0) return new AgentLimit(message, null);
    const at = zoned(zone, y, mo, Number(day), h, mi);
    return new AgentLimit(message, at < now - 86_400_000 ? zoned(zone, y + 1, mo, Number(day), h, mi) : at);
  }
  // a time alone is the next one to come
  const at = zoned(zone, y, today.getUTCMonth(), today.getUTCDate(), h, mi);
  return new AgentLimit(message, at > now ? at : zoned(zone, y, today.getUTCMonth(), today.getUTCDate() + 1, h, mi));
}

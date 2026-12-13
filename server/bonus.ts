import fs from "node:fs";
import path from "node:path";

/**
 * Bonus characters: extra generations given to a player (an apology for an outage, say), spent only once their own
 * allowance (a signed-in player's day, a guest's) is used up, and never expiring. A drawing sent on one is a job
 * with allowance "bonus", so what's left is counted from the jobs and survives restarts like the week's generations.
 *
 * <dataDir>/bonus-grants.json, read at startup (a malformed file stops the server; restart to apply a change):
 *   { "<player id, guests' too>": { "characters": 5, "fighterIds": ["gen-…"], "note": "<why, for us>", "grantedAt": "<ISO instant>" } }
 * `fighterIds` are the player's characters the grant is about: the card names them (client/src/screens/gift-words.ts);
 * `note` is never shown to the player. Missing, nobody has any. The card shows once per grant:
 * <dataDir>/bonus-seen.json keeps the `grantedAt` each player closed, so a new grant (a new grantedAt) shows its own.
 */
export interface BonusGrant { characters: number; fighterIds: string[]; note: string; grantedAt: string }

export function parseGrants(raw: unknown, where: string): Map<string, BonusGrant> {
  const fail = (why: string): never => { throw new Error(`${where}: ${why} (see server/bonus.ts)`); };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("must be a JSON object of player id -> grant");
  const grants = new Map<string, BonusGrant>();
  for (const [id, g] of Object.entries(raw as Record<string, Record<string, unknown>>)) {
    if (!g || typeof g !== "object") fail(`${id}: must be { characters, fighterIds, note, grantedAt }`);
    for (const k of Object.keys(g)) if (!["characters", "fighterIds", "note", "grantedAt"].includes(k)) fail(`${id}: unknown field "${k}"`);
    if (!Number.isInteger(g.characters) || (g.characters as number) < 1) fail(`${id}: characters must be a whole number, 1 or more`);
    if (!Array.isArray(g.fighterIds) || !g.fighterIds.every((f) => typeof f === "string" && f)) fail(`${id}: fighterIds must be an array of fighter ids (empty for none)`);
    if (typeof g.note !== "string" || !g.note.trim()) fail(`${id}: note must say why it was given, a non-empty string`);
    if (typeof g.grantedAt !== "string" || Number.isNaN(Date.parse(g.grantedAt))) fail(`${id}: grantedAt must be an ISO instant`);
    grants.set(id, g as unknown as BonusGrant);
  }
  return grants;
}

let grants = new Map<string, BonusGrant>();
let seen = new Map<string, string>();
let seenFile = "";

export function loadBonus(dataDir: string): void {
  const file = path.join(dataDir, "bonus-grants.json");
  grants = fs.existsSync(file) ? parseGrants(JSON.parse(fs.readFileSync(file, "utf8")), file) : new Map();
  seenFile = path.join(dataDir, "bonus-seen.json");
  seen = new Map(fs.existsSync(seenFile) ? Object.entries(JSON.parse(fs.readFileSync(seenFile, "utf8")) as Record<string, string>) : []);
}

export const currentGrants = (): ReadonlyMap<string, BonusGrant> => grants;

/** Bonus characters a player has left, of `mine` (their jobs). */
export function bonusLeft(playerId: string, mine: readonly { allowance: string }[], g: ReadonlyMap<string, BonusGrant> = grants): number {
  const grant = g.get(playerId);
  return grant ? Math.max(0, grant.characters - mine.filter((j) => j.allowance === "bonus").length) : 0;
}

/** The grant's card, while the player hasn't closed it. */
export function giftOf(playerId: string): { characters: number; fighterIds: string[] } | null {
  const grant = grants.get(playerId);
  return grant && seen.get(playerId) !== grant.grantedAt ? { characters: grant.characters, fighterIds: grant.fighterIds } : null;
}

export function closeGift(playerId: string): void {
  const grant = grants.get(playerId);
  if (!grant) throw new Error(`${playerId} has no bonus grant`);
  seen.set(playerId, grant.grantedAt);
  fs.writeFileSync(seenFile, JSON.stringify(Object.fromEntries(seen)));
}

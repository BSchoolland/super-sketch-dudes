// What the showcase scripts (showcase-pick, showcase-stage, showcase-scout) share: the site's community characters, their
// bundles (cached in $TMPDIR/ssd-showcase-bundles; a bundle's URL changes when it does) and what a bundle's header says.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerFighter } from "../shared/fighters/index";
import { buildGenerated, type GeneratedBundle } from "../shared/gen/load";
import { loadMapDir } from "../shared/gen/map-files";
import { stages } from "../shared/stages/index";

export const SITE = process.env.SSD_SITE ?? "https://supersketchdudes.com";
/** A path as the site's API gives it (/gen/…; staging gives some under its base path and some without) as a URL. */
export const asset = (path: string): string => (path.startsWith(new URL(SITE + "/").pathname) ? new URL(path, SITE).href : SITE + path);

export interface Listed { id: string; name: string; tagline: string; drawingUrl: string; bundleUrl: string; plays: number; saves: number }

/** The first page of community characters, plus any of `ids` beyond it or not listed (the starters every library shows). */
export async function community(ids: string[] = []): Promise<Listed[]> {
  const res = await fetch(`${SITE}/api/characters/community`);
  if (!res.ok) throw new Error(`community characters: HTTP ${res.status}`);
  const list = (await res.json()).characters as Listed[];
  for (const id of ids.filter((x) => /^gen-/.test(x) && !list.some((c) => c.id === x))) {
    // the first page leaves out most of COMMUNITY; a starter isn't in it at all
    let r = await fetch(`${SITE}/api/characters/community/${id}`);
    if (!r.ok) r = await fetch(`${SITE}/api/characters/${id}`);
    if (!r.ok) continue;
    const c = (await r.json()).character;
    list.push({ id: c.id, name: c.name, tagline: c.tagline ?? "", drawingUrl: c.drawingUrl, bundleUrl: c.bundleUrl, plays: 0, saves: 0 });
  }
  return list;
}

const FORGED = new URL("../client/public/maps/", import.meta.url).pathname;

/** Makes each stage id playable offline: a built-in stage is; a drawn map is loaded from client/public/maps/<id>. */
export async function loadStages(ids: string[]): Promise<void> {
  for (const id of ids) {
    if (stages[id]) continue;
    if (!existsSync(join(FORGED, id, "bundle.json"))) throw new Error(`stage ${id}: not a built-in stage (${Object.keys(stages).join(", ")}) or a drawn map in ${FORGED}`);
    await loadMapDir(join(FORGED, id), id);
  }
}

/** The most played, saves counting triple. */
export function mostPlayed(list: Listed[], n: number): Listed[] {
  return [...list].sort((a, b) => b.plays + 3 * b.saves - (a.plays + 3 * a.saves)).slice(0, n);
}

/** Characters by id or by name (any case); every one must exist. */
export function named(list: Listed[], wanted: string[]): Listed[] {
  return wanted.map((w) => {
    const hit = list.filter((c) => c.id === w || c.name.toLowerCase() === w.toLowerCase());
    if (hit.length !== 1) throw new Error(`character ${w}: ${hit.length ? `${hit.length} have that name (${hit.map((c) => c.id).join(", ")}); use the id` : "not in COMMUNITY"}`);
    return hit[0];
  });
}

const cache = join(tmpdir(), "ssd-showcase-bundles");

export async function bundleOf(c: Listed): Promise<GeneratedBundle> {
  mkdirSync(cache, { recursive: true });
  const file = join(cache, c.bundleUrl.replace(/[^a-z0-9.-]/gi, "_"));
  if (!existsSync(file)) {
    const r = await fetch(asset(c.bundleUrl));
    if (!r.ok) throw new Error(`${c.name} bundle: HTTP ${r.status}`);
    const text = await r.text();
    JSON.parse(text); // a truncated download throws here instead of being cached
    writeFileSync(file, text);
  }
  return JSON.parse(readFileSync(file, "utf8")) as GeneratedBundle;
}

/** Registers each character's fighter with the sim. */
export async function load(list: Listed[]): Promise<void> {
  for (const c of list) registerFighter(await buildGenerated(await bundleOf(c)));
}

/** The forge's header comment: everything above `export default`. */
export function header(source: string): string {
  const end = source.indexOf("export default");
  return (end < 0 ? source : source.slice(0, end)).split("\n").map((l) => l.replace(/^\/\/\s?/, "")).join("\n");
}

const NAME = /^\s*([A-Z0-9][A-Z0-9'’!?&\- ]*[A-Z0-9!?']|[A-Z0-9])(?=[\s,.:;(]|s\b|$)/;
const SMASHES = ["fsmash", "usmash", "dsmash"];
/** The move ids every fighter has; any other is one of the forge's own. */
export const STANDARD = new Set(["jab1", "jab2", "jab3", "jabRapid", "jabFinish", "ftilt", "utilt", "dtilt", "dashAttack", ...SMASHES,
  "nair", "fair", "bair", "uair", "dair", "grab", "dashGrab", "pummel", "fthrow", "bthrow", "uthrow", "dthrow",
  "nspecial", "sspecial", "uspecial", "dspecial", "ledgeAttack", "getupAttack", "taunt"]);

/**
 * The names the forge's header gives the smashes and specials, by move id: "SMASHES BOOM PUNCH (...), QUILL SPRING
 * (...), BREAKDANCE (...)" is forward, up, down; "SPECIAL SPIN DASH: ...", "Side: ZOOM", "Down: TELEPORT" and
 * "RECOVERY SPRING BALL" are the four specials. A move of the forge's own among `ids` (like "shrine") is named by
 * the longest capitals in the header that hold its id as a word: "MALEVOLENT SHRINE". A move the header doesn't name in
 * capitals is left out.
 */
export function moveNames(source: string, ids: string[]): Record<string, string> {
  const text = header(source);
  const section = (label: string): string => {
    const m = new RegExp(`(?:^|\\n)\\s*${label}\\s+([\\s\\S]*?)(?=\\n\\s*(?:NORMALS|SMASHES|SPECIAL|RECOVERY|THROWS|GRAB|BARS?|FORMS?)\\b|\\n\\s*\\n|$)`).exec(text);
    return m ? m[1].replace(/\s+/g, " ").trim() : "";
  };
  const out: Record<string, string> = {};
  const take = (id: string, s: string) => { const m = NAME.exec(s); if (m) out[id] = m[1].trim(); };
  // the smashes are items: sentences when more than one sentence names one, else comma-separated (splits outside
  // parentheses and quotes). An item may say which smash it is, "(usmash)"; the rest come forward, up, down.
  const smashes = section("SMASHES");
  const split = (at: (ch: string, next: string) => boolean): string[] => {
    let depth = 0, quoted = false, item = "";
    const out: string[] = [];
    for (let i = 0; i < smashes.length; i++) {
      const ch = smashes[i];
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === '"') quoted = !quoted;
      if (depth === 0 && !quoted && at(ch, smashes[i + 1] ?? " ")) { out.push(item); item = ""; } else item += ch;
    }
    return [...out, item].filter((x) => x.trim());
  };
  const sentences = split((ch, next) => ch === "." && next === " ");
  const items = sentences.filter((x) => NAME.test(x)).length > 1 ? sentences : split((ch) => ch === ",");
  const marked = items.map((x) => SMASHES.find((id) => new RegExp(`\\b${id}\\b`).test(x)));
  const left = SMASHES.filter((id) => !marked.includes(id));
  items.forEach((x, i) => {
    if (!marked[i] && !NAME.test(x)) return;
    const id = marked[i] ?? left.shift();
    if (id) take(id, x);
  });
  const special = section("SPECIAL");
  take("nspecial", special);
  const side = /\bSide:\s*(.*)/.exec(special), down = /\bDown:\s*(.*)/.exec(special);
  if (side) take("sspecial", side[1]);
  if (down) take("dspecial", down[1]);
  take("uspecial", section("RECOVERY"));
  const WORD = "[A-Z][A-Z'’!?&-]*";
  for (const id of ids.filter((x) => !STANDARD.has(x))) {
    const names = text.match(new RegExp(`\\b(?:${WORD} )*${id.toUpperCase()}(?: ${WORD})*\\b`, "g")) ?? [];
    if (names.length) out[id] = names.reduce((a, b) => (b.length > a.length ? b : a));
  }
  return out;
}

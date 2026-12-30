// Suggests a map for a promo clip of two characters, from what they are: their names, taglines and the generator's header
// (what the drawing is and does), plus the drawings' main colours. A suggestion, not a rule: pass the stage you want to
// showcase-pick or make-short instead.
// Usage: tsx scripts/showcase-stage.ts <id or name> <id or name> [--json]
//
// How it judges: every map has a few words that belong on it (THEMES). Each word found in the two characters' text
// scores 1 (2 in the name or tagline). The drawings' colours nudge (fire colours toward the Desert, deep blue and
// purple toward the Skyline, greens toward the Island). The plain Default page wins a tie. The highest total is the
// suggestion; the reasons are printed so a person or agent can overrule it.
import sharp from "sharp";
import { asset, bundleOf, community, header, named, type Listed } from "./showcase-lib";

const THEMES: Record<string, string[]> = {
  default: ["school", "pencil", "paper", "doodle", "sketch", "ink", "math", "number", "homework", "teacher", "67", "meme", "eraser", "crayon", "stick"],
  desert: ["fire", "flame", "lava", "sun", "dragon", "cowboy", "sheriff", "snake", "cactus", "sand", "scorpion", "mummy", "pharaoh", "taco", "duel", "samurai", "sword", "warrior"],
  island: ["pirate", "sea", "ocean", "sail", "fish", "shark", "crab", "sponge", "krabby", "water", "bubble", "anchor", "captain", "beach", "jungle", "frog", "turtle", "banana"],
  overpass: ["car", "truck", "street", "road", "race", "fast", "speed", "driver", "sport", "ball", "hedgehog", "thief", "gun"],
  skyisland: ["sky", "cloud", "wind", "wing", "bird", "eagle", "hawk", "angel", "god", "tree", "leaf", "nature", "elf", "star", "cosmic", "anime", "aura", "saiyan", "ascend"],
  skyline: ["city", "spider", "hero", "villain", "monster", "kaiju", "night", "robot", "mech", "cyber", "agent", "ninja", "dark", "shadow", "demon", "boss"],
};
const TINT: Record<string, "fire" | "deep" | "green"> = { desert: "fire", skyline: "deep", island: "green" };

/** The drawing's saturated pixels by hue band: share of fire (red-orange-yellow), deep (blue-purple) and green. */
async function palette(c: Listed): Promise<{ fire: number; deep: number; green: number }> {
  const r = await fetch(asset(c.drawingUrl));
  if (!r.ok) throw new Error(`${c.name} drawing: HTTP ${r.status}`);
  const { data, info } = await sharp(Buffer.from(await r.arrayBuffer())).resize(96, 96, { fit: "inside" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let fire = 0, deep = 0, green = 0, n = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    const [R, G, B, A] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
    const max = Math.max(R, G, B), min = Math.min(R, G, B);
    if (A < 128 || max - min < 60) continue;
    n++;
    const h = max === R ? ((G - B) / (max - min) + 6) % 6 : max === G ? (B - R) / (max - min) + 2 : (R - G) / (max - min) + 4;
    if (h < 1.1 || h > 5.6) fire++;
    else if (h > 3.3) deep++;
    else if (h > 1.5 && h < 2.8) green++;
  }
  return n ? { fire: fire / n, deep: deep / n, green: green / n } : { fire: 0, deep: 0, green: 0 };
}

const words = (text: string, w: string) => (new RegExp(`\\b${w}`, "i").test(text) ? 1 : 0);

export async function suggestStage(chars: Listed[]): Promise<{ stage: string; score: number; why: string[] }[]> {
  const texts = await Promise.all(chars.map(async (c) => ({ head: `${c.name} ${c.tagline}`, body: header((await bundleOf(c)).source).slice(0, 1500) })));
  const colours = await Promise.all(chars.map(palette));
  const avg = (k: "fire" | "deep" | "green") => colours.reduce((a, c) => a + c[k], 0) / colours.length;
  const out = Object.entries(THEMES).map(([stage, ws]) => {
    const why: string[] = [];
    let score = 0;
    for (const w of ws) {
      const pts = texts.reduce((a, t) => a + 2 * words(t.head, w) + words(t.body, w), 0);
      if (pts) { score += pts; why.push(`"${w}" +${pts}`); }
    }
    const tint = TINT[stage] ? avg(TINT[stage]) : 0;
    if (tint > 0.15) { score += +(tint * 3).toFixed(1); why.push(`drawings' colours +${(tint * 3).toFixed(1)}`); }
    return { stage, score: +score.toFixed(1), why };
  });
  return out.sort((a, b) => b.score - a.score || (a.stage === "default" ? -1 : b.stage === "default" ? 1 : 0));
}

if (process.argv[1]?.endsWith("showcase-stage.ts")) {
  const [a, b] = process.argv.slice(2).filter((x) => !x.startsWith("--"));
  if (!a || !b) throw new Error("usage: tsx scripts/showcase-stage.ts <id or name> <id or name> [--json]");
  const ranked = await suggestStage(named(await community([a, b]), [a, b]));
  if (process.argv.includes("--json")) console.log(JSON.stringify(ranked));
  else for (const r of ranked.slice(0, 5)) console.log(`${r.stage.padEnd(11)} ${String(r.score).padStart(5)}  ${r.why.join(", ")}`);
}

// What a promo clip needs to know about each character, as JSON: name, tagline, drawing and bundle URLs, the names the
// forge gave its smashes and specials (moveNames), and its showpiece (the showman's biggest move).
// Usage: tsx scripts/showcase-info.ts <id or name> [<id or name> ...]
import { showOf } from "../shared/cpu-show";
import { roster } from "../shared/fighters/index";
import { bundleOf, community, load, moveNames, named } from "./showcase-lib";

const list = named(await community(), process.argv.slice(2));
await load(list);
console.log(JSON.stringify(await Promise.all(list.map(async (c) => ({
  id: c.id, name: c.name, tagline: c.tagline, drawingUrl: c.drawingUrl, bundleUrl: c.bundleUrl,
  moveNames: moveNames((await bundleOf(c)).source), showpiece: showOf(roster[c.id]).big.id,
})))));

// What a promo clip needs to know about each character, as JSON: name, tagline, drawing and bundle URLs, the names the
// forge gave its smashes, specials and own moves (moveNames; `own` lists the forge's own), how long each named move
// runs and its first active frame, and its showpiece (the showman's biggest move).
// Usage: tsx scripts/showcase-info.ts <id or name> [<id or name> ...]
import { showOf } from "../shared/cpu-show";
import { roster } from "../shared/fighters/index";
import { STANDARD, bundleOf, community, load, moveNames, named } from "./showcase-lib";

const list = named(await community(process.argv.slice(2)), process.argv.slice(2));
await load(list);
console.log(JSON.stringify(await Promise.all(list.map(async (c) => {
  const def = roster[c.id], names = moveNames((await bundleOf(c)).source, Object.keys(def.moves));
  const moves = Object.fromEntries(Object.keys(names).map((id) => {
    const hbs = def.moves[id].hitboxes;
    return [id, { total: def.moves[id].total, first: hbs.length ? Math.min(...hbs.map((h) => h.frames[0])) : null }];
  }));
  return { id: c.id, name: c.name, tagline: c.tagline, drawingUrl: c.drawingUrl, bundleUrl: c.bundleUrl, moveNames: names, own: Object.keys(names).filter((id) => !STANDARD.has(id)), moves, showpiece: showOf(def).big.id };
}))));

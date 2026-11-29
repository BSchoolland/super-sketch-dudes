// Four CPU matches on a scripted stage, headless, with a tally of what its script did. Usage: npx tsx scripts/stage-survey.ts <stage id>
import { loadForgedDir } from "../shared/gen/map-files";
import { createMatch, hashState, step } from "../shared/sim";
import { cpuInput } from "../shared/cpu";
import { HOUSE_ROSTER } from "../shared/house";
import { loadAllHouse } from "../test/house";
await loadAllHouse();
// a forged map: give its folder (e.g. client/public/forged/skyisland) instead of a stage id
const arg = process.argv[2] ?? "skyisland";
const stageId = arg.includes("/") ? (await loadForgedDir(arg, "survey")).stage.id : arg;
const ids = HOUSE_ROSTER.map((h) => h.id);
for (const seed of [1, 2, 3]) {
  const s = createMatch({ stage: stageId, seed, players: [0, 1, 2, 3].map((j) => ({ fighter: ids[(seed + j) % ids.length], cpu: 9 })), rules: { stocks: 3, time: 0 } } as never);
  const log: Record<string, number> = {};
  let prev = { ...s.stageVars }, onPlane = 0, onLog = 0, onBranch = 0, onSlope = 0;
  for (let i = 0; i < 18000 && !s.ended; i++) {
    s.events = [];
    step(s, s.fighters.map((f) => cpuInput(s, f.slot, 5 - (f.slot % 3))));
    const v = s.stageVars;
    if (v.tree !== prev.tree) log[`tree->${v.tree}`] = (log[`tree->${v.tree}`] ?? 0) + 1;
    for (const k of [0, 1]) if (v[`root${k}`] !== prev[`root${k}`]) log[`root${k}->${v[`root${k}`]}`] = (log[`root${k}->${v[`root${k}`]}`] ?? 0) + 1;
    for (const e of s.events) { if (e.t === "hit" && e.attacker === -1) log[`stage:${e.fx}`] = (log[`stage:${e.fx}`] ?? 0) + 1; if (e.t === "ko") log.ko = (log.ko ?? 0) + 1; if (e.t === "hit" && e.victim === -1) log.objHits = (log.objHits ?? 0) + 1; }
    for (const f of s.fighters) if (f.grounded) { if (f.platform === 12) onPlane++; if (f.platform >= 8 && f.platform <= 11) onLog++; if (f.platform >= 5 && f.platform <= 7) onBranch++; if (f.platform === 0) onSlope++; }
    prev = { ...v };
  }
  console.log(`seed ${seed}: frames ${s.frame} ended ${s.ended} winner ${s.winner} hash ${hashState(s)}`, JSON.stringify(log), { onPlane, onLog, onBranch, onSlope }, s.fighters.map((f) => `${f.id}:${f.stocks}/${f.falls}`).join(" "));
}

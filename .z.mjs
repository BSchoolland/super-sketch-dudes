import { chromium } from "playwright";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
p.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.log("console", m.type(), m.text().slice(0, 600)); });
p.on("pageerror", (e) => console.log("pageerror", String(e.stack ?? e).slice(0, 1200)));
await p.goto(`https://bschoolland.dev/super-sketch-staging/?quick=1&p1=cpu&p2=cpu&mapbundle=${process.argv[2]}`);
await p.waitForTimeout(12000);
await p.screenshot({ path: "/tmp/ssd-ship/quick.png" });
await b.close();

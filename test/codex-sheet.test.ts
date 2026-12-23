import { expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { drawSheetCodex } from "../generator/codex-sheet";

it("a codex sheet that hangs ends at its time limit, with the process under the launcher", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-sheet-"));
  fs.writeFileSync(path.join(dir, "codex"), `#!/bin/bash\nsleep 30 & echo $! > ${dir}/pid; wait\n`, { mode: 0o755 });
  const PATH = process.env.PATH;
  process.env.PATH = `${dir}:${PATH}`;
  const t0 = Date.now();
  try {
    await expect(drawSheetCodex("in.png", path.join(dir, "out.png"), "draw", 1000)).rejects.toThrow("ran out of time");
    expect(Date.now() - t0).toBeLessThan(10_000);
    const stat = `/proc/${fs.readFileSync(path.join(dir, "pid"), "utf8").trim()}/stat`;
    expect(!fs.existsSync(stat) || / Z /.test(fs.readFileSync(stat, "utf8"))).toBe(true);
  } finally {
    process.env.PATH = PATH;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

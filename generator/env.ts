import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MACHINE = path.join(os.homedir(), ".config/sketch-generator/env");

let loaded = false;

/**
 * Fills process.env from generator/.env, then ~/.config/sketch-generator/env; variables already set win. Run before
 * anything reads a setting (generator/load-env.ts, imported first).
 */
export function loadGeneratorEnv(): void {
  if (loaded) return;
  loaded = true;
  for (const file of [new URL("./.env", import.meta.url).pathname, MACHINE]) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      const m = /^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
    }
  }
}

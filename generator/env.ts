import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MACHINE = path.join(os.homedir(), ".config/sketch-generator/env");

// Names from before the generator had its name: the units installed then set these (EnvironmentFile
// ~/.config/sketch-forge/env), and that file was the machine config. Drop them with the forge/ shims once
// generator/live/migrate-host.sh has run.
const LEGACY_MACHINE = path.join(os.homedir(), ".config/sketch-forge/env");
const LEGACY_NAMES: Record<string, string> = {
  FORGE_TOKEN: "GENERATOR_TOKEN",
  FORGE_ALERT_WEBHOOK: "GENERATOR_ALERT_WEBHOOK",
  FORGE_SHEET_BACKEND: "GENERATOR_SHEET_BACKEND",
  FORGE_CONCURRENCY: "GENERATOR_CONCURRENCY",
  FORGE_MODEL: "GENERATOR_MODEL",
  FORGE_EFFORT: "GENERATOR_EFFORT",
  FORGE_CLAUDE_BIN: "GENERATOR_CLAUDE_BIN",
  FORGE_TIMEOUT_MIN: "GENERATOR_TIMEOUT_MIN",
  FORGE_CODEX_WEEKLY_CAP: "GENERATOR_CODEX_WEEKLY_CAP",
  MAP_FORGE_CONCURRENCY: "MAP_GENERATOR_CONCURRENCY",
  MAP_FORGE_TIMEOUT_MIN: "MAP_GENERATOR_TIMEOUT_MIN",
};

let loaded = false;

/**
 * Fills process.env from generator/.env, then ~/.config/sketch-generator/env; variables already set win. Run before
 * anything reads a setting (generator/load-env.ts, imported first).
 */
export function loadGeneratorEnv(): void {
  if (loaded) return;
  loaded = true;
  const machine = fs.existsSync(MACHINE) ? MACHINE : LEGACY_MACHINE;
  const read: string[] = [];
  for (const file of [new URL("./.env", import.meta.url).pathname, machine]) {
    if (!fs.existsSync(file)) continue;
    read.push(file);
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      const m = /^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
    }
  }
  const used = Object.entries(LEGACY_NAMES).filter(([old, now]) => process.env[old] !== undefined && process.env[now] === undefined);
  for (const [old, now] of used) process.env[now] = process.env[old];
  if (machine === LEGACY_MACHINE && read.includes(machine)) console.warn(`LEGACY CONFIG: read ${LEGACY_MACHINE}; it moves to ${MACHINE} (generator/live/migrate-host.sh)`);
  if (used.length) {
    console.warn(`LEGACY ENV NAMES: ${used.map(([old, now]) => `${old} as ${now}`).join(", ")}. Rename them where they're set `
      + `(the systemd unit's EnvironmentFile, ${read.length ? read.join(", ") : "the environment"}): generator/live/migrate-host.sh adds the new names.`);
  }
}

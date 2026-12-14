import { CPU_TIERS, DEFAULT_TIER } from "./cpu-skill";

/**
 * The settings kept on the player's account, so they follow them to any device. Controls (keys, pad, touch) stay with
 * the device they were set on.
 */
export interface AccountSettings {
  volume: number; music: number;
  /** Index into the client's MAYHEM steps: how often a new fighter drops into the title screen fight. */
  mayhem: number;
  tapJump: boolean; rumble: boolean;
  /** A room's rules when they host it: stocks, and minutes (0: no time limit). */
  stocks: number; time: number;
  cpuTier: number;
  /** The draw pad's ADVANCED toggle: the colour wheel. */
  advanced: boolean;
  /** The stage picker's LEGACY MAPS toggle: the built-in stages beside the generated maps. */
  legacyMaps: boolean;
  /** The fighters' own sounds (their second pass): the meme sounds, the taunt's and the win's. */
  memeSounds: boolean;
}

export const ACCOUNT_DEFAULTS: AccountSettings = {
  volume: 0.8, music: 0.5, mayhem: 1, tapJump: true, rumble: true, stocks: 3, time: 0, cpuTier: DEFAULT_TIER,
  advanced: false, legacyMaps: false, memeSounds: true,
};

/** What a player chose: only the settings they moved off the default, so a changed default reaches everyone else. */
export type ChosenSettings = Partial<AccountSettings>;

export const MAYHEM_STEPS = 4;

type Check = (v: unknown) => boolean;
const bool: Check = (v) => typeof v === "boolean";
const share: Check = (v) => typeof v === "number" && v >= 0 && v <= 1;
const int = (lo: number, hi: number): Check => (v) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
const CHECKS: Record<keyof AccountSettings, Check> = {
  volume: share, music: share, mayhem: int(0, MAYHEM_STEPS - 1), tapJump: bool, rumble: bool,
  stocks: int(1, 99), time: int(0, 99), cpuTier: int(0, CPU_TIERS.length), advanced: bool, legacyMaps: bool, memeSounds: bool,
};
const ACCOUNT_KEYS = Object.keys(ACCOUNT_DEFAULTS) as (keyof AccountSettings)[];

/** The account settings in `from` (which may hold more, like the client's controls) that differ from the defaults. */
export function chosenOf(from: AccountSettings): ChosenSettings {
  return Object.fromEntries(ACCOUNT_KEYS.filter((k) => from[k] !== ACCOUNT_DEFAULTS[k]).map((k) => [k, from[k]]));
}

/** A client's chosen settings, or why they aren't: each one known and in range. */
export function parseChosenSettings(v: unknown): ChosenSettings | string {
  if (!v || typeof v !== "object" || Array.isArray(v)) return "settings must be an object";
  const o = v as Record<string, unknown>;
  for (const [k, value] of Object.entries(o)) {
    if (!(k in CHECKS)) return `no such setting: ${k}`;
    if (!CHECKS[k as keyof AccountSettings](value)) return `${k}: ${JSON.stringify(value)} isn't one`;
  }
  return o as ChosenSettings;
}

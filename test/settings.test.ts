import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ACCOUNT_DEFAULTS, chosenOf, parseChosenSettings } from "../shared/settings";
import { initLibrary, keepSettings, markPlayed } from "../server/library";

describe("account settings", () => {
  it("keeps only what was moved off the default", () => {
    expect(chosenOf({ ...ACCOUNT_DEFAULTS })).toEqual({});
    expect(chosenOf({ ...ACCOUNT_DEFAULTS, memeSounds: false, volume: 0.3, keys: { jump: "KeyK" } } as typeof ACCOUNT_DEFAULTS)).toEqual({ memeSounds: false, volume: 0.3 });
  });

  it("takes known settings in range and refuses the rest", () => {
    expect(parseChosenSettings({ memeSounds: false, mayhem: 2 })).toEqual({ memeSounds: false, mayhem: 2 });
    expect(parseChosenSettings({})).toEqual({});
    expect(parseChosenSettings({ keys: {} })).toBe("no such setting: keys");
    expect(parseChosenSettings({ mayhem: 4 })).toBe("mayhem: 4 isn't one");
    expect(parseChosenSettings({ volume: 2 })).toBe("volume: 2 isn't one");
    expect(parseChosenSettings({ memeSounds: "off" })).toBe('memeSounds: "off" isn\'t one');
    expect(parseChosenSettings([])).toBe("settings must be an object");
  });

  it("comes back with every visit once the game has sent some, and across a restart", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "settings-"));
    initLibrary(dir);
    const player = { id: "google-1", name: "P", avatar: null };
    expect(markPlayed(player, "0.3.0").settings).toBeNull();
    keepSettings(player.id, { memeSounds: false });
    expect(markPlayed(player, "0.3.0").settings).toEqual({ memeSounds: false });
    initLibrary(dir);
    expect(markPlayed(player, "0.3.0").settings).toEqual({ memeSounds: false });
  });
});

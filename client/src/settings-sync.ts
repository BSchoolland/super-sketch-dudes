import { account, api } from "./account";
import { settings, storeSettings } from "./screens/ui";
import { setMusicVolume, setVolume } from "./audio/audio";
import { setMemeSounds } from "./audio/fighter-sounds";
import { ACCOUNT_DEFAULTS, chosenOf, type ChosenSettings } from "../../shared/settings";

/** How long settings wait after the last change before they go to the account: a volume stepped five times is one save. */
const SEND_AFTER_MS = 1000;
let pending: ReturnType<typeof setTimeout> | null = null;

/** The sound settings, on the live mix. */
export function applySoundSettings(): void {
  setVolume(settings.volume);
  setMusicVolume(settings.music);
  setMemeSounds(settings.memeSounds);
}

/** The settings, to the player's account. */
export function sendSettings(): void {
  if (!account.session) return;
  if (pending) clearTimeout(pending);
  pending = setTimeout(() => {
    pending = null;
    api<void>("/me/settings", { method: "POST", body: JSON.stringify(chosenOf(settings)) })
      .catch((error: unknown) => console.error("saving settings to the account failed", error));
  }, SEND_AFTER_MS);
}

/** Signed in or back: the account's settings win over this device's; an account without any takes this device's. */
export function takeAccountSettings(kept: ChosenSettings | null): void {
  if (!kept) { sendSettings(); return; }
  Object.assign(settings, ACCOUNT_DEFAULTS, kept);
  storeSettings();
  applySoundSettings();
}

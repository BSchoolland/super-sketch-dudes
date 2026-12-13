import { B, type InputFrame } from "../../../shared/input";

/** Practice's helpers read the taunt key held with shield, special or a firm up/down. */
const HELPER_BUTTONS = B.SHIELD | B.SPECIAL;
const HELPER_STICK = 60;

/**
 * In practice the taunt key is also the helper key, so the fighter doesn't see it while it's held: let go without
 * having used a helper, it reaches the sim as one frame's press and the fighter taunts.
 */
export class PracticeKey {
  private held = false;
  private helped = false;

  /** The input the sim gets for this frame of the player's. */
  filter(raw: InputFrame): InputFrame {
    let taunt = false;
    if (raw.b & B.TAUNT) {
      if (!this.held) { this.held = true; this.helped = false; }
      if ((raw.b & HELPER_BUTTONS) || Math.abs(raw.y) >= HELPER_STICK) this.helped = true;
    } else if (this.held) {
      this.held = false;
      taunt = !this.helped;
    }
    return { ...raw, b: taunt ? raw.b | B.TAUNT : raw.b & ~B.TAUNT };
  }
}

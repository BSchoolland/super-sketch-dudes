import { account } from "./account";

/** How often, at most, a changing draft is written. */
const EVERY_MS = 1000;

/**
 * Something being made (a character's drawing, a map), kept in this browser for whoever is signed in, so a closed tab
 * or a crash doesn't lose it. The screens making it call `keep` every frame and `clear` once it has been sent or
 * thrown away; the next one opened picks it up with `load`.
 */
export class Draft<T> {
  private rev: unknown;
  private savedAt = -Infinity;
  private writing = false;
  /** Sent or thrown away: nothing more is written, not even a write already under way. */
  private done = false;

  constructor(private what: "character" | "map", private store: Storage = localStorage) {}

  private get key(): string {
    return `sketchbattle.draft.${this.what}.${account.player?.id ?? "nobody"}`;
  }

  load(): T | null {
    const raw = this.store.getItem(this.key);
    if (raw === null) return null;
    try {
      return JSON.parse(raw) as T;
    } catch (error) {
      console.error(`the ${this.what} draft wasn't readable and was dropped`, error);
      this.store.removeItem(this.key);
      return null;
    }
  }

  /** Writes what `make` gives (null: nothing worth keeping, the draft goes) when `rev` has changed, at most once a second. */
  keep(rev: unknown, make: () => T | null | Promise<T | null>): void {
    if (this.done || rev === this.rev || this.writing || performance.now() - this.savedAt < EVERY_MS) return;
    this.rev = rev;
    this.savedAt = performance.now();
    this.writing = true;
    Promise.resolve()
      .then(make)
      .then((value) => {
        if (this.done) return;
        if (value === null) this.store.removeItem(this.key);
        else this.store.setItem(this.key, JSON.stringify(value));
      })
      .catch((error: unknown) => console.error(`the ${this.what} draft couldn't be kept`, error))
      .finally(() => { this.writing = false; });
  }

  clear(): void {
    this.done = true;
    this.store.removeItem(this.key);
  }
}

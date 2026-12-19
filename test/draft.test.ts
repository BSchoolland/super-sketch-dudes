import { describe, expect, it, vi } from "vitest";
import { Draft } from "../client/src/draft";

vi.hoisted(() => { (globalThis as Record<string, unknown>).__BUILD__ = "test"; });

function memory(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => { m.delete(k); },
    setItem: (k, v) => { m.set(k, v); },
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("drafts", () => {
  it("keeps what's being made when it changes, at most once a second, and picks it up again", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const store = memory();
    const d = new Draft<{ n: number }>("map", store);
    d.keep(1, () => ({ n: 1 }));
    await settle();
    expect(new Draft<{ n: number }>("map", store).load()).toEqual({ n: 1 });
    d.keep(2, () => ({ n: 2 }));
    await settle();
    expect(d.load()).toEqual({ n: 1 });
    vi.advanceTimersByTime(1000);
    d.keep(2, () => ({ n: 2 }));
    await settle();
    expect(d.load()).toEqual({ n: 2 });
    vi.useRealTimers();
  });

  it("goes when there's nothing worth keeping, or once it's been sent, even with a write under way", async () => {
    const store = memory();
    const d = new Draft<string>("character", store);
    d.keep(1, () => "drawing");
    await settle();
    let finish!: (v: string) => void;
    const later = new Draft<string>("character", store);
    later.keep(1, () => new Promise<string>((r) => { finish = r; }));
    await settle();
    later.clear();
    finish("more drawing");
    await settle();
    expect(later.load()).toBeNull();
    later.keep(2, () => "after it was sent");
    await settle();
    expect(later.load()).toBeNull();

    const blank = new Draft<string | null>("map", store);
    blank.keep(1, () => "a map");
    await settle();
    const again = new Draft<string | null>("map", store);
    again.keep(1, () => null);
    await settle();
    expect(again.load()).toBeNull();
  });

  it("drops a draft it can't read, loudly", () => {
    const store = memory();
    store.setItem("sketchbattle.draft.map.nobody", "{not json");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(new Draft("map", store).load()).toBeNull();
    expect(error).toHaveBeenCalled();
    expect(store.getItem("sketchbattle.draft.map.nobody")).toBeNull();
    error.mockRestore();
  });
});

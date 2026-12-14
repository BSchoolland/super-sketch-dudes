import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { carryEvent, endUncarried, finish, finishOpen, initEvents } from "../server/events";
import { readEvents } from "../server/eventlog";

describe("events carried over a restart", () => {
  it("keeps one event per job across a restart, notes the restart on it, and ends loudly what nothing took up", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "carried-"));
    initEvents(dir);
    const job = carryEvent("polish:a", "polish", "polish-a").event.set("timeline", [{ status: "running" }]);
    const orphan = carryEvent("polish:b", "polish", "polish-b").event;
    expect(carryEvent("polish:c", "polish", "polish-c").resumed).toBe(false);

    // the process ends: carried events stay open, the rest end with it
    finishOpen("SIGINT");
    const ended = Object.fromEntries(readEvents(dir).map((e) => [e.trace, e]));
    expect(ended["polish-a"]).toMatchObject({ final: false });
    expect(ended["polish-a"].business.exit).toBeUndefined();

    // the next process
    initEvents(dir);
    const again = carryEvent("polish:a", "polish", "polish-a");
    expect(again.resumed).toBe(true);
    expect(again.event.id).toBe(job.id);
    expect(again.event.business.timeline).toEqual([{ status: "running" }]);
    expect(again.event.business.restarts).toEqual([expect.objectContaining({ exit: "SIGINT" })]);
    endUncarried();
    finish(again.event);

    const after = readEvents(dir);
    expect(after.filter((e) => e.trace === "polish-a")).toHaveLength(1);
    const lost = after.find((e) => e.id === orphan.id)!;
    expect(lost).toMatchObject({ final: true, level: "error" });
    expect(lost.issues[0].message).toMatch(/polish:b was open when the process ended \(SIGINT\) and nothing took it up/);
    expect(fs.existsSync(path.join(dir, "carried-events.json"))).toBe(false);
  });
});

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { SHIPPED_AS, SHIPPED_MAPS } from "../client/src/mapgen/load";

describe("the shipped maps", () => {
  it("are known by the site maps they were made as", () => {
    for (const [stage, id] of Object.entries(SHIPPED_AS)) {
      const bundle = JSON.parse(fs.readFileSync(`client/public/${SHIPPED_MAPS[stage]}`, "utf8")) as { id: string };
      expect(bundle.id, stage).toBe(id);
    }
  });
});

import { expect, it } from "vitest";

it("the whole client loads without a page: what it does to one starts at mount", async () => {
  expect(typeof document).toBe("undefined");
  expect(typeof (await import("../client/src/app")).mount).toBe("function");
});

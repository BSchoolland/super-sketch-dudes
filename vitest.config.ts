import { defineConfig } from "vitest/config";

export default defineConfig({
  define: { __BUILD__: JSON.stringify("test") },
  // many tests boot servers, build fighters or play whole matches: 5 s fails them on a busy machine
  test: { testTimeout: 30_000, hookTimeout: 30_000 },
});

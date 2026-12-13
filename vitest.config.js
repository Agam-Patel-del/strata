// @ts-check

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Integration tests run real git and parse workers. Shared CI runners (2 vCPU)
    // are about 3x slower than a developer machine, so they get more headroom; a hung
    // test still fails within a minute.
    testTimeout: process.env.CI ? 60_000 : 15_000,
  },
});

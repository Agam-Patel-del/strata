// @ts-check

import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Integration tests run real git and parse workers. Shared CI runners (2 vCPU)
    // are about 3x slower than a developer machine, so they get more headroom; a hung
    // test still fails within a minute.
    testTimeout: process.env.CI ? 60_000 : 15_000,
    // `strata index` records repositories in $STRATA_HOME/repos.json; tests must
    // never write to the user's own registry.
    env: { STRATA_HOME: join(tmpdir(), `strata-test-home-${process.pid}`) },
  },
});

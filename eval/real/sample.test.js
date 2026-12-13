// @ts-check

import { describe, expect, it } from "vitest";
import { numstatNewPath } from "./sample.js";

describe("held-out sampler", () => {
  it("reads the new path of a numstat rename", () => {
    expect(numstatNewPath("lib/utils.js")).toEqual({
      path: "lib/utils.js",
      renamed: false,
    });
    expect(numstatNewPath("old.js => new.js")).toEqual({
      path: "new.js",
      renamed: true,
    });
    expect(numstatNewPath("src/{time.ts => timeout.ts}")).toEqual({
      path: "src/timeout.ts",
      renamed: true,
    });
    expect(numstatNewPath("lib/{express => }/plugins/logger.js")).toEqual({
      path: "lib/plugins/logger.js",
      renamed: true,
    });
    expect(numstatNewPath("{a => b}/x.js")).toEqual({
      path: "b/x.js",
      renamed: true,
    });
  });
});

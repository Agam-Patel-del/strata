import { describe, expect, it } from "vitest";
import { __testing } from "../src/parse/worker.js";

const { makeSketch, hash32 } = __testing;

/**
 * The original definition: for every seed, hash every shingle position.
 * @param {string[]} tokens
 */
function referenceSketch(tokens) {
  const sketch = [];
  for (let seed = 0; seed < 64; seed += 1) {
    let minimum = 0xffffffff;
    if (tokens.length === 0) minimum = hash32("", seed);
    for (let index = 0; index < tokens.length; index += 1) {
      const shingle = tokens.slice(index, index + 3).join("\u001f");
      minimum = Math.min(minimum, hash32(shingle, seed));
    }
    sketch.push(minimum);
  }
  return sketch;
}

/** Deterministic pseudo-random tokens, with repeats and non-ASCII text. */
function tokensFor(/** @type {number} */ seed, /** @type {number} */ n) {
  const vocab = [
    "ID",
    "(",
    ")",
    "{",
    "}",
    "return",
    "+",
    "string:é",
    "number:42",
    "=>",
    "😀",
  ];
  let x = seed * 2654435761;
  return Array.from({ length: n }, () => {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    return vocab[x % vocab.length];
  });
}

describe("makeSketch", () => {
  it("matches the reference definition exactly", () => {
    for (const n of [0, 1, 2, 3, 7, 50, 400]) {
      for (let seed = 1; seed <= 5; seed += 1) {
        const tokens = tokensFor(seed, n);
        expect(makeSketch(tokens)).toEqual(referenceSketch(tokens));
      }
    }
  });
});

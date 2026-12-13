// The extractor computes every symbol's token streams from one list of the file's
// leaves (worker.js collectLeaves). This checks it against the original
// definition, a walk of each node's own subtree, for every node of every tree.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import fc from "fast-check";
import Parser from "web-tree-sitter";
import { beforeAll, describe, expect, it } from "vitest";
import { __testing } from "../src/parse/worker.js";

const { collectLeaves, toSymbol, makeSketch } = __testing;
const require = createRequire(import.meta.url);
const grammars = require
  .resolve("tree-sitter-wasms/package.json")
  .replace(/package\.json$/, "out/");

/** @type {Parser} */
let parser;
/** @type {Record<string, Parser.Language>} */
const languages = {};

beforeAll(async () => {
  await Parser.init();
  parser = new Parser();
  languages.typescript = await Parser.Language.load(
    `${grammars}tree-sitter-typescript.wasm`,
  );
  languages.tsx = await Parser.Language.load(`${grammars}tree-sitter-tsx.wasm`);
});

/** @param {string} input */
const sha256 = (input) => createHash("sha256").update(input).digest("hex");

/** @param {string} type */
const isIdentifier = (type) =>
  type === "identifier" ||
  type.endsWith("_identifier") ||
  type === "shorthand_property_identifier";

/**
 * @param {Parser.SyntaxNode} node
 * @param {Array<{ id: boolean, text: string }>} out
 * @param {Parser.SyntaxNode|null} skip
 */
function subtreeTokens(node, out, skip = null) {
  if (node.type === "comment") return;
  if (
    skip &&
    node.startIndex === skip.startIndex &&
    node.endIndex === skip.endIndex &&
    node.type === skip.type
  )
    return;
  if (node.childCount === 0) {
    const text = node.text;
    if (!text) return;
    const id = isIdentifier(node.type);
    out.push({ id, text: id ? text : `${node.type}:${text}` });
    return;
  }
  for (const child of node.children) subtreeTokens(child, out, skip);
}

/** @param {Array<{ id: boolean, text: string }>} tokens */
const normalized = (tokens) => tokens.map((t) => (t.id ? "ID" : t.text));

/**
 * The hashes of a symbol at `node`, by walking its subtree (the definition).
 * @param {Parser.SyntaxNode} node
 * @param {string} qualifiedName
 */
function referenceHashes(node, qualifiedName) {
  /** @type {Array<{ id: boolean, text: string }>} */
  const all = [];
  subtreeTokens(node, all);
  const tokenStream = normalized(all);
  const body = node.childForFieldName("body");
  /** @type {Array<{ id: boolean, text: string }>} */
  const signature = [];
  /** @type {Array<{ id: boolean, text: string }>} */
  const bodyTokens = [];
  if (body) {
    for (const child of node.children) {
      if (
        child.startIndex === body.startIndex &&
        child.endIndex === body.endIndex
      )
        continue;
      subtreeTokens(child, signature);
    }
    subtreeTokens(body, bodyTokens);
  }
  /** @type {Array<{ id: boolean, text: string }>} */
  const named = [];
  subtreeTokens(node, named, node.childForFieldName("name"));
  const uses = new Map();
  for (const t of named)
    if (t.id) uses.set(t.text, (uses.get(t.text) ?? 0) + 1);
  const numbering = new Map();
  const alpha = named.map((t) => {
    if (!t.id) return t.text;
    if (uses.get(t.text) < 2) return `=${t.text}`;
    if (!numbering.has(t.text)) numbering.set(t.text, numbering.size);
    return `#${numbering.get(t.text)}`;
  });
  return {
    signatureHash: sha256(
      `${qualifiedName}\u001e${normalized(body ? signature : all).join("\u001e")}`,
    ),
    normalizedHash: sha256(tokenStream.join("\u001e")),
    bodyNormalizedHash: sha256(
      (body ? normalized(bodyTokens) : tokenStream).join("\u001e"),
    ),
    exactTokenHash: sha256(named.map((t) => t.text).join("\u001e")),
    alphaHash: sha256(alpha.join("\u001e")),
    sketch: makeSketch(tokenStream),
    tokenCount: tokenStream.length,
  };
}

/**
 * Compare both definitions on every node of the parsed source.
 * @param {string} source
 * @param {"typescript"|"tsx"} language
 */
function compareAllNodes(source, language) {
  parser.setLanguage(languages[language]);
  const tree = parser.parse(source);
  try {
    const leaves = collectLeaves(tree);
    let nodes = 0;
    /** @type {Parser.SyntaxNode[]} */
    const stack = [tree.rootNode];
    while (stack.length > 0) {
      const node = /** @type {Parser.SyntaxNode} */ (stack.pop());
      nodes += 1;
      const symbol = toSymbol(leaves, node, "function", "n");
      expect(
        {
          signatureHash: symbol.signatureHash,
          normalizedHash: symbol.normalizedHash,
          bodyNormalizedHash: symbol.bodyNormalizedHash,
          exactTokenHash: symbol.exactTokenHash,
          alphaHash: symbol.alphaHash,
          sketch: symbol.sketch,
          tokenCount: symbol.tokenCount,
        },
        `${node.type} at ${node.startIndex}`,
      ).toEqual(referenceHashes(node, "n"));
      stack.push(...node.children);
    }
    return nodes;
  } finally {
    tree.delete();
  }
}

describe("leaf-range token streams", () => {
  const sources = [
    [
      "class A { /* c */ m(/* p */ a, b) /* r */ { return a /* x */ + b; } }",
      "typescript",
    ],
    [
      "function f<T>(x: T /* t */): T { // trailing\n  const g = () => x;\n  return g(); }",
      "typescript",
    ],
    ["export default class { ['k'](q) { return q.q; } #p = (a) => a; }", "tsx"],
    ["const ü = 'é😀'; function 名前(引数) { return `${引数}😀`; }", "tsx"],
    ["const el = <div a={1}>{/* c */ x}<b>text</b></div>;", "tsx"],
    ["function (a, { b, c: [d] }) { return a +", "tsx"],
    [
      "interface I { x: number; m(a: string): void } enum E { A = 1 }",
      "typescript",
    ],
    ["\ufeff/** doc */\r\nfunction f() {\r\n  return 1;\r\n}\r\n", "tsx"],
  ];

  it.each(sources)("matches the subtree walk on %#", (source, language) => {
    expect(
      compareAllNodes(source, /** @type {"typescript"|"tsx"} */ (language)),
    ).toBeGreaterThan(5);
  });

  it("matches the subtree walk on generated source", () => {
    const snippets = sources.map(([source]) => source);
    fc.assert(
      fc.property(
        fc
          .array(
            fc.oneof(fc.constantFrom(...snippets), fc.string({ maxLength: 8 })),
            { maxLength: 12 },
          )
          .map((parts) => parts.join("\n")),
        fc.constantFrom("typescript", "tsx"),
        (source, language) => {
          compareAllNodes(source, /** @type {"typescript"|"tsx"} */ (language));
        },
      ),
      { numRuns: 150 },
    );
  }, 60_000);
});

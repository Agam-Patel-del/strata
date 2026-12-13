// @ts-check

import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import Parser from "web-tree-sitter";

const require = createRequire(import.meta.url);
const grammarDirectory = require
  .resolve("tree-sitter-wasms/package.json")
  .replace(/package\.json$/, "out/");
const MAX_SYMBOLS_PER_BLOB = 10_000;
const MAX_IMPORTS_PER_BLOB = 1_000;
const languageCache = new Map();
let initialized = false;
/** @type {Parser|null} */
let parser = null;
/**
 * Deadline (performance.now() ms) of the job currently running in this worker.
 * Extraction checks it cooperatively so a huge file cannot run unbounded after parsing.
 */
let jobDeadline = Number.POSITIVE_INFINITY;

/** Throw the parse timeout error once the current job's deadline has passed. */
function checkDeadline() {
  if (performance.now() > jobDeadline) {
    throw new Error(
      "parse_timeout: symbol extraction exceeded the parse timeout",
    );
  }
}

/**
 * @typedef {object} ExtractedSymbol
 * @property {string} qualifiedName
 * @property {string} kind
 * @property {number} startLine
 * @property {number} endLine
 * @property {string} signatureHash
 * @property {string} bodyHash
 * @property {string} normalizedHash
 * @property {string} bodyNormalizedHash normalized tokens of the body alone (the
 *   whole symbol when it has no body field)
 * @property {string} exactTokenHash tokens with identifiers kept (whitespace and
 *   comments ignored), without the symbol's own name
 * @property {string} alphaHash as `exactTokenHash`, but identifiers used two or
 *   more times are numbered by first use, so a consistent rename keeps the hash
 * @property {number[]} sketch
 * @property {number} tokenCount
 * @property {string[]} [aliases]
 */

/**
 * @param {string} language
 * @returns {Promise<Parser.Language>}
 */
async function loadLanguage(language) {
  const cached = languageCache.get(language);
  if (cached) return cached;

  const filename =
    language === "typescript"
      ? "tree-sitter-typescript.wasm"
      : language === "tsx"
        ? "tree-sitter-tsx.wasm"
        : "tree-sitter-javascript.wasm";
  const loaded = await Parser.Language.load(`${grammarDirectory}${filename}`);
  languageCache.set(language, loaded);
  return loaded;
}

/**
 * @param {string} input
 * @param {number} seed
 * @returns {number}
 */
function hash32(input, seed) {
  let hash = (2166136261 ^ seed) >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash;
}

/**
 * @param {string} input
 */
function sha256(input) {
  return createHash("sha256").update(input).digest("hex");
}

const SKETCH_SEEDS = 64;
const SHINGLE_SIZE = 3;

/**
 * MinHash sketch of the token 3-shingles: for each of 64 seeds, the minimum seeded
 * FNV-1a hash (`hash32(shingle, seed)`) over all shingles.
 *
 * Each distinct shingle is built once and all 64 seeded hashes are computed in one
 * pass over its characters. Duplicates cannot change a minimum, so the result is
 * identical to hashing every shingle position for every seed, at a fraction of
 * the cost (that version rebuilt each shingle string 64 times).
 * @param {string[]} tokens
 * @returns {number[]}
 */
function makeSketch(tokens) {
  if (tokens.length === 0) {
    return Array.from({ length: SKETCH_SEEDS }, (_, seed) => hash32("", seed));
  }
  const shingles = new Set();
  for (let index = 0; index < tokens.length; index += 1) {
    shingles.add(tokens.slice(index, index + SHINGLE_SIZE).join("\u001f"));
  }
  const minimum = new Uint32Array(SKETCH_SEEDS).fill(0xffffffff);
  const state = new Uint32Array(SKETCH_SEEDS);
  let processed = 0;
  for (const shingle of shingles) {
    if ((processed++ & 255) === 0) checkDeadline();
    for (let seed = 0; seed < SKETCH_SEEDS; seed += 1) {
      state[seed] = (2166136261 ^ seed) >>> 0;
    }
    for (let index = 0; index < shingle.length; index += 1) {
      const code = shingle.charCodeAt(index);
      for (let seed = 0; seed < SKETCH_SEEDS; seed += 1) {
        state[seed] = Math.imul(state[seed] ^ code, 16777619);
      }
    }
    for (let seed = 0; seed < SKETCH_SEEDS; seed += 1) {
      if (state[seed] < minimum[seed]) minimum[seed] = state[seed];
    }
  }
  return Array.from(minimum);
}

/** Exported for tests: the sketch function and its reference definition. */
export const __testing = { makeSketch, hash32 };

/**
 * @param {Parser.SyntaxNode} node
 * @param {string[]} tokens
 */
function collectTokens(node, tokens) {
  if (node.type === "comment") return;
  if (node.childCount === 0) {
    const text = node.text;
    if (!text) return;
    const identifier =
      node.type === "identifier" ||
      node.type.endsWith("_identifier") ||
      node.type === "property_identifier" ||
      node.type === "type_identifier" ||
      node.type === "shorthand_property_identifier";
    tokens.push(identifier ? "ID" : `${node.type}:${text}`);
    return;
  }
  for (const child of node.children) collectTokens(child, tokens);
}

/**
 * Leaf tokens with identifier text kept, skipping comments and the node `skip`.
 * @param {Parser.SyntaxNode} node
 * @param {Array<{ id: boolean, text: string }>} out
 * @param {Parser.SyntaxNode|null} skip
 */
function collectIdentifierTokens(node, out, skip) {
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
    const id =
      node.type === "identifier" ||
      node.type.endsWith("_identifier") ||
      node.type === "shorthand_property_identifier";
    out.push({ id, text: id ? text : `${node.type}:${text}` });
    return;
  }
  for (const child of node.children) collectIdentifierTokens(child, out, skip);
}

/**
 * The identifier-preserving hashes of a symbol (see ExtractedSymbol).
 * @param {Parser.SyntaxNode} node
 * @returns {{ exactTokenHash: string, alphaHash: string }}
 */
function identifierHashes(node) {
  /** @type {Array<{ id: boolean, text: string }>} */
  const tokens = [];
  collectIdentifierTokens(node, tokens, node.childForFieldName("name"));
  /** @type {Map<string, number>} */
  const uses = new Map();
  for (const t of tokens)
    if (t.id) uses.set(t.text, (uses.get(t.text) ?? 0) + 1);
  /** @type {Map<string, number>} */
  const numbering = new Map();
  const alpha = tokens.map((t) => {
    if (!t.id) return t.text;
    // Used once: a reference (a callee, an operand), kept by name. Used more:
    // declared and used here (a local, a parameter), numbered by first use.
    if ((uses.get(t.text) ?? 0) < 2) return `=${t.text}`;
    let n = numbering.get(t.text);
    if (n === undefined) {
      n = numbering.size;
      numbering.set(t.text, n);
    }
    return `#${n}`;
  });
  return {
    exactTokenHash: sha256(tokens.map((t) => t.text).join("\u001e")),
    alphaHash: sha256(alpha.join("\u001e")),
  };
}

/**
 * @param {Parser.SyntaxNode} node
 * @param {string[]} tokens
 */
function collectSignatureTokens(node, tokens) {
  const body = node.childForFieldName("body");
  if (body === null) {
    collectTokens(node, tokens);
    return;
  }
  for (const child of node.children) {
    if (
      child.startIndex === body.startIndex &&
      child.endIndex === body.endIndex
    ) {
      continue;
    }
    collectTokens(child, tokens);
  }
}

/**
 * @param {Parser.SyntaxNode} node
 * @param {string} kind
 * @param {string} qualifiedName
 * @returns {ExtractedSymbol}
 */
function toSymbol(node, kind, qualifiedName) {
  /** @type {string[]} */
  const tokenStream = [];
  collectTokens(node, tokenStream);
  /** @type {string[]} */
  const signatureTokens = [];
  collectSignatureTokens(node, signatureTokens);
  const body = node.childForFieldName("body");
  /** @type {string[]} */
  let bodyTokens = tokenStream;
  if (body) {
    bodyTokens = [];
    collectTokens(body, bodyTokens);
  }

  return {
    qualifiedName,
    kind,
    startLine: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
    signatureHash: sha256(
      `${qualifiedName}\u001e${signatureTokens.join("\u001e")}`,
    ),
    bodyHash: sha256(textWithoutOwnName(node)),
    normalizedHash: sha256(tokenStream.join("\u001e")),
    bodyNormalizedHash: sha256(bodyTokens.join("\u001e")),
    ...identifierHashes(node),
    sketch: makeSketch(tokenStream),
    tokenCount: tokenStream.length,
  };
}

/**
 * The node's source text with its own declared name cut out, so a declaration that
 * is only renamed (`function foo` -> `function bar`) keeps its body hash. Nodes
 * without a name field (an arrow function assigned to a variable) are unchanged.
 * @param {Parser.SyntaxNode} node
 */
function textWithoutOwnName(node) {
  const nameNode = node.childForFieldName("name");
  if (!nameNode) return node.text;
  const text = node.text;
  const start = nameNode.startIndex - node.startIndex;
  const end = nameNode.endIndex - node.startIndex;
  // startIndex counts UTF-8 bytes in web-tree-sitter; slice on code units only when
  // the prefix is ASCII-safe, else fall back to the name's text position.
  if (text.slice(start, end) === nameNode.text) {
    return `${text.slice(0, start)}\u0000${text.slice(end)}`;
  }
  const at = text.indexOf(nameNode.text);
  return at < 0
    ? text
    : `${text.slice(0, at)}\u0000${text.slice(at + nameNode.text.length)}`;
}

/**
 * @param {Parser.SyntaxNode} node
 * @returns {string}
 */
function nodeName(node) {
  const nameNode =
    node.childForFieldName("name") ??
    node.childForFieldName("property") ??
    node.childForFieldName("key");
  if (nameNode) return nameNode.text;
  return "";
}

/**
 * @param {Parser.SyntaxNode} root
 * @returns {{ symbols: ExtractedSymbol[], truncated: boolean }}
 */
function extractSymbols(root) {
  /** @type {ExtractedSymbol[]} */
  const symbols = [];
  /** @type {Map<string, number>} */
  const anonymousOrdinals = new Map();
  /** Uses of each callback name per parent, to number repeats (`#2`). */
  const callbackNames = new Map();
  let truncated = false;

  /**
   * @param {Parser.SyntaxNode} node
   * @param {string} parentName
   * @param {string|null} className
   */
  const visit = (node, parentName, className) => {
    if (symbols.length >= MAX_SYMBOLS_PER_BLOB) {
      truncated = true;
      return;
    }
    checkDeadline();

    // TypeScript declarations: `interface I {}`, `type T = ...`, `enum E {}` and
    // `namespace N {}`. Interface members are named `I.member`.
    if (DECLARATION_KINDS.has(node.type)) {
      const name = nodeName(node);
      const kind = /** @type {string} */ (DECLARATION_KINDS.get(node.type));
      const qualifiedName = name ? qualify(parentName, name) : parentName;
      if (name) symbols.push(toSymbol(node, kind, qualifiedName));
      if (kind === "interface" || kind === "namespace") {
        for (const child of node.namedChildren)
          visit(
            child,
            qualifiedName,
            kind === "interface" ? qualifiedName : null,
          );
      }
      return;
    }

    // An overload signature (`function f(a: string): void;` followed by the
    // implementation) is part of the implementation's symbol, not a symbol of its
    // own; a signature without an implementation (`declare function`) is kept.
    if (
      (node.type === "function_signature" ||
        node.type === "method_signature") &&
      hasImplementation(node)
    ) {
      return;
    }

    if (
      node.type === "class_declaration" ||
      node.type === "abstract_class_declaration"
    ) {
      const name = nodeName(node);
      if (name)
        symbols.push(toSymbol(node, "class", qualify(parentName, name)));
      for (const child of node.namedChildren)
        visit(child, name || parentName, name || className);
      return;
    }

    if (
      node.type === "function_declaration" ||
      node.type === "generator_function_declaration" ||
      node.type === "function_signature"
    ) {
      const name = nodeName(node);
      if (name)
        symbols.push(toSymbol(node, "function", qualify(parentName, name)));
      for (const child of node.namedChildren)
        visit(child, name || parentName, className);
      return;
    }

    if (
      node.type === "method_definition" ||
      node.type === "method_signature" ||
      node.type === "abstract_method_signature"
    ) {
      const name = nodeName(node);
      if (name) {
        const methodParent = className ?? parentName;
        symbols.push(toSymbol(node, "method", qualify(methodParent, name)));
      }
      for (const child of node.namedChildren)
        visit(child, name || parentName, className);
      return;
    }

    if (node.type === "variable_declarator") {
      const initializer = node.childForFieldName("value");
      const nameNode = node.childForFieldName("name");
      const name = nameNode?.text ?? "";
      if (
        initializer &&
        name &&
        (initializer.type === "arrow_function" ||
          initializer.type === "function_expression" ||
          initializer.type === "generator_function")
      ) {
        const qualifiedName = qualify(parentName, name);
        symbols.push(toSymbol(initializer, "function", qualifiedName));
        for (const child of initializer.namedChildren) {
          visit(child, qualifiedName, className);
        }
        return;
      }
      const nestedParent = name ? qualify(parentName, name) : parentName;
      for (const child of (initializer ?? node).namedChildren) {
        visit(child, nestedParent, className);
      }
      return;
    }

    if (node.type === "export_statement") {
      // `export default class {}` / `export default function () {}`: named
      // `default`, so their members have a parent.
      const isDefault = node.children.some((c) => c.type === "default");
      for (const child of node.namedChildren) {
        if (
          isDefault &&
          (child.type === "class" || isFunctionNode(child)) &&
          !nodeName(child)
        ) {
          const qualifiedName = qualify(parentName, "default");
          const kind = child.type === "class" ? "class" : "function";
          symbols.push(toSymbol(child, kind, qualifiedName));
          for (const nested of child.namedChildren)
            visit(
              nested,
              qualifiedName,
              kind === "class" ? qualifiedName : className,
            );
          continue;
        }
        if (
          child.type === "lexical_declaration" ||
          child.type === "variable_declaration" ||
          child.type === "ambient_declaration"
        ) {
          for (const declarator of child.namedChildren) {
            if (declarator.type !== "variable_declarator") continue;
            const nameNode = declarator.childForFieldName("name");
            if (!nameNode) continue;
            const name = nameNode.text;
            const symbolNode =
              declarator.childForFieldName("value") ?? declarator;
            if (
              symbolNode.type === "arrow_function" ||
              symbolNode.type === "function_expression" ||
              symbolNode.type === "generator_function"
            ) {
              const qualifiedName = qualify(parentName, name);
              symbols.push(toSymbol(symbolNode, "function", qualifiedName));
              for (const child of symbolNode.namedChildren) {
                visit(child, qualifiedName, className);
              }
            } else {
              symbols.push(
                toSymbol(declarator, "variable", qualify(parentName, name)),
              );
              const initializer = declarator.childForFieldName("value");
              if (initializer) {
                for (const nested of initializer.namedChildren) {
                  visit(nested, qualify(parentName, name), className);
                }
              }
            }
          }
        } else {
          visit(child, parentName, className);
        }
      }
      return;
    }

    // `app.listen = function () {}`, `exports.parse = () => {}`,
    // `Foo.prototype.bar = function () {}`: CommonJS and prototype code defines most
    // of its API this way. Name the function by the assigned path rather than by
    // position, so inserting one function does not rename every later one.
    if (node.type === "assignment_expression") {
      // `a.old = a.new = function () {}`: the function is named by the innermost
      // target, and the outer targets are kept as aliases (a rename that keeps the
      // old name for compatibility).
      const chain = assignmentChain(node);
      if (chain) {
        const [innermost, ...outer] = chain.targets;
        const qualifiedName = qualify(parentName, innermost);
        const symbol = toSymbol(chain.value, "function", qualifiedName);
        symbol.aliases = outer.map((t) => qualify(parentName, t)).sort();
        symbols.push(symbol);
        for (const child of chain.value.namedChildren) {
          visit(child, qualifiedName, className);
        }
        return;
      }
      const left = node.childForFieldName("left");
      const right = node.childForFieldName("right");
      const target = left ? memberPath(left) : null;
      if (target && right && isFunctionNode(right)) {
        const qualifiedName = qualify(parentName, target);
        symbols.push(toSymbol(right, "function", qualifiedName));
        for (const child of right.namedChildren) {
          visit(child, qualifiedName, className);
        }
        return;
      }
      if (target && right && right.type === "object") {
        visit(right, qualify(parentName, target), className);
        return;
      }
    }

    // `{ parse: function () {} }` and `{ parse: () => {} }` in an object literal.
    if (node.type === "pair") {
      const key = node.childForFieldName("key");
      const value = node.childForFieldName("value");
      const name = key ? propertyKeyName(key) : null;
      if (name && value && isFunctionNode(value)) {
        const qualifiedName = qualify(parentName, name);
        symbols.push(toSymbol(value, "function", qualifiedName));
        for (const child of value.namedChildren) {
          visit(child, qualifiedName, className);
        }
        return;
      }
    }

    // Class fields holding a function: `handleClick = () => {}`, `optional = () => ...`.
    if (
      node.type === "public_field_definition" ||
      node.type === "field_definition"
    ) {
      const nameNode =
        node.childForFieldName("name") ?? node.childForFieldName("property");
      const value = node.childForFieldName("value");
      const name = nameNode ? propertyKeyName(nameNode) : null;
      if (name && value && isFunctionNode(value)) {
        const qualifiedName = qualify(className ?? parentName, name);
        symbols.push(toSymbol(value, "method", qualifiedName));
        for (const child of value.namedChildren) {
          visit(child, qualifiedName, className);
        }
        return;
      }
    }

    if (node.type === "arrow_function" || node.type === "function_expression") {
      // A callback passed after a string argument is named after the call and that
      // string: `describe("parse")`, `it("rejects empty input")`, `app.get("/")`,
      // `req.__defineGetter__("protocol")`. Test suites, routes and event handlers keep
      // a stable name when siblings are added or removed. Repeats get `#2`, `#3`.
      const label = callbackLabel(node);
      if (label) {
        const key = `${parentName}\u0000${label}`;
        const uses = (callbackNames.get(key) ?? 0) + 1;
        callbackNames.set(key, uses);
        const qualifiedName = qualify(
          parentName,
          uses > 1 ? `${label}#${uses}` : label,
        );
        symbols.push(toSymbol(node, "function", qualifiedName));
        for (const child of node.namedChildren) {
          visit(child, qualifiedName, className);
        }
        return;
      }
      const currentParent = parentName || "<module>";
      const ordinal = (anonymousOrdinals.get(currentParent) ?? 0) + 1;
      anonymousOrdinals.set(currentParent, ordinal);
      const qualifiedName = `<anon@${currentParent}:${ordinal}>`;
      symbols.push(toSymbol(node, "function", qualifiedName));
      for (const child of node.namedChildren) {
        visit(child, qualifiedName, className);
      }
      return;
    }

    for (const child of node.namedChildren) visit(child, parentName, className);
  };

  visit(root, "", null);
  symbols.sort(
    (left, right) =>
      left.startLine - right.startLine ||
      left.qualifiedName.localeCompare(right.qualifiedName) ||
      left.kind.localeCompare(right.kind),
  );
  return { symbols, truncated };
}

/**
 * For `t1 = t2 = ... = fn` with two or more plain member-path targets and a function
 * value: the targets, innermost first, and the function. Otherwise null.
 * @param {Parser.SyntaxNode} node
 * @returns {{ targets: string[], value: Parser.SyntaxNode }|null}
 */
function assignmentChain(node) {
  /** @type {string[]} */
  const targets = [];
  let current = node;
  while (current.type === "assignment_expression") {
    const left = current.childForFieldName("left");
    const right = current.childForFieldName("right");
    const target = left ? memberPath(left) : null;
    if (!target || !right) return null;
    targets.push(target);
    current = right;
  }
  if (targets.length < 2 || !isFunctionNode(current)) return null;
  return { targets: targets.reverse(), value: current };
}

/** TypeScript declarations extracted as symbols, by node type. */
const DECLARATION_KINDS = new Map([
  ["interface_declaration", "interface"],
  ["type_alias_declaration", "type"],
  ["enum_declaration", "enum"],
  ["internal_module", "namespace"],
  ["module", "namespace"],
]);

/** Node types holding an implementation, for each overload signature type. */
const IMPLEMENTATION_TYPES = /** @type {Record<string, string[]>} */ ({
  function_signature: [
    "function_declaration",
    "generator_function_declaration",
  ],
  method_signature: ["method_definition"],
});

/**
 * Whether an overload signature has an implementation with the same name among its
 * siblings (looking through `export`).
 * @param {Parser.SyntaxNode} node
 */
function hasImplementation(node) {
  const name = nodeName(node);
  if (!name) return false;
  const wanted = IMPLEMENTATION_TYPES[node.type] ?? [];
  const container =
    node.parent?.type === "export_statement" ? node.parent.parent : node.parent;
  if (!container) return false;
  for (const sibling of container.namedChildren) {
    const candidate =
      sibling.type === "export_statement"
        ? (sibling.namedChildren.find((c) => wanted.includes(c.type)) ?? null)
        : sibling;
    if (
      candidate &&
      wanted.includes(candidate.type) &&
      nodeName(candidate) === name
    ) {
      return true;
    }
  }
  return false;
}

/** Longest string label kept in a callback name. */
const MAX_CALLBACK_LABEL = 60;

/**
 * `callee("label")` for a function passed to a call after a plain string argument,
 * else null. The label is the nearest string literal before the function.
 * @param {Parser.SyntaxNode} fn
 * @returns {string|null}
 */
function callbackLabel(fn) {
  const args = fn.parent;
  if (!args || args.type !== "arguments") return null;
  const call = args.parent;
  if (!call || call.type !== "call_expression") return null;
  const callee = call.childForFieldName("function");
  const calleeName = callee ? memberPath(callee) : null;
  if (!calleeName) return null;
  /** @type {string|null} */
  let text = null;
  for (const arg of args.namedChildren) {
    if (arg.id === fn.id) break;
    const literal = stringLiteralText(arg);
    if (literal !== null) text = literal;
  }
  if (text === null) return null;
  const clipped = text.replace(/\s+/g, " ").trim().slice(0, MAX_CALLBACK_LABEL);
  const escaped = clipped.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `${calleeName}("${escaped}")`;
}

/**
 * Text of a plain string literal or a template literal without substitutions.
 * @param {Parser.SyntaxNode} node
 * @returns {string|null}
 */
function stringLiteralText(node) {
  if (node.type === "string") return node.text.slice(1, -1);
  if (
    node.type === "template_string" &&
    !node.namedChildren.some((c) => c.type === "template_substitution")
  ) {
    return node.text.slice(1, -1);
  }
  return null;
}

/** @param {Parser.SyntaxNode} node */
function isFunctionNode(node) {
  return (
    node.type === "arrow_function" ||
    node.type === "function_expression" ||
    node.type === "function" ||
    node.type === "generator_function"
  );
}

/** Longest member path used as a name (`a.b.c.d.e`); deeper chains stay anonymous. */
const MAX_MEMBER_PATH_PARTS = 5;

/**
 * Dotted name for an assignment target made only of identifiers, `this` and
 * plain property accesses (`module.exports`, `Foo.prototype.bar`). Computed or
 * optional accesses (`a[b]`, `a?.b`) and calls return null.
 * @param {Parser.SyntaxNode} node
 * @returns {string|null}
 */
function memberPath(node) {
  /** @type {string[]} */
  const parts = [];
  let current = node;
  while (current.type === "member_expression") {
    if (current.childForFieldName("optional_chain")) return null;
    const property = current.childForFieldName("property");
    const object = current.childForFieldName("object");
    if (!property || !object || property.type !== "property_identifier") {
      return null;
    }
    if (current.text.includes("?.")) return null;
    parts.push(property.text);
    if (parts.length >= MAX_MEMBER_PATH_PARTS) return null;
    current = object;
  }
  if (current.type !== "identifier" && current.type !== "this") return null;
  parts.push(current.text);
  return parts.reverse().join(".");
}

/**
 * @param {Parser.SyntaxNode} key
 * @returns {string|null}
 */
function propertyKeyName(key) {
  if (
    key.type === "property_identifier" ||
    key.type === "private_property_identifier" ||
    key.type === "number"
  ) {
    return key.text;
  }
  if (key.type === "string") {
    const text = key.text.slice(1, -1);
    return /^[A-Za-z_$][\w$]*$/.test(text) ? text : null;
  }
  return null;
}

/**
 * @param {string} parent
 * @param {string} name
 */
function qualify(parent, name) {
  return parent ? `${parent}.${name}` : name;
}

/**
 * Module specifiers this file depends on, in source order, deduplicated: ES
 * `import ... from "x"`, `export ... from "x"`, `import("x")` and `require("x")`
 * with a plain string literal. Dynamic specifiers (template literals with
 * substitutions, variables) cannot be resolved statically and are not reported.
 * @param {Parser.SyntaxNode} root
 * @returns {{ imports: string[], truncated: boolean }}
 */
function extractImports(root) {
  /** @type {string[]} */
  const imports = [];
  const seen = new Set();
  let truncated = false;
  /** @param {Parser.SyntaxNode|null} node */
  const add = (node) => {
    if (!node || node.type !== "string") return;
    const text = node.text;
    if (text.length < 2) return;
    const specifier = text.slice(1, -1);
    if (specifier.length === 0 || specifier.length > 500 || seen.has(specifier))
      return;
    if (imports.length >= MAX_IMPORTS_PER_BLOB) {
      truncated = true;
      return;
    }
    seen.add(specifier);
    imports.push(specifier);
  };
  /** @type {Parser.SyntaxNode[]} */
  const stack = [root];
  let visited = 0;
  while (stack.length > 0) {
    const node = /** @type {Parser.SyntaxNode} */ (stack.pop());
    visited += 1;
    if ((visited & 255) === 0) checkDeadline();
    if (node.type === "import_statement" || node.type === "export_statement") {
      add(node.childForFieldName("source"));
    } else if (node.type === "call_expression") {
      const fn = node.childForFieldName("function");
      const args = node.childForFieldName("arguments");
      if (
        fn &&
        args &&
        (fn.type === "import" ||
          (fn.type === "identifier" && fn.text === "require")) &&
        args.namedChildCount === 1
      ) {
        add(args.namedChild(0));
      }
    }
    // Children pushed in reverse so they pop in source order.
    for (let i = node.namedChildCount - 1; i >= 0; i -= 1) {
      const child = node.namedChild(i);
      if (child) stack.push(child);
    }
  }
  return { imports, truncated };
}

/**
 * Parse source code and extract symbols with deterministic hashes/sketches, and the
 * file's import specifiers.
 * @param {{ source: string, language: string, timeoutMs: number }} job
 * @returns {Promise<{ status: "ok"|"partial", symbols: ExtractedSymbol[], imports: string[], partialReason: string|null }>}
 */
export default async function parseSource(job) {
  if (!initialized) {
    await Parser.init();
    parser = new Parser();
    initialized = true;
  }

  const language = await loadLanguage(job.language);
  if (parser === null)
    throw new Error("Tree-sitter parser initialization failed");
  parser.setLanguage(language);
  // The timeout covers parsing and extraction and is measured from when this job
  // starts running in the worker, never from submission (queue wait would make
  // timeouts depend on machine load).
  const startedAt = performance.now();
  jobDeadline = startedAt + job.timeoutMs;
  /** @type {Parser.Tree|null} */
  let tree = null;
  try {
    parser.setTimeoutMicros(job.timeoutMs * 1000);
    try {
      tree = parser.parse(job.source);
    } catch (error) {
      // web-tree-sitter reports its own timeout as a generic "Parsing failed".
      if (performance.now() - startedAt >= job.timeoutMs) {
        throw new Error("parse_timeout: parsing exceeded the parse timeout");
      }
      throw error;
    }
    if (performance.now() - startedAt >= job.timeoutMs || tree === null) {
      throw new Error("parse_timeout: parsing exceeded the parse timeout");
    }
    const extracted = extractSymbols(tree.rootNode);
    const importResult = extractImports(tree.rootNode);
    const reasons = [];
    if (importResult.truncated) {
      reasons.push(
        `Import extraction stopped at ${MAX_IMPORTS_PER_BLOB} specifiers`,
      );
    }
    if (tree.rootNode.hasError()) {
      reasons.push(
        "Tree-sitter recovered symbols from a file containing syntax errors",
      );
    }
    if (extracted.truncated) {
      reasons.push(
        `Extraction stopped at the ${MAX_SYMBOLS_PER_BLOB} symbol-per-blob safety limit`,
      );
    }
    return {
      status: reasons.length > 0 ? "partial" : "ok",
      symbols: extracted.symbols,
      imports: importResult.imports,
      partialReason: reasons.length > 0 ? reasons.join("; ") : null,
    };
  } finally {
    jobDeadline = Number.POSITIVE_INFINITY;
    tree?.delete();
    parser.reset();
    parser.setTimeoutMicros(0);
  }
}

// @ts-check

const KEYWORDS = new Set([
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "delete",
  "do",
  "else",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "of",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
  "yield",
]);

const TOKEN_RE =
  /(\/\/.*$|\/\*.*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:_\d+)*(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b|[{}()[\].,:;+-/*=<>!&|?]+)/g;

/**
 * Tokenize a single JS/TS source line into syntax-highlighted spans.
 * @param {string} line
 * @returns {Array<{ type: 'plain'|'comment'|'string'|'keyword'|'number'|'fn'|'punct', text: string }>}
 */
export function tokenizeCodeLine(line) {
  if (!line) return [];
  /** @type {Array<{ type: 'plain'|'comment'|'string'|'keyword'|'number'|'fn'|'punct', text: string }>} */
  const out = [];
  let lastIndex = 0;

  TOKEN_RE.lastIndex = 0;
  let match;
  while ((match = TOKEN_RE.exec(line)) !== null) {
    if (match.index > lastIndex) {
      out.push({ type: "plain", text: line.slice(lastIndex, match.index) });
    }
    const text = match[0];
    /** @type {'plain'|'comment'|'string'|'keyword'|'number'|'fn'|'punct'} */
    let type = "plain";

    if (text.startsWith("//") || text.startsWith("/*")) {
      type = "comment";
    } else if (
      text.startsWith('"') ||
      text.startsWith("'") ||
      text.startsWith("`")
    ) {
      type = "string";
    } else if (/^\d/.test(text)) {
      type = "number";
    } else if (KEYWORDS.has(text)) {
      type = "keyword";
    } else if (/^[A-Za-z_$]/.test(text)) {
      const nextChar = line[match.index + text.length];
      if (nextChar === "(") type = "fn";
    } else {
      type = "punct";
    }

    out.push({ type, text });
    lastIndex = match.index + text.length;
  }

  if (lastIndex < line.length) {
    out.push({ type: "plain", text: line.slice(lastIndex) });
  }
  return out;
}

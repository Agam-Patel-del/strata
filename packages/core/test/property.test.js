// Property tests (spec §12): the git log parser and the symbol extractor must never
// throw, whatever bytes they are given, and the parser's result must not depend on how
// the byte stream is split into chunks.

import { Readable } from "node:stream";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { openDatabase } from "../src/index.js";
import { parseGitLogStream } from "../src/git/history.js";
import parseSource from "../src/parse/worker.js";

/**
 * Split a buffer at the given (sorted, deduplicated) offsets.
 * @param {Buffer} bytes
 * @param {number[]} cuts
 */
function chunked(bytes, cuts) {
  const points = [...new Set(cuts.map((c) => c % (bytes.length + 1)))].sort(
    (a, b) => a - b,
  );
  /** @type {Buffer[]} */
  const chunks = [];
  let start = 0;
  for (const p of points) {
    if (p > start) chunks.push(bytes.subarray(start, p));
    start = Math.max(start, p);
  }
  chunks.push(bytes.subarray(start));
  return chunks;
}

/**
 * @param {Buffer} bytes
 * @param {number[]} cuts
 */
async function parseInto(bytes, cuts) {
  const db = openDatabase(":memory:");
  const result = await parseGitLogStream(
    db,
    Readable.from(chunked(bytes, cuts)),
    1,
    7,
    300,
    () => {},
  );
  result.persistTail();
  return db;
}

/** @param {import("better-sqlite3").Database} db */
function dumpHistory(db) {
  return {
    commits: db
      .prepare(
        "SELECT oid, seq, author_name, author_email, authored_at, committed_at, message, is_merge, file_count, skipped_reason FROM commits ORDER BY seq",
      )
      .all(),
    parents: db
      .prepare("SELECT * FROM commit_parents ORDER BY commit_oid, ord")
      .all(),
    changes: db
      .prepare(
        "SELECT commit_oid, path, old_path, status, similarity, old_blob, new_blob FROM file_changes ORDER BY commit_oid, path",
      )
      .all(),
  };
}

const hex40 = fc
  .uint8Array({ minLength: 20, maxLength: 20 })
  .map((b) => Buffer.from(b).toString("hex"));
/** Text git can put in a field: no NUL, and no record separator. */
const text = (/** @type {number} */ maxLength) =>
  fc
    .string({ unit: "binary", maxLength })
    .map((s) => s.replaceAll("\0", "_").replaceAll("\u001e", "_"));
/** Paths: any code points, including newlines, spaces and astral characters. */
const path = fc
  .string({ unit: "binary", minLength: 1, maxLength: 24 })
  .map((s) => s.replaceAll("\0", "_").replaceAll("\u001e", "_"));

const change = fc.oneof(
  fc.record({
    status: fc.constantFrom("A", "M", "D"),
    path,
    oldBlob: hex40,
    newBlob: hex40,
  }),
  fc.record({
    status: fc.constant("R"),
    similarity: fc.integer({ min: 50, max: 100 }),
    oldPath: path,
    path,
    oldBlob: hex40,
    newBlob: hex40,
  }),
);

const commit = fc.record({
  oid: hex40,
  parents: fc.array(hex40, { maxLength: 3 }),
  authorName: text(20),
  authorEmail: text(20),
  authoredAt: fc.integer({ min: 0, max: 2_000_000_000 }),
  committedAt: fc.integer({ min: 0, max: 2_000_000_000 }),
  subject: text(40).map((s) => s.replace(/[\r\n]/g, " ")),
  body: text(80),
  changes: fc.uniqueArray(change, {
    maxLength: 6,
    selector: (c) => c.path,
  }),
});

/**
 * Encode commits exactly as `git log --format=%x1e%H%x00%P%x00%an%x00%ae%x00%at%x00%ct%x00%s%x00%b%x00 --raw -z` does.
 * @param {Array<any>} commits
 */
function encodeLog(commits) {
  let out = "";
  for (const c of commits) {
    out += `\u001e${c.oid}\0${c.parents.join(" ")}\0${c.authorName}\0${c.authorEmail}\0${c.authoredAt}\0${c.committedAt}\0${c.subject}\0${c.body}\0`;
    // -z terminates the formatted record with another NUL; raw lines follow after a
    // newline (checked against real `git log` output).
    out += "\0";
    if (c.changes.length > 0) out += "\n";
    c.changes.forEach((/** @type {any} */ ch) => {
      const oldBlob = ch.status === "A" ? "0".repeat(40) : ch.oldBlob;
      const newBlob = ch.status === "D" ? "0".repeat(40) : ch.newBlob;
      const status =
        ch.status === "R"
          ? `R${String(ch.similarity).padStart(3, "0")}`
          : ch.status;
      out += `:100644 100644 ${oldBlob} ${newBlob} ${status}\0`;
      out += ch.status === "R" ? `${ch.oldPath}\0${ch.path}\0` : `${ch.path}\0`;
    });
  }
  return Buffer.from(out, "utf8");
}

describe("git log parser properties", () => {
  it("never throws on arbitrary bytes, however they are chunked", async () => {
    // Fragments that look like log syntax, mixed with raw bytes.
    const fragment = fc.oneof(
      fc.uint8Array({ maxLength: 40 }).map((b) => Buffer.from(b)),
      fc
        .constantFrom(
          "\u001e",
          "\0",
          "\n:",
          ":100644 100644 ",
          " R100\0",
          " M\0",
          "\u001e0123456789abcdef0123456789abcdef01234567\0",
          "\xff\xfe",
          "\u{1F600}",
        )
        .map((s) => Buffer.from(s, "utf8")),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(fragment, { maxLength: 60 }),
        fc.array(fc.nat(), { maxLength: 8 }),
        async (fragments, cuts) => {
          const db = await parseInto(Buffer.concat(fragments), cuts);
          db.close();
        },
      ),
      { numRuns: 300 },
    );
  });

  it("stores exactly the commits and changes git emitted, at any chunk boundaries", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(commit, {
          minLength: 1,
          maxLength: 8,
          selector: (c) => c.oid,
        }),
        fc.array(fc.nat(), { maxLength: 12 }),
        async (commits, cuts) => {
          const bytes = encodeLog(commits);
          const whole = await parseInto(bytes, []);
          const split = await parseInto(bytes, cuts);
          const expected = dumpHistory(whole);
          expect(dumpHistory(split)).toEqual(expected);

          // And the whole-stream parse matches what was encoded.
          expect(
            expected.commits.map((c) => /** @type {any} */ (c).oid),
          ).toEqual(commits.map((c) => c.oid));
          commits.forEach((c, i) => {
            const row = /** @type {any} */ (expected.commits[i]);
            expect(row.author_name).toBe(c.authorName);
            expect(row.author_email).toBe(c.authorEmail);
            expect(row.authored_at).toBe(c.authoredAt);
            expect(row.message).toBe(
              `${c.subject}${c.body ? `\n\n${c.body}` : ""}`,
            );
            expect(row.file_count).toBe(c.changes.length);
            expect(row.is_merge).toBe(c.parents.length > 1 ? 1 : 0);
          });
          const changes = expected.changes.map((r) => /** @type {any} */ (r));
          for (const c of commits) {
            for (const ch of c.changes) {
              const row = changes.find(
                (r) => r.commit_oid === c.oid && r.path === ch.path,
              );
              expect(row).toBeDefined();
              expect(row.status).toBe(ch.status);
              expect(row.old_path).toBe(ch.status === "R" ? ch.oldPath : null);
              expect(row.new_blob).toBe(ch.status === "D" ? null : ch.newBlob);
            }
          }
          whole.close();
          split.close();
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("symbol extractor properties", () => {
  const snippets = [
    "export function f(a, b) { return a + b; }",
    "class A { m() { return this.x; } static s = () => 1; #p = 2; }",
    "const o = { k: function () {}, g() {}, [x]: 1 };",
    "describe('x', () => { it('y', async () => { await z(); }); });",
    "import a, { b as c } from './d'; export * from 'e';",
    "interface I<T> { x: T; } type U = I<string> | null; enum E { A = 1 }",
    "namespace N { export declare function f(): void; }",
    "app.get = function (req, res) { res.send(`a${b}`); };",
    "/* unterminated",
    "function (",
    "`${",
    "<div>{x}</div>",
    "﻿",
    "\r\n",
  ];
  const source = fc.oneof(
    fc.string({ unit: "binary", maxLength: 400 }),
    fc
      .array(
        fc.oneof(fc.constantFrom(...snippets), fc.string({ maxLength: 8 })),
        { maxLength: 30 },
      )
      .map((parts) => parts.join("")),
  );

  it("never throws and returns well-formed symbols for arbitrary source", async () => {
    await fc.assert(
      fc.asyncProperty(
        source,
        fc.constantFrom("javascript", "typescript", "tsx"),
        async (text, language) => {
          const result = await parseSource({
            source: text,
            language,
            timeoutMs: 5_000,
          });
          expect(["ok", "partial"]).toContain(result.status);
          const lines = text.split(/\r\n|\r|\n|\u2028|\u2029/).length;
          for (const s of result.symbols) {
            expect(s.qualifiedName.length).toBeGreaterThan(0);
            expect(s.startLine).toBeGreaterThanOrEqual(1);
            expect(s.endLine).toBeGreaterThanOrEqual(s.startLine);
            expect(s.endLine).toBeLessThanOrEqual(lines);
            expect(s.bodyHash).toMatch(/^[0-9a-f]{64}$/);
          }
        },
      ),
      { numRuns: 300 },
    );
  }, 120_000);
});

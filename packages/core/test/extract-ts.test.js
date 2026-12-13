import { describe, expect, it } from "vitest";
import { languageForPath } from "../src/parse/index.js";
import parseSource from "../src/parse/worker.js";

/** @param {string} source @param {string} path */
async function extract(source, path) {
  const language = languageForPath(path);
  if (!language) throw new Error(`no language for ${path}`);
  return parseSource({ source, language, timeoutMs: 10_000 });
}

describe("TypeScript extraction (M3, M4)", () => {
  it("parses .ts generics and assertions with the TypeScript grammar", async () => {
    expect(languageForPath("a.ts")).toBe("typescript");
    expect(languageForPath("a.mts")).toBe("typescript");
    expect(languageForPath("a.tsx")).toBe("tsx");
    expect(languageForPath("a.jsx")).toBe("tsx");
    expect(languageForPath("a.js")).toBe("tsx");
    expect(languageForPath("a.css")).toBeNull();

    const result = await extract(
      "export const id = <T>(x: T): T => x;\nconst n = <number>value;\n",
      "src/id.ts",
    );
    expect(result.status).toBe("ok");
    expect(result.symbols.map((s) => s.qualifiedName)).toContain("id");
  });

  it("extracts interfaces, types, enums, namespaces, overloads and default classes", async () => {
    const source = [
      "export interface Store { get(k: string): number; size: number }",
      "interface Cache { get(): void }",
      "export type Id = string | number;",
      "enum Color { Red, Green }",
      "export namespace Util { export function inner() {} }",
      "function f(a: string): void;",
      "function f(a: number): void;",
      "function f(a: any) {}",
      "export function g(): void;",
      "export function g(x?: any) {}",
      "declare function external(a: string): void;",
      "class C { m(a: string): void; m(a: any) {} }",
      "export default class { run() {} }",
    ].join("\n");
    const result = await extract(source, "src/types.ts");
    expect(result.status).toBe("ok");
    const names = result.symbols.map((s) => `${s.kind} ${s.qualifiedName}`);
    expect(names).toEqual(
      expect.arrayContaining([
        "interface Store",
        "method Store.get",
        "interface Cache",
        "method Cache.get",
        "type Id",
        "enum Color",
        "namespace Util",
        "function Util.inner",
        "function f",
        "function g",
        "function external",
        "class C",
        "method C.m",
        "class default",
        "method default.run",
      ]),
    );
    // Overload signatures fold into the implementation: one symbol each.
    for (const name of ["function f", "function g", "method C.m"]) {
      expect(names.filter((n) => n === name)).toHaveLength(1);
    }
    // Same-named interface members no longer collide.
    expect(names.filter((n) => n.endsWith(" get"))).toHaveLength(0);
  });
});

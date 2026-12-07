import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const HTTP_METHODS = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);
const NAME = /^[a-z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/;
const FORBIDDEN = new Set(["then", "constructor", "prototype", "toString", "valueOf", "hasOwnProperty", "__proto__", "toJSON"]);

type Operation = { route: string; method: string; declared: string | undefined };

// Minimal line-based reader: the spec indents paths by 2, HTTP methods by 4, operation keys by 6.
function readOperations(): Operation[] {
  const lines = readFileSync(new URL("../openapi.yaml", import.meta.url), "utf8").split("\n");
  const ops: Operation[] = [];
  let inPaths = false;
  let route = "";
  let current: Operation | undefined;
  for (const line of lines) {
    if (/^\S/.test(line)) {
      inPaths = line.startsWith("paths:");
      continue;
    }
    if (!inPaths) continue;
    const r = /^ {2}(\/\S*):\s*$/.exec(line);
    if (r) {
      route = r[1]!;
      current = undefined;
      continue;
    }
    const m = /^ {4}([a-z]+):\s*$/.exec(line);
    if (m && HTTP_METHODS.has(m[1]!)) {
      current = { route, method: m[1]!, declared: undefined };
      ops.push(current);
      continue;
    }
    const d = /^ {6}x-k9o-method:\s*"?([^"\s]+)"?\s*$/.exec(line);
    if (d && current) current.declared = d[1];
  }
  return ops;
}

describe("openapi.yaml declares x-k9o-method for every operation", () => {
  const ops = readOperations();

  test("the spec has operations", () => {
    expect(ops.length).toBeGreaterThan(0);
  });

  test("every operation declares a name", () => {
    const missing = ops.filter((o) => o.declared === undefined).map((o) => `${o.method.toUpperCase()} ${o.route}`);
    expect(missing).toEqual([]);
  });

  test("every name is group.verb in camelCase and avoids the forbidden words", () => {
    for (const o of ops) {
      const name = o.declared ?? "";
      expect(NAME.test(name)).toBe(true);
      for (const part of name.split(".")) expect(FORBIDDEN.has(part)).toBe(false);
    }
  });

  test("no two operations share a name", () => {
    const names = ops.map((o) => o.declared);
    expect(new Set(names).size).toBe(names.length);
  });
});

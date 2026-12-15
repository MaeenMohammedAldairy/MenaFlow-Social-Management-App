import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Static guard: a Drizzle helper may not be called without being imported.
 *
 * Why this exists: `routes/product-post-text.ts` shipped five `and(...)` calls
 * and an import line that only named `eq`. Every test passed — the file parses
 * cleanly, and no unit test can load it (it imports express and the database,
 * neither of which the test runner provides), so the first thing to notice would
 * have been the merchant: both post-text endpoints throwing
 * `ReferenceError: and is not defined` on the first call. A missing import is
 * invisible to the parser and fatal at runtime, which is precisely the gap a
 * static check fills.
 *
 * The scan is deliberately narrow. It only looks at names that Drizzle alone
 * exports (`and`, `eq`, `inArray`, …) — `count`, `sum`, `json` and friends are
 * common local helpers too, and flagging those would teach everyone to ignore
 * the guard. Comments and string literals are blanked before the scan, because
 * prose and prompts quote SQL-ish text («… and(b) …»); `${ … }` inside a
 * template literal is kept, since that is real code.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Names exported by `drizzle-orm` that a local helper is unlikely to shadow. */
const DRIZZLE_HELPERS = [
  "and",
  "or",
  "eq",
  "ne",
  "gt",
  "gte",
  "lt",
  "lte",
  "inArray",
  "notInArray",
  "isNull",
  "isNotNull",
  "asc",
  "desc",
];

function findRepoRoot(start) {
  let dir = start;
  for (;;) {
    if (readdirSync(dir).includes("pnpm-workspace.yaml")) return dir;
    const parent = path.dirname(dir);
    assert.notEqual(parent, dir, "could not locate the workspace root");
    dir = parent;
  }
}

const SOURCE_ROOT = path.join(
  findRepoRoot(HERE),
  "artifacts",
  "api-server",
  "src",
);

/**
 * The imported binding names from `drizzle-orm`, aliases resolved to the name
 * the code actually calls (`import { eq as drizzleEq }` binds `drizzleEq`).
 */
export function drizzleBindings(source) {
  const bindings = new Set();
  for (const match of source.matchAll(
    /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*"drizzle-orm(?:\/[^"]*)?"/g,
  )) {
    for (const part of match[1].split(",")) {
      const cleaned = part.trim().replace(/^type\s+/, "");
      if (!cleaned) continue;
      const [, alias] = cleaned.split(/\s+as\s+/);
      bindings.add((alias ?? cleaned).trim());
    }
  }
  return bindings;
}

/**
 * Blanks comments and string literals, keeping `${ … }` bodies of a template
 * literal as code. Returns the source with every removed span replaced by
 * spaces, so offsets and line numbers stay comparable.
 */
export function stripCommentsAndStrings(source) {
  let out = "";
  let i = 0;
  // Stack of "${" nesting depths while inside a template literal.
  const templateStack = [];

  const blank = (text) => text.replace(/[^\n]/g, " ");

  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];

    if (char === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? source.length : end + 2;
      out += blank(source.slice(i, stop));
      i = stop;
      continue;
    }
    if (char === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      const stop = end === -1 ? source.length : end;
      out += blank(source.slice(i, stop));
      i = stop;
      continue;
    }
    if (char === '"' || char === "'") {
      let j = i + 1;
      while (j < source.length && source[j] !== char) {
        j += source[j] === "\\" ? 2 : 1;
      }
      const stop = Math.min(j + 1, source.length);
      out += blank(source.slice(i, stop));
      i = stop;
      continue;
    }
    if (char === "`") {
      out += "`";
      templateStack.push(0);
      i += 1;
      continue;
    }
    if (templateStack.length > 0) {
      if (char === "$" && next === "{") {
        out += "${";
        templateStack[templateStack.length - 1] += 1;
        i += 2;
        continue;
      }
      if (char === "}" && templateStack[templateStack.length - 1] > 0) {
        out += "}";
        templateStack[templateStack.length - 1] -= 1;
        i += 1;
        continue;
      }
      if (char === "`") {
        out += "`";
        templateStack.pop();
        i += 1;
        continue;
      }
      const insideExpression = templateStack[templateStack.length - 1] > 0;
      if (!insideExpression) {
        out += char === "\n" ? "\n" : " ";
        i += 1;
        continue;
      }
      out += char;
      i += 1;
      continue;
    }

    out += char;
    i += 1;
  }

  return out;
}

/** `file: line` of every helper called without a matching import. */
export function findMissingDrizzleImports(source) {
  const imported = drizzleBindings(source);
  const code = stripCommentsAndStrings(source);
  const problems = [];
  for (const name of DRIZZLE_HELPERS) {
    if (imported.has(name)) continue;
    const pattern = new RegExp(`(?<![\\w.$])${name}\\s*\\(`, "g");
    for (const match of code.matchAll(pattern)) {
      const line = code.slice(0, match.index).split("\n").length;
      problems.push({ name, line });
    }
  }
  return problems.sort((a, b) => a.line - b.line);
}

function sourceFiles(dir) {
  const found = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules" || entry === "dist") continue;
      found.push(...sourceFiles(full));
      continue;
    }
    if (entry.endsWith(".ts")) found.push(full);
  }
  return found;
}

test("no api-server module calls a Drizzle helper it did not import", () => {
  const offenders = [];
  for (const file of sourceFiles(SOURCE_ROOT)) {
    const problems = findMissingDrizzleImports(readFileSync(file, "utf8"));
    for (const problem of problems) {
      offenders.push(
        `${path.relative(SOURCE_ROOT, file)}:${problem.line} calls ${problem.name}() without importing it`,
      );
    }
  }
  assert.deepEqual(offenders, [], offenders.join("\n"));
});

// The detector is only worth its false sense of security if it is checked
// against the shapes it claims to catch and the ones it must ignore.
test("the detector catches the bug that motivated it", () => {
  const broken = [
    'import { eq } from "drizzle-orm";',
    "const rows = await db.select().from(t).where(and(eq(t.a, 1), eq(t.b, 2)));",
  ].join("\n");
  assert.deepEqual(findMissingDrizzleImports(broken), [
    { name: "and", line: 2 },
  ]);
});

test("the detector accepts the same file once the helper is imported", () => {
  const fixed = [
    'import { and, eq } from "drizzle-orm";',
    "const rows = await db.select().from(t).where(and(eq(t.a, 1), eq(t.b, 2)));",
  ].join("\n");
  assert.deepEqual(findMissingDrizzleImports(fixed), []);
});

test("comments and string literals are not mistaken for calls", () => {
  const source = [
    'import { eq } from "drizzle-orm";',
    "// and(eq(a, b)) in a comment",
    'const prompt = "قل «and(x)» فقط";',
    "const sql = `default and(y)`;",
    "const where = eq(t.a, 1);",
  ].join("\n");
  assert.deepEqual(findMissingDrizzleImports(source), []);
});

test("code interpolated into a template literal is still checked", () => {
  const source = [
    'import { sql } from "drizzle-orm";',
    "const clause = sql`${and(eq(t.a, 1))}`;",
  ].join("\n");
  assert.deepEqual(findMissingDrizzleImports(source), [
    { name: "and", line: 2 },
    { name: "eq", line: 2 },
  ]);
});

test("aliased imports bind the alias, not the original name", () => {
  const source = [
    'import { eq as drizzleEq } from "drizzle-orm";',
    "const where = drizzleEq(t.a, 1);",
  ].join("\n");
  assert.deepEqual(findMissingDrizzleImports(source), []);
});

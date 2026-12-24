import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { ts } from "./jsx-scan.mjs";

/*
 * One numeral system per screen.
 *
 * `lib/formatting.ts` states the policy: `ARABIC_LOCALE = "ar-EG-u-nu-latn"`,
 * Latin digits, because prices, phone numbers and IDs are typed that way and
 * matching them avoids cross-script comparison. Formatting follows it
 * everywhere — but hand-written copy did not: «جودة آخر ٧ أيام» sat next to a
 * formatted `7`, «آخر ٢٤ ساعة · {formatArabicNumber(...)}» mixed both systems in
 * one line, and post history formatted its own dates with the bare `"ar"`
 * locale, which switches to Arabic-Indic digits. The same post could show two
 * numeral systems depending on the screen.
 *
 * This test reads string literals through the parser — comments are not nodes,
 * and they legitimately quote Arabic-Indic digits when explaining the policy.
 */

const ROOT = new URL("..", import.meta.url).pathname;
const ARABIC_INDIC = /[\u0660-\u0669\u06F0-\u06F9]/;
/** The digit tables themselves: the only literals whose job is Arabic-Indic. */
const DIGIT_TABLES = new Set(["٠١٢٣٤٥٦٧٨٩", "۰۱۲۳۴۵۶۷۸۹"]);

function walk(dir = ROOT) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (
      (entry.endsWith(".tsx") || entry.endsWith(".ts")) &&
      !entry.includes(".test.")
    ) {
      out.push(full);
    }
  }
  return out;
}

/** String literals in a file that carry Arabic-Indic digits, with line numbers. */
export function arabicIndicLiterals(source, fileName = "sample.ts") {
  const file = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const found = [];
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (ARABIC_INDIC.test(node.text) && !DIGIT_TABLES.has(node.text)) {
        found.push({
          line: source.slice(0, node.getStart()).split("\n").length,
          text: node.text,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

test("hand-written copy uses the same digits as the formatter", () => {
  const offenders = [];
  for (const file of walk()) {
    for (const { line, text } of arabicIndicLiterals(
      readFileSync(file, "utf8"),
      file,
    )) {
      offenders.push(
        `${file.replace(ROOT, "")}:${line} — ${text.slice(0, 60)}`,
      );
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `Arabic-Indic digits in copy:\n  ${offenders.join("\n  ")}`,
  );
});

test("the digit tables stay exempt, and comments are not read", () => {
  assert.deepEqual(arabicIndicLiterals(`const t = "٠١٢٣٤٥٦٧٨٩";`), []);
  assert.deepEqual(arabicIndicLiterals(`const label = "آخر ٢٤ ساعة";`), [
    { line: 1, text: "آخر ٢٤ ساعة" },
  ]);
  // a comment may quote the policy without failing the guard
  assert.deepEqual(
    arabicIndicLiterals(`// «٢٤ ساعة» used to be written here`),
    [],
  );
});

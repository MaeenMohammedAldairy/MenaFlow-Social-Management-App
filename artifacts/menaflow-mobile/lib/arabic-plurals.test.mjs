import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

/*
 * Arabic does not put a plural noun after every number. One and two take a noun
 * phrase of their own (صورة واحدة، صورتان), three to ten take the broken plural
 * (3 صور), and eleven and above take the singular (11 صورة). `lib/formatting.ts`
 * already implements that as `arabicCountPhrase`, and says so in its comment.
 *
 * Six places still wrote `${formatArabicNumber(n)} صور`, so «1 صور» and «11 صور»
 * reached the screen. The rule here: a count followed by a bare plural noun must
 * either go through `arabicCountPhrase`, or the code around it must handle one
 * and two explicitly — which is what `albumLabel` in the WhatsApp group card
 * does, and it is correct.
 *
 * A regex cannot judge Arabic. This one judges only the two shapes above, which
 * is why it can be trusted not to flag correct prose: durations (آخر 7 أيام) are
 * a different construction and not in the noun list.
 */

const ROOT = new URL("..", import.meta.url).pathname;

/** Nouns whose plural after a raw number is the mistake being guarded. */
const COUNT_NOUNS = [
  "رسائل",
  "صور",
  "منتجات",
  "طلبات",
  "مجموعات",
  "تعليقات",
  "روابط",
  "ملفات",
  "مستخدمين",
  "عملاء",
];

const PATTERN = new RegExp(
  // No `\b` after the noun: `\b` is defined on ASCII word characters, so it
  // never matches after an Arabic letter — the first version of this pattern
  // silently found nothing, in the repo and in its own test.
  `formatArabicNumber\\([^)]*\\)\\}\\s*(?:${COUNT_NOUNS.join("|")})(?![\\u0600-\\u06FF])`,
  "g",
);

function tsxFiles(dir = ROOT) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...tsxFiles(full));
    else if (entry.endsWith(".tsx") || entry.endsWith(".ts")) out.push(full);
  }
  return out;
}

/** True when the lines around a site branch on the dual and the singular. */
function handlesOneAndTwo(lines, index) {
  const window = lines.slice(Math.max(0, index - 12), index + 3).join("\n");
  return /===\s*1\b/.test(window) && /===\s*2\b/.test(window);
}

export function ungrammaticalCounts(source) {
  const lines = source.split("\n");
  const found = [];
  for (const match of source.matchAll(PATTERN)) {
    const index = source.slice(0, match.index).split("\n").length - 1;
    if (handlesOneAndTwo(lines, index)) continue;
    found.push({ line: index + 1, text: match[0] });
  }
  return found;
}

test("counted nouns go through the Arabic count helper", () => {
  const offenders = [];
  for (const file of tsxFiles()) {
    for (const { line, text } of ungrammaticalCounts(
      readFileSync(file, "utf8"),
    )) {
      offenders.push(`${file.replace(ROOT, "")}:${line} — ${text}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `numbers glued to a plural noun:\n  ${offenders.join("\n  ")}`,
  );
});

test("the rule bites on the bare shape and forgives the handled one", () => {
  assert.equal(
    ungrammaticalCounts("const s = `تم تأكيد ${formatArabicNumber(n)} طلبات.`;")
      .length,
    1,
  );
  assert.equal(
    ungrammaticalCounts(
      "const s = `تم تأكيد ${arabicCountPhrase(n, forms)} بنجاح.`;",
    ).length,
    0,
  );
  const handled = [
    "if (n === 1) return `ألبوم (${formatArabicNumber(n)} صورة)`;",
    "if (n === 2) return `ألبوم (صورتان)`;",
    "return `ألبوم (${formatArabicNumber(n)} صور)`;",
  ].join("\n");
  assert.equal(ungrammaticalCounts(handled).length, 0);
  // durations are not counted nouns
  assert.equal(
    ungrammaticalCounts("const s = `آخر ${formatArabicNumber(7)} أيام`;")
      .length,
    0,
  );
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/*
 * Contrast is a property of the palette, not of a screenshot.
 *
 * The review screen was audited by eye first (there is no device here), but an
 * eye cannot re-run on the next token change. These checks read the palette
 * source itself, so a hex edited for looks has to answer for readability: text
 * pairs at 4.5:1, the outlines that make a control look pressable at 3:1.
 */

const COLORS_TS = readFileSync(
  new URL("../constants/colors.ts", import.meta.url),
  "utf8",
);

/** Pull `key: "#RRGGBB"` pairs out of one theme block. */
function palette(theme) {
  const start = COLORS_TS.indexOf(`${theme}: {`);
  assert.ok(start > 0, `no ${theme} palette in constants/colors.ts`);
  let depth = 0;
  let end = start;
  for (let i = COLORS_TS.indexOf("{", start); i < COLORS_TS.length; i += 1) {
    if (COLORS_TS[i] === "{") depth += 1;
    if (COLORS_TS[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  const block = COLORS_TS.slice(start, end);
  const entries = {};
  for (const [, key, hex] of block.matchAll(
    /^\s*([A-Za-z][\w]*):\s*"(#[0-9A-Fa-f]{6})",?$/gm,
  )) {
    entries[key] = hex.toUpperCase();
  }
  return entries;
}

function channel(value) {
  const v = value / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function luminance(hex) {
  const h = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) =>
    channel(parseInt(h.slice(i, i + 2), 16)),
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/*
 * Every pair the review queue puts on screen: the summary card, its readiness
 * pill, the chip row, the bottom bar and the search field.
 */
const TEXT_PAIRS = [
  ["product name", "foreground", "card"],
  ["meta line", "mutedForeground", "card"],
  ["warning note", "warning", "card"],
  ["present price", "foreground", "card"],
  ["missing price", "mutedForeground", "card"],
  ["decision line", "foreground", "card"],
  ["details strip", "primary", "card"],
  ["bottom bar caption", "mutedForeground", "card"],
  ["empty state copy", "mutedForeground", "background"],
  ["chip label", "foreground", "card"],
  ["active chip label", "green", "greenSoft"],
  ["selection chip", "primary", "card"],
  ["selection chip filled", "primaryForeground", "primary"],
  ["pill green", "accentForeground", "accent"],
  ["pill amber", "warning", "warningSoft"],
  ["pill grey", "secondaryForeground", "secondary"],
  ["error line", "destructive", "card"],
  ["search placeholder", "mutedForeground", "card"],
  /* The accent surface: the price-preference links live here. */
  ["accent surface link", "accentForeground", "accent"],
  ["accent surface note", "warning", "accent"],
  ["price option badge", "primary", "card"],
  /* The publish modal: a blocked primary action still has to be readable. */
  ["disabled action label", "disabledForeground", "disabled"],
  ["blocker row", "destructive", "destructiveSoft"],
  ["blocker row (informational)", "mutedForeground", "secondary"],
];

/* Outlines and bars are not text: 3:1 is the bar (WCAG 1.4.11). */
const OUTLINE_PAIRS = [
  ["chip outline", "controlBorder", "card"],
  ["chip outline on page", "controlBorder", "background"],
  ["search field outline", "controlBorder", "card"],
  /* Publish progress: the fill has to be visible against its own track. */
  ["progress fill (complete)", "accentForeground", "secondary"],
  ["progress fill (running)", "warning", "secondary"],
  ["progress fill (incomplete)", "destructive", "secondary"],
];

for (const theme of ["light", "dark"]) {
  test(`the ${theme} review palette is readable`, () => {
    const colors = palette(theme);
    const missing = [];
    const failures = [];
    for (const [label, fg, bg] of TEXT_PAIRS) {
      if (!colors[fg] || !colors[bg]) {
        missing.push(`${label} (${fg} on ${bg})`);
        continue;
      }
      const value = ratio(colors[fg], colors[bg]);
      if (value < 4.5) {
        failures.push(
          `${label}: ${value.toFixed(2)}:1 (${colors[fg]} on ${colors[bg]})`,
        );
      }
    }
    for (const [label, fg, bg] of OUTLINE_PAIRS) {
      if (!colors[fg] || !colors[bg]) {
        missing.push(`${label} (${fg} on ${bg})`);
        continue;
      }
      const value = ratio(colors[fg], colors[bg]);
      if (value < 3) {
        failures.push(
          `${label}: ${value.toFixed(2)}:1 (${colors[fg]} on ${bg})`,
        );
      }
    }
    assert.deepEqual(
      missing,
      [],
      `palette has no token for: ${missing.join(", ")}`,
    );
    assert.deepEqual(
      failures,
      [],
      `below the contrast floor —\n${failures.join("\n")}`,
    );
  });
}

test("the accent surface has exactly one legible link colour", () => {
  /*
   * `primary` on `accent` measures 4.26:1 in light — under the floor, and it
   * was what the price-preference links used before they were moved to
   * `accentForeground` (6.13:1). Both numbers are asserted so a future "tidy-up"
   * back to primary has to delete a failing expectation, not just look fine.
   */
  const light = palette("light");
  assert.ok(
    ratio(light.accentForeground, light.accent) >= 4.5,
    "accentForeground must stay readable on accent",
  );
  assert.ok(
    ratio(light.primary, light.accent) < 4.5,
    "if primary on accent becomes legible, reconsider the token split",
  );
});

test("a pressable chip outlines itself in controlBorder", () => {
  /*
   * The channels hub drew its four action chips with `borderColor: colors.border`
   * — 1.24:1 against the card, the same hairline that separates two surfaces.
   * The fix is per call site (the colour sits beside the style so states can
   * override it), so the guard counts the two: every secondaryButton usage has
   * to name controlBorder.
   */
  const source = readFileSync(
    new URL("../components/sources/ChannelsHubScreen.tsx", import.meta.url),
    "utf8",
  );
  /*
   * Each usage is `styles.secondaryButton,` followed by an object that names the
   * border. Matching the pair (not two separate counts) keeps an unrelated
   * controlBorder elsewhere in the file from passing the check by accident.
   */
  const usages = [
    ...source.matchAll(/styles\.secondaryButton,\s*\{([^}]*)\}/g),
  ];
  assert.ok(usages.length > 0, "no secondaryButton left in the channels hub");
  for (const [, body] of usages) {
    assert.match(
      body,
      /borderColor: colors\.controlBorder/,
      `a secondaryButton is outlined with something other than controlBorder: ${body.trim()}`,
    );
  }
});

test("a chip outline is not the card hairline", () => {
  /*
   * The chip row shipped with `border` once: 1.24:1 against the page, which is
   * a hairline between two surfaces, not an edge a thumb can find. Keeping the
   * two tokens distinct is the whole fix, so assert the distinction and not
   * just the number.
   */
  const light = palette("light");
  assert.notEqual(light.controlBorder, light.border);
  assert.ok(
    ratio(light.controlBorder, light.background) >
      ratio(light.border, light.background) * 2,
    "controlBorder must stay clearly darker than border",
  );
});

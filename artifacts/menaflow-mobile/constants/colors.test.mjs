import assert from "node:assert/strict";
import test from "node:test";

import colors from "./colors.ts";

/**
 * Contrast guard for the semantic tokens.
 *
 * The 2026-12-03 review found `primary`-on-`accent` text (4.26:1) and
 * `mutedForeground`-on-`muted` (4.39:1) while dark mode passed — the light
 * palette is the one that drifts. These assertions pin every text pairing the
 * app actually composes, so a future token tweak fails here instead of shipping
 * unreadable Arabic helper text.
 */

const hexToRgb = (hex) => {
  const digits = hex.replace("#", "");
  const full =
    digits.length === 3
      ? digits
          .split("")
          .map((c) => c + c)
          .join("")
      : digits;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
};

const luminance = ([r, g, b]) => {
  const channel = (value) => {
    const s = value / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};

const contrast = (foreground, background) => {
  const a = luminance(hexToRgb(foreground));
  const b = luminance(hexToRgb(background));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

/** Text pairs the app composes, with the WCAG AA floor they must clear. */
const TEXT_PAIRS = [
  // primary content
  ["foreground", "background", 4.5],
  ["foreground", "card", 4.5],
  // secondary / helper copy
  ["mutedForeground", "background", 4.5],
  ["mutedForeground", "card", 4.5],
  ["mutedForeground", "secondary", 4.5],
  ["mutedForeground", "muted", 4.5],
  ["mutedForeground", "accent", 4.5],
  ["mutedForeground", "warningSoft", 4.5],
  ["secondaryForeground", "secondary", 4.5],
  // filled controls
  ["primaryForeground", "primary", 4.5],
  ["primaryForeground", "green", 4.5],
  ["warningForeground", "warning", 4.5],
  ["destructiveForeground", "destructive", 4.5],
  ["disabledForeground", "disabled", 4.5],
  // tinted badges — never `primary` on `accent` (4.26:1)
  ["accentForeground", "accent", 4.5],
  ["accentForeground", "secondary", 4.5],
  ["warning", "warningSoft", 4.5],
  ["destructive", "destructiveSoft", 4.5],
  ["blue", "blueSoft", 4.5],
  // links straight on a surface
  ["primary", "background", 4.5],
  ["primary", "card", 4.5],
];

/**
 * Brand labels, pinned to the surfaces they are actually drawn on.
 *
 * `whatsapp` on `accent` is 4.26:1 in light and is therefore never used for
 * text — the reports channel counters moved to `accentForeground` instead — so
 * this list is the contract, not "every token on every tint".
 */
const BRAND_TEXT_PAIRS = [
  ["instagram", "card"],
  ["instagram", "background"],
  ["instagram", "accent"],
  ["facebook", "card"],
  ["facebook", "background"],
  ["facebook", "accent"],
  ["whatsapp", "card"],
  ["whatsapp", "background"],
];

for (const scheme of ["light", "dark"]) {
  const palette = colors[scheme];

  test(`${scheme} palette clears AA for every composed text pair`, () => {
    for (const [fg, bg, floor] of TEXT_PAIRS) {
      const ratio = contrast(palette[fg], palette[bg]);
      assert.ok(
        ratio >= floor,
        `${fg} on ${bg} in ${scheme} = ${ratio.toFixed(2)}:1 (needs ${floor})`,
      );
    }
  });

  test(`${scheme} brand colours stay legible on the surfaces they label`, () => {
    for (const [fg, bg] of BRAND_TEXT_PAIRS) {
      const ratio = contrast(palette[fg], palette[bg]);
      assert.ok(
        ratio >= 4.5,
        `${fg} on ${bg} in ${scheme} = ${ratio.toFixed(2)}:1`,
      );
    }
  });

  test(`${scheme} keeps interactive borders distinguishable`, () => {
    // WCAG 1.4.11: non-text UI needs 3:1 against the adjacent surface.
    for (const surface of ["card", "background"]) {
      const ratio = contrast(palette.controlBorder, palette[surface]);
      assert.ok(
        ratio >= 3,
        `controlBorder on ${surface} in ${scheme} = ${ratio.toFixed(3)}:1`,
      );
    }
  });
}

test("both palettes define the same token names", () => {
  const light = Object.keys(colors.light).sort();
  const dark = Object.keys(colors.dark).sort();
  assert.deepEqual(dark, light);
});

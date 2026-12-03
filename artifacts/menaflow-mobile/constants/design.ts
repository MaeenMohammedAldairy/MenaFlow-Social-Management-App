/**
 * Scheme-independent design scales (2026-12-03 UI/UX review, batch 2).
 *
 * Colors live in `constants/colors.ts`; this file adds the three scales the
 * review found missing (F4/F5/F6): typography, spacing, and corner radius.
 * They are deliberately small so they can be adopted gradually — new
 * primitives (AppSheet/AppChip/AppImage) use them from day one, and existing
 * screens migrate when touched, not in a bulk rewrite.
 *
 * Arabic body text needs generous leading; every type step carries its own
 * lineHeight so screens stop inventing 13.5/12.5 half-pixel sizes.
 */

export const typography = {
  /** Badges, counters, timestamps. */
  caption: { fontSize: 12, lineHeight: 18 },
  /** Secondary labels, hints, chip text. */
  small: { fontSize: 13, lineHeight: 19 },
  /** Default body text. */
  body: { fontSize: 14, lineHeight: 21 },
  /** Panel and section titles. */
  title: { fontSize: 16, lineHeight: 24 },
  /** Screen headers. */
  header: { fontSize: 20, lineHeight: 28 },
  /** Hero / display numbers. */
  display: { fontSize: 28, lineHeight: 36 },
} as const;

/** 4px grid. Odd values (7/9/5/3) were drift, not decisions. */
export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

/**
 * Corner radius scale. Replaces the dead `colors.radius: 18` token and the
 * 29 ad-hoc values; `pill` is for fully rounded chips/badges.
 */
export const radius = {
  sm: 10,
  md: 12,
  lg: 16,
  xl: 20,
  pill: 999,
} as const;

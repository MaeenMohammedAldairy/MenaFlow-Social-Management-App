/**
 * Selection rule (2026-12-08).
 *
 * Two pairings are easy to get wrong because they look fine in dark mode:
 * - `primary` on `accent` is 4.26:1 in light — so **selected/active labels that
 *   sit on an `accent` fill use `accentForeground`** (6.13:1 light / 7.47:1
 *   dark). `primary` stays for icons and for text on `card`/`background`.
 * - `primary` on `secondary` is 4.38:1 in light, so ghost buttons on
 *   `secondary` use `accentForeground` too.
 * `constants/colors.test.mjs` fails the build if a token drifts back under AA.
 */
/**
 * Semantic design tokens for the mobile app.
 *
 * These tokens mirror the naming conventions used in web artifacts (index.css)
 * so that multi-artifact projects share a cohesive visual identity.
 *
 * Replace the placeholder values below with values that match the project's
 * brand. If a sibling web artifact exists, read its index.css and convert the
 * HSL values to hex so both artifacts use the same palette.
 *
 * To add dark mode, add a `dark` key with the same token names.
 * The useColors() hook will automatically pick it up.
 */

const colors = {
  light: {
    // Legacy aliases (kept for backward compatibility)
    text: "#152B3B",
    tint: "#087F68",

    // Core surfaces
    background: "#F5F7F6",
    foreground: "#152B3B",

    // Cards / elevated surfaces
    card: "#FFFFFF",
    cardForeground: "#152B3B",

    // Primary action color (buttons, links, active states)
    primary: "#087F68",
    primaryForeground: "#FFFFFF",

    // Secondary / less-emphasis interactive surfaces
    secondary: "#EEF2F1",
    secondaryForeground: "#24394B",

    // Muted / subdued elements (dividers, timestamps, placeholders)
    muted: "#E8EEEB",
    // 2026-12-08: #5F6F7F failed AA for small text on the tinted surfaces it is
    // used on (accent 4.44:1, muted 4.39:1), and those pairings are the muted
    // banners and helper lines throughout the app. #576776 is the same blue-grey
    // one step deeper and clears AA on all of them (accent 5.01, muted 4.95,
    // secondary 5.16, card 5.82) without shifting the palette's character.
    mutedForeground: "#576776",

    // Accent highlights (badges, selected items, focus rings)
    accent: "#DDF3E9",
    accentForeground: "#08644F",

    // Destructive actions (delete, error states)
    destructive: "#C62828",
    destructiveForeground: "#FFFFFF",
    destructiveSoft: "#FDECEC",

    // Borders and input outlines
    border: "#D7E1DC",
    controlBorder: "#7B9088",
    input: "#D7E1DC",
    shadow: "#0A2540",
    overlay: "rgba(10, 37, 64, 0.45)",
    disabled: "#DDE6E3",
    disabledForeground: "#4A5B6B",
    mediaOverlay: "rgba(0, 0, 0, 0.35)",
    mediaOverlayForeground: "#FFFFFF",
    mediaLightbox: "rgba(0, 0, 0, 0.9)",
    qrSurface: "#FFFFFF",
    warning: "#9A5A00",
    warningForeground: "#FFFFFF",
    warningSoft: "#FEF5E7",
    green: "#08644F",
    greenSoft: "#DDF3E9",
    blue: "#285FA8",
    blueSoft: "#E5EDF9",
    instagram: "#B32D78",
    facebook: "#1F5FBF",
    whatsapp: "#087F68",
  },

  dark: {
    text: "#EAF1F5",
    tint: "#47D6A4",
    background: "#0D1722",
    foreground: "#EAF1F5",
    card: "#152331",
    cardForeground: "#EAF1F5",
    primary: "#35C799",
    primaryForeground: "#07271F",
    secondary: "#20313F",
    secondaryForeground: "#DFE8ED",
    muted: "#20313F",
    mutedForeground: "#A6B6C2",
    accent: "#173D32",
    accentForeground: "#72E0B8",
    destructive: "#FF7A7A",
    destructiveForeground: "#2B080A",
    destructiveSoft: "#381B1F",
    border: "#2C3E4B",
    controlBorder: "#56738A",
    input: "#2C3E4B",
    shadow: "#000000",
    overlay: "rgba(0, 0, 0, 0.55)",
    disabled: "#243544",
    disabledForeground: "#93A5B5",
    mediaOverlay: "rgba(0, 0, 0, 0.35)",
    mediaOverlayForeground: "#FFFFFF",
    mediaLightbox: "rgba(0, 0, 0, 0.9)",
    qrSurface: "#FFFFFF",
    warning: "#F2BF60",
    warningForeground: "#261A04",
    warningSoft: "#332815",
    green: "#35C799",
    greenSoft: "#173D32",
    blue: "#8DB8F2",
    blueSoft: "#1B3450",
    // #E17AB9 measured 4.39:1 on `accent` — the tint the reports channel
    // counters sit on — under AA for that 14px bold number. #ED8CC3 is the same
    // rose one step lighter: accent 5.22, secondary 5.81, card 6.94.
    instagram: "#ED8CC3",
    facebook: "#80ACF0",
    whatsapp: "#47D6A4",
  },

};

export default colors;

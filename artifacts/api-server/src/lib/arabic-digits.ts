/**
 * Shared Arabic-Indic (٠-٩) and Extended Arabic-Indic / Persian (۰-۹) digit
 * normalization helpers for server validation, search, and order intake.
 */
export function normalizeArabicDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0));
}

export function normalizeArabicMoneyInput(value: string): string {
  const asciiDigits = normalizeArabicDigits(value).replace(/٫/g, ".");
  // Strip thousands separators (ASCII comma or Arabic thousands separator) only when formatted as grouping.
  return asciiDigits
    .replace(/([0-9])[٬,](?=[0-9]{3}(?:[٬,.]|$))/g, "$1")
    .trim();
}

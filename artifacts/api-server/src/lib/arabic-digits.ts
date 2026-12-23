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
  const asciiDigits = normalizeArabicDigits(value).replace(/٫/g, ".").trim();
  // Validate the whole grouping before removing separators. A malformed
  // amount such as 1234,567 must not silently become 1234567.
  return /^\d{1,3}(?:[٬,]\d{3})+(?:\.\d+)?$/.test(asciiDigits)
    ? asciiDigits.replace(/[٬,]/g, "")
    : asciiDigits;
}

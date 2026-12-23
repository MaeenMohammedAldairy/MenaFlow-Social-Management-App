/**
 * arabic-text.ts
 *
 * One place for the text folding every product module needs: merchants write
 * WhatsApp offers with Arabic-Indic digits, diacritics, tatweel, hamza variants,
 * `*bold*` markers and emoji, and each reader used to carry its own private
 * normalizer. Six of them drifted far enough apart that the same quote could be
 * grounded in one module and refused in another — «رياال» was a currency token
 * to the price parser and an unknown word to the currency resolver.
 *
 * The functions here are the primitives. Each caller composes the ones it
 * needs, so the composition stays visible next to the rule it serves:
 *
 * - `product-price-parsing.ts`  → digits + diacritics, whitespace
 * - `product-currency-resolution.ts` → digits-free letters, repeated letters
 * - `product-facts.ts`          → price text + markers + emoji + letters
 * - `product-extraction.ts`     → markers + emoji + diacritics + letters
 * - `product-utils.ts`          → diacritics only (identity keys)
 */

import { normalizeArabicDigits } from "./arabic-digits.ts";

export const ARABIC_INDIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
export const PERSIAN_INDIC_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

const HARAKAT = /[\u064B-\u065F\u0670]/g;
const TATWEEL = /\u0640/g;
const FORMATTING_MARKERS = /[*_~`]+/g;
/** Emoji, their variation selectors and the joiner that glues sequences. */
const EMOJI = /[\p{Extended_Pictographic}\uFE0E\uFE0F\u200D]/gu;
/** The Arabic letter block, without the extended forms. */
const ARABIC_LETTER = "\\u0621-\\u064A";

/** Arabic-Indic and Persian digits to Latin, everything else untouched. */
export function toLatinDigits(value: string): string {
  return normalizeArabicDigits(value);
}

/** Harakat only. The identity key of a product name keeps tatweel as a separator. */
export function stripArabicHarakat(value: string): string {
  return value.replace(HARAKAT, "");
}

/** Harakat and tatweel are decoration: «ريــال» is «ريال». */
export function stripArabicDiacritics(value: string): string {
  return value.replace(HARAKAT, "").replace(TATWEEL, "");
}

/**
 * Spelling variants that are the same word: hamza forms, teh marbuta, alef
 * maqsurah, and case (for the Latin letters a code or a brand may carry).
 */
export function foldArabicLetters(value: string): string {
  return value
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    // Persian yeh/kaf are the Arabic letters on another keyboard layout. NFKC
    // decomposes the rial sign «﷼» (U+FDFC) into «ریال» with a Persian yeh, so
    // without this fold the sign read as no currency at all.
    .replace(/ی/g, "ي")
    .replace(/ک/g, "ك")
    .toLocaleLowerCase();
}

/**
 * A letter the merchant held down twice is still that letter: «رياال» and
 * «دولاار» are how a phone keyboard writes «ريال» and «دولار». Only safe for
 * word matching, never for identity keys.
 */
export function collapseArabicLetterRuns(value: string): string {
  return value.replace(new RegExp(`([${ARABIC_LETTER}])\\1+`, "g"), "$1");
}

/** WhatsApp's `*bold*`, `_italic_`, `~strike~` and code markers. */
export function stripFormattingMarkers(value: string): string {
  return value.replace(FORMATTING_MARKERS, "");
}

/** Emoji become a space so the words around them do not fuse. */
export function stripEmoji(value: string): string {
  return value.replace(EMOJI, " ");
}

/**
 * A light Arabic stem for comparing the words of a message with the words of a
 * photo: the possessive suffixes «ها/هم/ه» and a final alef or yaa left by
 * tanween, dual or plural («حراريه» and «حراره» are both «حرار»). Short words
 * are left alone — «شاي» must not become «ش».
 */
export function lightStemArabic(value: string): string {
  if (value.length < 4) return value;
  return value.replace(/(?:ها|هم|ه)$/u, "").replace(/(?:ا|ي)$/u, "");
}

export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * Same folding, but line breaks survive: a currency written at the end of one
 * line must not bleed onto a SKU or a camera watermark on the next.
 */
export function collapseWhitespacePreservingLines(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n */g, "\n")
    .trim();
}

function isTokenCharacter(value: string | undefined): boolean {
  return Boolean(value) && /[\p{L}\p{N}]/u.test(value!);
}

/**
 * Containment that ignores how the merchant spaced the words, without letting a
 * number match inside a longer number: «6 فتحات» is grounded in «6فتحات», while
 * «12 قطعة» is not grounded in «112 قطعة».
 *
 * Both sides must already be folded by the caller; this only decides spacing
 * and digit boundaries.
 */
export function containsIgnoringSpacing(
  haystack: string,
  needle: string,
): boolean {
  if (!needle) return false;
  if (haystack.includes(needle)) return true;
  const tightHaystack = haystack.replace(/\s+/g, "");
  const tightNeedle = needle.replace(/\s+/g, "");
  if (!tightNeedle) return false;
  const startsWithDigit = /^\d/.test(tightNeedle);
  const endsWithDigit = /\d$/.test(tightNeedle);
  for (let from = 0; from <= tightHaystack.length - tightNeedle.length; from += 1) {
    const index = tightHaystack.indexOf(tightNeedle, from);
    if (index === -1) return false;
    const before = tightHaystack[index - 1];
    const after = tightHaystack[index + tightNeedle.length];
    const beforeOk = !startsWithDigit || !isDigit(before);
    const afterOk = !endsWithDigit || !isDigit(after);
    if (beforeOk && afterOk) return true;
    from = index;
  }
  return false;
}

function isDigit(value: string | undefined): boolean {
  return Boolean(value) && /\d/.test(value!);
}

/**
 * Moves a cut point out of the middle of a word or a number, so a snippet shown
 * to the merchant never starts or ends with half a token («10» … «00 رياال»).
 */
export function snapToTokenBoundary(
  text: string,
  start: number,
  end: number,
): { start: number; end: number } {
  let snappedStart = Math.max(0, Math.min(start, text.length));
  let snappedEnd = Math.max(snappedStart, Math.min(end, text.length));
  if (
    snappedStart > 0 &&
    isTokenCharacter(text[snappedStart - 1]) &&
    isTokenCharacter(text[snappedStart])
  ) {
    const space = text.lastIndexOf(" ", snappedStart);
    const line = text.lastIndexOf("\n", snappedStart);
    const boundary = Math.max(space, line);
    snappedStart = boundary === -1 ? 0 : boundary + 1;
  }
  if (
    snappedEnd < text.length &&
    isTokenCharacter(text[snappedEnd - 1]) &&
    isTokenCharacter(text[snappedEnd])
  ) {
    const space = text.indexOf(" ", snappedEnd);
    const line = text.indexOf("\n", snappedEnd);
    const candidates = [space, line].filter((index) => index !== -1);
    snappedEnd = candidates.length ? Math.min(...candidates) : text.length;
  }
  return { start: snappedStart, end: snappedEnd };
}

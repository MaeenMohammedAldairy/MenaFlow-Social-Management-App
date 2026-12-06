import { containsIgnoringSpacing, foldArabicLetters, stripArabicDiacritics, toLatinDigits } from "./arabic-text.ts";
import { findNumberMentions } from "./product-price-parsing.ts";

function fold(text: string): string {
  return foldArabicLetters(stripArabicDiacritics(toLatinDigits(text.normalize("NFKC"))))
    .toLowerCase().replace(/\s+/g, " ").trim();
}

/** Conservative semantic check: an unrecognised or contradictory quote needs a person. */
export function supportedAvailability(value: unknown, quote: unknown): boolean {
  if (typeof quote !== "string") return false;
  const text = fold(quote);
  const negativePattern = /(?:غير|مش|مو|مب|ليس|ليست|ما|لا)\s*(?:متوفر|متاح|موجود)|لا\s*يوجد|نفد(?:ت)?|خلص(?:ت)?|sold\s*out|out\s*of\s*stock|no\s+stock|unavailable|not\s+(?:in\s+stock|available)|isn[’']?t\s+available/gi;
  const negative = negativePattern.test(text);
  const remainder = text.replace(negativePattern, " ");
  const preorder = /طلب\s*مسبق|حجز\s*مسبق|pre[ -]?order/i.test(remainder);
  const positive = /متوفر|متاح|موجود|in\s*stock|available/i.test(remainder);
  // Mixed or unrecognised statements cannot establish a single status.
  if (Number(negative) + Number(preorder) + Number(positive) !== 1) return false;
  if (negative) return value === "out_of_stock";
  if (preorder) return value === "preorder";
  return value === "in_stock" && positive;
}

/** A variant quote must contain its label and a single, matching price. */
export function supportedVariantQuote(label: string, price: string, quote: unknown): boolean {
  if (typeof quote !== "string" || !quote.trim()) return false;
  // Common merchant synonyms for compartments; preserve number boundaries.
  const normalizeLabel = (value: string) => fold(value).replace(/فتحات|خانات/g, "خانات");
  if (!containsIgnoringSpacing(normalizeLabel(quote), normalizeLabel(label))) return false;
  const labelNumbers = new Set(findNumberMentions(label).map((mention) => mention.value));
  const numbers = findNumberMentions(quote).map((mention) => mention.value);
  return numbers.includes(price) && numbers.every((number) => number === price || labelNumbers.has(number));
}

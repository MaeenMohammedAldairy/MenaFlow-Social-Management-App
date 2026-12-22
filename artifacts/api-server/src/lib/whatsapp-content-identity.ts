import { createHash } from "node:crypto";

import { normalizeArabicDigits } from "./arabic-digits.ts";
import { stripArabicDiacritics } from "./arabic-text.ts";

/**
 * Content identity for WhatsApp messages (Phase 2, strict plan 2026-12-21).
 *
 * Merchants re-post the same offer again and again: same photos, same words,
 * minutes or days apart. Before this helper, every re-post was indistinguishable
 * from new content, so the association pipeline generated a fresh competing
 * suggestion (or auto-pair) per re-post — the merchant reviewed the same
 * pairing over and over, and identical albums could be extracted into
 * duplicate drafts.
 *
 * A message's content key is derived from what cannot change between
 * re-posts: the stored-image fingerprints (`sha256` on the media row) and a
 * normalized rendering of its text. Two messages with the same key are
 * occurrences of one content; the earliest is the anchor that carries review
 * and auto-link decisions for all of them.
 *
 * Strength rules are deliberately conservative — a weak key must never merge
 * two different offers:
 * - Any stored image fingerprint anchors identity on its own. (Images are
 *   content-addressed by the download pipeline, so equal fingerprints mean
 *   byte-equal photos.)
 * - Text alone anchors only when at least three normalized words survive:
 *   «تمام», «وصل جديد» and friends repeat across unrelated offers.
 * - Short text next to images is ignored for identity: the same photos with
 *   a one-word caption change are still the same offer photos.
 *
 * The text pipeline mirrors `normalizedBundleWords` in
 * whatsapp-association-suggestions.ts (digits folded, diacritics and tatweel
 * stripped, alef/teh folding, decorative elongation collapsed) so identity
 * and bundle matching agree on what "the same words" means.
 */
export function normalizeWhatsAppContentText(
  text: string | null | undefined,
): string {
  if (!text) return "";
  return stripArabicDiacritics(normalizeArabicDigits(text).normalize("NFKC"))
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/([\u0621-\u064A])\1{2,}/g, "$1")
    .toLocaleLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(" ");
}

export function computeWhatsAppContentKey(input: {
  text?: string | null;
  imageSha256s?: readonly (string | null | undefined)[];
}): string | null {
  const shas = [
    ...new Set(
      (input.imageSha256s ?? [])
        .filter((value): value is string => Boolean(value))
        .map((value) => value.toLowerCase()),
    ),
  ].sort();
  const normalizedText = normalizeWhatsAppContentText(input.text);
  const wordCount = normalizedText ? normalizedText.split(" ").length : 0;
  const strongText = wordCount >= 3;
  if (shas.length === 0 && !strongText) return null;
  const payload = `v1|img:${shas.join(",")}|txt:${strongText ? normalizedText : ""}`;
  return createHash("sha256").update(payload).digest("hex");
}

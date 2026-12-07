/**
 * product-draft-variants.ts
 *
 * One product per size.
 *
 * An advertisement that lists sizes with their own prices («6 فتحات بـ 9000»,
 * «8 فتحات بـ 10500») is not one product with an ambiguous price: it is several
 * products. The extraction keeps the sizes as `variants` on the suggestion, and
 * this module turns the merchant's choice of sizes into the product inputs the
 * draft route writes — each with the price the message states for it, and with
 * the size written into the name so the catalog needs no column for it.
 *
 * Pure: no database, no model, no side effects.
 */

import { supportedVariantQuote } from "./product-extraction-evidence.ts";

import {
  foldArabicLetters,
  stripArabicDiacritics,
  toLatinDigits,
} from "./arabic-text.ts";

export type StoredProductVariant = {
  label: string;
  /** The price the message states for this size, as a decimal string. */
  price: string;
  rawPriceText: string | null;
  /** The merchant's words for this size and price, when the reading kept them. */
  quote: string | null;
};

function text(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return null;
  return value.trim() ? value.trim() : null;
}

/** The sizes stored on a suggestion, ignoring anything malformed. */
export function storedProductVariants(value: unknown): StoredProductVariant[] {
  if (!Array.isArray(value)) return [];
  const variants: StoredProductVariant[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const label = text(record.label);
    const price = text(record.price);
    if (!label || !price || !supportedVariantQuote(label, price, record.quote)) continue;
    if (variants.some((variant) => variant.label === label)) continue;
    variants.push({
      label,
      price,
      rawPriceText: text(record.rawPriceText),
      quote: text(record.quote),
    });
  }
  return variants;
}

/**
 * The sizes a request asks to create: `[]` when none were named, `null` when
 * the list itself is malformed.
 */
export function requestedVariantLabels(value: unknown): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 20) return null;
  const labels: string[] = [];
  for (const entry of value) {
    // A label is text: a number would be a label the advertisement never wrote.
    if (typeof entry !== "string") return null;
    const label = entry.trim();
    if (!label || label.length > 80) return null;
    if (!labels.includes(label)) labels.push(label);
  }
  return labels;
}

function folded(value: string): string {
  return foldArabicLetters(stripArabicDiacritics(toLatinDigits(value))).replace(
    /\s+/g,
    "",
  );
}

/**
 * The product name for one size: the product's name with the size appended,
 * unless the name already ends with that size.
 */
export function variantProductName(name: unknown, label: string): string {
  const base = typeof name === "string" ? name.trim() : "";
  const size = label.trim();
  if (!base || !size) return base;
  if (folded(base).endsWith(folded(size))) return base;
  return `${base} — ${size}`;
}

/**
 * The SKU for one size when a single request writes several sizes.
 *
 * `mena_products_workspace_sku_key` makes a SKU unique per workspace, so
 * copying the advertisement's SKU onto every size made the second insert fail
 * and rolled back the whole request with a generic server error. Each size
 * gets the family code plus its own label (`23505` → `23505-42`), the same
 * family convention the order lookup already matches by prefix. A SKU that
 * already ends with the label is kept as written. The result stays within the
 * 100-character column rule.
 */
export function variantProductSku(sku: unknown, label: string): string | null {
  const base = typeof sku === "string" ? sku.trim() : "";
  if (!base) return null;
  const suffix = toLatinDigits(label)
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
  if (!suffix) return base.slice(0, 100);
  if (folded(base).endsWith(folded(suffix))) return base.slice(0, 100);
  const joined = `${base}-${suffix}`;
  return joined.length <= 100
    ? joined
    : `${base.slice(0, Math.max(1, 99 - suffix.length))}-${suffix}`.slice(0, 100);
}

/** Product ids a suggestion records as created from it. */
export function createdProductIds(value: unknown): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const ids = (value as { createdProductIds?: unknown }).createdProductIds;
  if (!Array.isArray(ids)) return [];
  return ids.filter(
    (id): id is string => typeof id === "string" && id.trim().length > 0,
  );
}

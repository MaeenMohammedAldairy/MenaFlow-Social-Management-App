/**
 * product-price-format.ts
 *
 * One way to write a price for a person.
 *
 * The catalog stored `numeric(12,2)`, so a price reached a merchant as
 * «9000.00 YER» — a database rendering, not a sentence — and the mobile app
 * formatted its own copy with a second table and a second rule. This module is
 * the single format: Latin digits with thousands separators, then the
 * currency's Arabic name. The server composes the published text and sends the
 * label with every product, so a card, a shared message and a post all say the
 * same thing about the same price.
 *
 * Pure: no database, no model, no side effects.
 */

import { toLatinDigits } from "./arabic-text.ts";

/** The Arabic name of each currency the product is sold in. */
export const PRODUCT_CURRENCY_LABELS: Readonly<Record<string, string>> = {
  YER: "ريال يمني",
  SAR: "ريال سعودي",
  AED: "درهم إماراتي",
  USD: "دولار أمريكي",
  EUR: "يورو",
  EGP: "جنيه مصري",
  KWD: "دينار كويتي",
  QAR: "ريال قطري",
  BHD: "دينار بحريني",
  OMR: "ريال عماني",
  JOD: "دينار أردني",
  IQD: "دينار عراقي",
  MAD: "درهم مغربي",
  TND: "دينار تونسي",
  DZD: "دينار جزائري",
  LYD: "دينار ليبي",
  LBP: "ليرة لبنانية",
  SYP: "ليرة سورية",
  SDG: "جنيه سوداني",
  MRU: "أوقية موريتانية",
  GBP: "جنيه إسترليني",
};

/** Latin digits: merchants type prices in them, and they match the catalog. */
const ARABIC_LOCALE = "ar-EG-u-nu-latn";

/** The currency's name, or its code when this table has no name for it. */
export function productCurrencyLabel(
  currency: string | null | undefined,
): string | null {
  const code = currency?.trim().toUpperCase();
  if (!code) return null;
  return PRODUCT_CURRENCY_LABELS[code] ?? code;
}

/**
 * «9,000 ريال يمني», or `null` when there is no price to show. A price with no
 * currency is still shown as a number — hiding it is how a known price became
 * indistinguishable from a missing one.
 */
export function formatProductPrice(
  price: string | number | null | undefined,
  currency: string | null | undefined,
): string | null {
  if (price === null || price === undefined) return null;
  const written = toLatinDigits(String(price).trim());
  if (!written) return null;
  const label = productCurrencyLabel(currency);
  const amount = Number(written.replace(/[٬,]/g, ""));
  const digits = Number.isFinite(amount)
    ? new Intl.NumberFormat(ARABIC_LOCALE, {
        maximumFractionDigits: 2,
      }).format(amount)
    : written;
  return label ? `${digits} ${label}` : digits;
}

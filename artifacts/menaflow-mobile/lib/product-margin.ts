/**
 * What a product earns, decided once.
 *
 * Margin is the number a merchant acts on — it decides whether to discount, to
 * post, or to stop selling — and it is also the easiest number in the app to
 * get wrong. Three traps, each of which produces a confident wrong answer:
 *
 * 1. `cost_price` is nullable and null means *unknown*, not zero. Treating it as
 *    zero reports a 100% margin on every product nobody has costed yet, which is
 *    both false and flattering.
 * 2. Prices are decimal *strings* end to end (see `CatalogProduct.price`), so
 *    arithmetic has to go through `Number` exactly once, here, and never through
 *    a float that has already been concatenated.
 * 3. A cost above the price is a loss, and a "-12%" rendered next to a green
 *    arrow reads as profit. The sign and the wording have to agree.
 *
 * Pure, and tested in plain Node: the card, the detail screen and any future
 * export all read the same answer from here rather than each dividing two
 * strings themselves.
 */

/** Everything needed to price a product. Deliberately not `CatalogProduct`. */
export type MarginInput = {
  price: string | null;
  costPrice: string | null;
  currency: string | null;
};

export type ProductMargin =
  /** Nothing to show: no cost, no price, or a price of zero. */
  | { kind: "unknown"; reason: "no-cost" | "no-price" | "zero-price" }
  /** A real, computable margin. */
  | {
      kind: "known";
      /** (price − cost) ÷ price, as a *fraction* (0.35 = 35%). */
      ratio: number;
      /** The same number rounded for display, in whole percent. */
      percent: number;
      /** Absolute profit per unit, already formatted. */
      profitLabel: string;
      /** True when the product sells below cost. */
      loss: boolean;
    };

const CURRENCY_LABELS: Readonly<Record<string, string>> = {
  YER: "ريال يمني",
  SAR: "ريال سعودي",
  AED: "درهم إماراتي",
  USD: "دولار",
  EUR: "يورو",
  EGP: "جنيه مصري",
  KWD: "دينار كويتي",
  QAR: "ريال قطري",
  OMR: "ريال عماني",
  BHD: "دينار بحريني",
  JOD: "دينار أردني",
  IQD: "دينار عراقي",
};

/**
 * A decimal string or number as a finite, non-negative amount.
 *
 * Returns null rather than NaN for anything unusable: `Number("")` is 0 and
 * `Number(" ")` is 0, so an empty cost would silently become a free product.
 */
function amount(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

/**
 * Groups the integer part with commas, keeping up to two decimals.
 *
 * Not `toLocaleString`: the app pins `ar-EG-u-nu-latn` everywhere else, and a
 * margin read out in Eastern Arabic numerals beside a price in Latin ones looks
 * like a different number. Whole amounts lose the `.00` because «1,200.00 ريال»
 * is harder to read than «1,200 ريال» and no merchant prices in half a rial.
 */
export function formatMoney(
  value: number,
  currency: string | null,
): string {
  const rounded = Math.round(value * 100) / 100;
  const [whole, fraction] = rounded.toFixed(2).split(".");
  const grouped = (whole ?? "0").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  // `33.50` is not a price a merchant writes; `33.5` is. Only a zero remainder
  // is dropped — 33.05 keeps its leading zero.
  const trimmed = (fraction ?? "00").replace(/0+$/, "");
  const number = trimmed ? `${grouped}.${trimmed}` : grouped;
  const label = currency ? CURRENCY_LABELS[currency] ?? currency : null;
  return label ? `${number} ${label}` : number;
}

/**
 * The margin of one product.
 *
 * `profitLabel` carries the currency so a screen never has to join two strings
 * and get the order wrong between RTL and LTR. `loss` exists separately from a
 * negative `ratio` because the card colours and words the row from it.
 */
export function productMargin(input: MarginInput): ProductMargin {
  const price = amount(input.price);
  const cost = amount(input.costPrice);
  if (price === null) return { kind: "unknown", reason: "no-price" };
  if (price === 0) return { kind: "unknown", reason: "zero-price" };
  if (cost === null) return { kind: "unknown", reason: "no-cost" };

  const profit = price - cost;
  const ratio = profit / price;
  // Round half away from zero so -0.5% is not shown as 0% and read as break-even
  // when the product is actually a loss.
  const percent =
    Math.sign(ratio) * Math.round(Math.abs(ratio) * 100);
  return {
    kind: "known",
    ratio,
    percent,
    profitLabel: formatMoney(profit, input.currency),
    loss: ratio < 0,
  };
}

/**
 * The margin as one line of Arabic, or null when it should not be shown.
 *
 * «هامش 35%» is the phrase the card uses; the detail screen reads the numbers
 * separately. Null (not "—") for an unknown margin so a caller can decide to
 * omit the row entirely rather than print a dash in every uncosted product.
 */
export function marginLabel(margin: ProductMargin): string | null {
  if (margin.kind !== "known") return null;
  return margin.loss
    ? `خسارة ${Math.abs(margin.percent)}%`
    : `هامش ${margin.percent}%`;
}

/**
 * Why a margin is missing, in the merchant's words.
 *
 * A cost that was never entered and a product with no price are different
 * problems with different fixes, so they get different sentences — the detail
 * screen shows one as "add a cost" and the other as "set a price first".
 */
export function marginMissingReason(margin: ProductMargin): string {
  switch (margin.kind === "known" ? "" : margin.reason) {
    case "no-price":
      return "لا يمكن حساب الهامش قبل تحديد سعر البيع.";
    case "zero-price":
      return "سعر البيع صفر، فلا يوجد هامش يُحسب.";
    case "no-cost":
      return "لم تُدخل تكلفة الوحدة بعد. أضفها لمعرفة هامش الربح.";
    default:
      return "";
  }
}

/**
 * What a discounted price would earn.
 *
 * The discount question ("هل أستطيع تخفيض 10%؟") is the reason margin exists,
 * and answering it with arithmetic on the screen is how a merchant ends up
 * trusting a number the app never checked. Below cost is reported as such
 * rather than as a small positive margin.
 */
export function marginAtDiscount(
  input: MarginInput,
  discountPercent: number,
): ProductMargin {
  const price = amount(input.price);
  if (price === null) return { kind: "unknown", reason: "no-price" };
  const discount = Number.isFinite(discountPercent)
    ? Math.min(100, Math.max(0, discountPercent))
    : 0;
  // Clamped at zero: a 250% discount is nonsense, and a negative price would be
  // rejected by `amount()` and reported as "unknown" — hiding the fact that the
  // merchant is giving the product away and paying for it.
  const discounted = Math.max(0, price * (1 - discount / 100));
  return productMargin({
    ...input,
    // Two decimals keeps the discounted price inside the same precision the
    // column stores, so the answer matches what the order would actually charge.
    price: (Math.round(discounted * 100) / 100).toFixed(2),
  });
}

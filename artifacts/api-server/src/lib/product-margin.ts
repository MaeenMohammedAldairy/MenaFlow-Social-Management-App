/**
 * Margin, decided once on the server.
 *
 * The card, the detail screen, the CSV export and the product API all show a
 * margin, and three of those render it from data the server sent. Computing it
 * in each place is how the same product ends up showing «هامش 35%» on a card and
 * «هامش 34%» on its own screen — different rounding, or one of them dividing
 * strings.
 *
 * The rules, each of which a naive `(price - cost) / price` gets wrong:
 *
 * 1. A null cost means *unknown*, not zero. Treating it as zero reports a 100%
 *    margin on every product the merchant has not costed yet.
 * 2. A null or zero price has no margin to speak of — there is nothing to take a
 *    percentage of — and must not divide by zero.
 * 3. Selling below cost is a loss, and the sign has to survive to the label. A
 *    "-12%" beside a green chip reads as profit.
 *
 * Pure and dependency-free, so the route, the CSV export and the tests all call
 * the same function without a database.
 */

export type ProductMarginFields = {
  price: string | null;
  costPrice: string | null;
  currency: string | null;
};

export type ProductMargin =
  | { known: false; reason: "no-price" | "zero-price" | "no-cost" }
  | {
      known: true;
      /** Signed whole percent: 35 for a 35% margin, -12 for a 12% loss. */
      percent: number;
      /** Absolute profit per unit, formatted with the currency. */
      profitLabel: string;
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

/** A decimal string as a finite non-negative amount, or null. */
function amount(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

/**
 * Money with thousands separators and no pointless decimals.
 *
 * Latin digits on purpose: the app pins `ar-EG-u-nu-latn`, and a margin in
 * Eastern Arabic numerals beside a Latin-digit price looks like two numbers.
 */
export function formatMoney(value: number, currency: string | null): string {
  const rounded = Math.round(value * 100) / 100;
  const [whole, fraction] = rounded.toFixed(2).split(".");
  const grouped = (whole ?? "0").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const trimmed = (fraction ?? "00").replace(/0+$/, "");
  const number = trimmed ? `${grouped}.${trimmed}` : grouped;
  const label = currency ? CURRENCY_LABELS[currency] ?? currency : null;
  return label ? `${number} ${label}` : number;
}

export function productMargin(fields: ProductMarginFields): ProductMargin {
  const price = amount(fields.price);
  const cost = amount(fields.costPrice);
  if (price === null) return { known: false, reason: "no-price" };
  if (price === 0) return { known: false, reason: "zero-price" };
  if (cost === null) return { known: false, reason: "no-cost" };

  const profit = price - cost;
  const ratio = profit / price;
  return {
    known: true,
    // Rounded away from zero so a small loss does not become "0%".
    percent: Math.sign(ratio) * Math.round(Math.abs(ratio) * 100),
    profitLabel: formatMoney(profit, fields.currency),
    loss: ratio < 0,
  };
}

/**
 * The margin as one line for the API and the card, or null when unknown.
 *
 * Null rather than a dash: a caller that cannot show a margin should omit the
 * row, not print «—» on every product that has no cost yet.
 */
export function productMarginLabel(fields: ProductMarginFields): string | null {
  const margin = productMargin(fields);
  if (!margin.known) return null;
  return margin.loss
    ? `خسارة ${Math.abs(margin.percent)}%`
    : `هامش ${margin.percent}%`;
}

export function productMarginPercent(fields: ProductMarginFields): number | null {
  const margin = productMargin(fields);
  return margin.known ? margin.percent : null;
}

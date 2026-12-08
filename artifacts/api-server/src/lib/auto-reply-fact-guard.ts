import { normalizeArabicDigits } from "./arabic-digits.ts";

type PriceSource = { price: string | null };

/** A conservative numeric guard, not a semantic verifier for all model claims. */
export function guardAutoReplyFacts(
  reply: string,
  input: {
    products: Array<PriceSource | null | undefined>;
    instructions: string;
  },
): string {
  const normalize = (value: string) =>
    normalizeArabicDigits(value).replace(/[,٬\s]/g, "");
  const pricePattern =
    /(?:[0-9٠-٩۰-۹][0-9٠-٩۰-۹,٬]*(?:[.٫][0-9٠-٩۰-۹]+)?\s*(?:ريال(?:اً|ا)?|ر\.ي|دولار(?:اً|ا)?|درهم(?:اً|ا)?|جنيه(?:اً|ا)?|yer|sar|usd|aed|egp|\$))|(?:(?:yer|sar|usd|aed|egp|\$)\s*[0-9٠-٩۰-۹][0-9٠-٩۰-۹,٬]*(?:[.٫][0-9٠-٩۰-۹]+)?)/giu;
  const numeric = (text: string) =>
    (normalize(text)
      .replace(/٫/g, ".")
      .match(/[0-9]+(?:\.[0-9]+)?/) ?? [])[0];
  const allowed = new Set(
    input.products.flatMap((product) => {
      if (!product?.price) return [];
      const value = Number(normalize(product.price).replace(/٫/g, "."));
      return Number.isFinite(value) ? [value] : [];
    }),
  );
  for (const match of input.instructions.matchAll(pricePattern)) {
    const value = numeric(match[0]);
    if (value !== undefined) allowed.add(Number(value));
  }
  const claimedPrices = [...reply.matchAll(pricePattern)];
  const barePrices =
    /(?:السعر|سعره|سعرها|سعر|ب(?:سعر|قيمة))\s*(?:هو|يبلغ|:)?\s*([0-9٠-٩۰-۹][0-9٠-٩۰-۹,٬]*(?:[.٫][0-9٠-٩۰-۹]+)?)/giu;
  for (const match of input.instructions.matchAll(barePrices)) {
    allowed.add(Number(normalize(match[1]).replace(/٫/g, ".")));
  }
  for (const match of reply.matchAll(barePrices)) {
    if (!allowed.has(Number(normalize(match[1]).replace(/٫/g, ".")))) {
      return "لا تتوفر لدي معلومة مؤكدة؛ يرجى التواصل مع المتجر للتحقق.";
    }
  }
  for (const match of claimedPrices) {
    const value = numeric(match[0]);
    if (value !== undefined && !allowed.has(Number(value))) {
      return "لا تتوفر لدي معلومة مؤكدة؛ يرجى التواصل مع المتجر للتحقق.";
    }
  }
  if (
    input.products.every((product) => !product) &&
    !input.instructions.trim() &&
    /(?:يتوفر|متوفر|متوفرة|لدينا|عندنا)\s+(?:لدينا\s+|عندنا\s+)?(?:غلاية|غلايه|جهاز|منتج|طقم|رف|ولاعة|ولاعه)(?=\s|[،.!؟]|$)/iu.test(
      reply,
    )
  ) {
    return "لا تتوفر لدي معلومة مؤكدة؛ يرجى التواصل مع المتجر للتحقق.";
  }
  return reply;
}

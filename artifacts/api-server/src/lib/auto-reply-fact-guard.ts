import { normalizeArabicDigits } from "./arabic-digits.ts";

type PriceSource = {
  price: string | null;
  currency?: string | null;
  availability?: "unknown" | "in_stock" | "out_of_stock" | "preorder";
};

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
  // AI text is never authority to confirm an order or promise a delivery time.
  // The deterministic order path writes those messages separately.
  if (/(?:تم\s*(?:تأكيد|تسجيل|شحن)\s*طلبك|طلبك\s*(?:مؤكد|تم\s*تأكيده)|(?:سيصل|يصل|التوصيل)\s*(?:غداً|غدا|اليوم)\s*(?:بالتأكيد|مضمون|حتماً))/iu.test(reply)) {
    return "يرجى التواصل مع المتجر للتحقق من حالة الطلب وموعد التوصيل.";
  }
  const concreteProducts = input.products.filter((product): product is PriceSource => Boolean(product));
  if (concreteProducts.length === 1 && !input.instructions.trim()) {
    const availability = concreteProducts[0].availability;
    if ((availability === "out_of_stock" || availability === "unknown" || availability === "preorder") &&
        /(?:متوفر|متوفرة|متاح|متاحة|موجود)(?:\s*(?:الآن|حاليًا|حاليا|للشراء))?/iu.test(reply) &&
        !/(?:غير\s*متوفر|غير\s*متوفرة|غير\s*متاح|غير\s*متاحة|غير\s*موجود|ليس\s*متوفر|غير\s*مؤكد)/iu.test(reply)) {
      return "لا تتوفر لدي معلومة مؤكدة؛ يرجى التواصل مع المتجر للتحقق.";
    }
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
    const currencyMatch = match[0].match(/\b(YER|SAR|USD|AED|EGP)\b|\$/iu);
    if (currencyMatch && value !== undefined && !input.instructions.trim()) {
      const currency = currencyMatch[0] === "$" ? "USD" : currencyMatch[0].toUpperCase();
      const matching = concreteProducts.filter((product) => product.price !== null &&
        Number(normalize(product.price).replace(/٫/g, ".")) === Number(value));
      if (matching.length && matching.every((product) => product.currency && product.currency !== currency)) {
        return "لا تتوفر لدي معلومة مؤكدة؛ يرجى التواصل مع المتجر للتحقق.";
      }
    }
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

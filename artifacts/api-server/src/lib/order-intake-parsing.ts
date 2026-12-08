import { normalizeArabicDigits } from "./arabic-digits.ts";

const orderIntentPattern =
  /(?:اريد|أريد|ابغى|أبغى|ابغا|أبغا|بغيت|ابي|أبي|اشتي|أشتهي|بدي|حاب|ارغب|أرغب).{0,35}(?:اطلب|أطلب|طلب|اشتري|أشتري|شراء|احجز|أحجز|حجز)|(?:اطلب|أطلب|اشتري|أشتري|بشتري|باشتري|شراء|احجز|أحجز|order|buy)/iu;
const cancelOrderPattern =
  /^(?:الغاء|إلغاء|إلغاء الطلب|الغيه|ألغيه|تراجع|cancel)$/iu;

const unitWords =
  "(?:حبة|حبه|حبات|قطعة|قطعه|قطع|وحدة|وحده|وحدات|علبة|علبه|علب|كرتون|كراتين|عبوة|عبوه|عبوات|درزن|درازن)";
const explicitQuantityPattern = new RegExp(
  `(?:الكمية(?:\\s+المطلوبة)?|كمية(?:\\s+مطلوبة)?|عدد|${unitWords})\\s*[:：]?\\s*(\\d{1,3})|(\\d{1,3})\\s*${unitWords}`,
  "iu",
);
const arabicWordQuantities: Array<[RegExp, number]> = [
  [/(?:^|\s)(?:حبتين|قطعتين|علبتين|عبوتين|وحدتين|كرتونين)(?=$|\s|[،,.!؟])/iu, 2],
  [/(?:^|\s)(?:حبة\s+واحدة|حبه\s+واحده|قطعة\s+واحدة|قطعه\s+واحده|علبة\s+واحدة|واحد|واحدة|واحده)(?=$|\s|[،,.!؟])/iu, 1],
  [/(?:^|\s)(?:اثنين|إثنين|اثنان|اثنتين|ثنتين)(?=$|\s|[،,.!؟])/iu, 2],
  [/(?:^|\s)(?:ثلاثة|ثلاثه|ثلاث)(?=$|\s|[،,.!؟])/iu, 3],
  [/(?:^|\s)(?:أربعة|اربعة|أربعه|اربعه|أربع|اربع)(?=$|\s|[،,.!؟])/iu, 4],
  [/(?:^|\s)(?:خمسة|خمسه|خمس)(?=$|\s|[،,.!؟])/iu, 5],
];

export function isMetaOrderIntent(text: string): boolean {
  return orderIntentPattern.test(text);
}

export function isMetaOrderCancellation(text: string): boolean {
  return cancelOrderPattern.test(text.trim());
}

export function parseMetaOrderQuantity(
  text: string,
  allowBareNumber = false,
): number | null {
  const normalized = normalizeArabicDigits(text).trim();
  if (!normalized) return null;

  if (allowBareNumber) {
    const bareMatch = normalized.match(/^(\d{1,3})$/);
    if (bareMatch) {
      const bareQuantity = Number(bareMatch[1]);
      return Number.isInteger(bareQuantity) &&
        bareQuantity >= 1 &&
        bareQuantity <= 999
        ? bareQuantity
        : null;
    }
  }

  const explicitMatch = normalized.match(explicitQuantityPattern);
  if (explicitMatch) {
    const quantity = Number(explicitMatch[1] ?? explicitMatch[2]);
    return Number.isInteger(quantity) && quantity >= 1 && quantity <= 999
      ? quantity
      : null;
  }

  // Dual forms ("حبتين" / "قطعتين") are unambiguous even in free-form order text;
  // bare Arabic number words ("واحد", "ثلاثة") are accepted when answering a quantity prompt.
  const dualMatch = arabicWordQuantities[0];
  if (dualMatch[0].test(normalized)) return dualMatch[1];

  if (allowBareNumber) {
    if (/^(?:حبة|حبه|قطعة|قطعه|علبة|علبه|وحدة|وحده)$/iu.test(normalized)) {
      return 1;
    }
    for (const [pattern, quantity] of arabicWordQuantities.slice(1)) {
      if (pattern.test(normalized)) return quantity;
    }
  }

  return null;
}

export function parseMetaOrderPhone(text: string): string | null {
  const normalized = normalizeArabicDigits(text);
  const labeled = normalized
    .match(
      /(?:رقم\s*(?:الهاتف|الجوال|التواصل|الواتس(?:اب)?|التلفون|التليفون)?|الهاتف|الجوال|الواتس(?:اب)?|واتساب|تلفون|تليفون|الرقم|phone)\s*[:：=-]?\s*([+]?\d[\d\s().-]{5,23}\d)/iu,
    )?.[1]
    ?.trim();
  const candidate =
    labeled ?? normalized.match(/[+]?\d[\d\s().-]{5,23}\d/u)?.[0]?.trim() ?? null;
  if (!candidate) return null;
  const digits = candidate.replace(/\D/gu, "");
  return digits.length >= 7 && digits.length <= 15
    ? `${candidate.startsWith("+") ? "+" : ""}${digits}`
    : null;
}

/** A standalone phone may arrive before the requested field in a message burst. */
export function parseStandaloneOrderPhone(text: string): string | null {
  const normalized = normalizeArabicDigits(text).trim();
  if (!/^[+]?\d[\d\s().-]*\d$/u.test(normalized)) return null;
  return parseMetaOrderPhone(normalized);
}

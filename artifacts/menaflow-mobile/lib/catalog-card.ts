/** What Instagram accepts in a caption; Facebook allows far more. */
export const INSTAGRAM_CAPTION_LIMIT = 2200;

const fieldLabels = {
  name: "الاسم",
  description: "الوصف",
  price: "السعر",
  currency: "العملة",
  availability: "التوفر",
  media: "الصورة أو الفيديو",
} as const;

export type CatalogCompletionField = keyof typeof fieldLabels;

export function catalogCardCompletion(fields: readonly string[] = []) {
  const known = [...new Set(fields)].filter((field): field is CatalogCompletionField =>
    Object.hasOwn(fieldLabels, field),
  );
  return {
    firstField: known[0] ?? null,
    labels: known.slice(0, 2).map((field) => fieldLabels[field]),
    remaining: Math.max(0, known.length - 2),
  };
}

/**
 * What a publication job's `error` says to the merchant.
 *
 * The queue writes codes there, not sentences: `PRODUCT_POST_TEXT_TOO_LONG`,
 * `META_ACCOUNT_NOT_CONNECTED`, and whatever Meta itself returned. The catalog
 * card used to print the field as it stood, so a merchant read
 * «PRODUCT_POST_TEXT_TOO_LONG» and had to guess. Codes are mapped, a sentence
 * already written in Arabic is passed through untouched, and an unknown code is
 * shown as it is — silence would be worse than a code.
 */
const publicationJobErrorLabels: Record<string, string> = {
  PRODUCT_NOT_AVAILABLE:
    "المنتج لم يعد معتمداً أو متاحاً للنشر. راجعه ثم أعد المحاولة.",
  PRODUCT_FIELDS_INCOMPLETE:
    "بيانات المنتج ناقصة (الاسم أو الوصف أو السعر أو الوسائط). أكملها ثم أعد المحاولة.",
  META_ACCOUNT_NOT_CONNECTED:
    "الحساب الذي اختير لهذه العملية لم يعد مرتبطاً. أعد ربطه ثم حاول مجدداً.",
  INSTAGRAM_MEDIA_REQUIRED: "إنستغرام يحتاج صورة أو فيديو لهذا المنتج.",
  PRODUCT_POST_CONTENT_REQUIRED:
    "لا يوجد نص منشور لهذا المنتج. اكتبه أو استعد النص التلقائي.",
  PRODUCT_POST_TEXT_REQUIRED:
    "نص المنشور فارغ. اكتبه في نافذة النشر أو استعد النص التلقائي.",
  PRODUCT_POST_TEXT_TOO_LONG: `نص المنشور أطول مما يقبله إنستغرام (${INSTAGRAM_CAPTION_LIMIT} حرفاً). اختصره ثم أعد المحاولة.`,
  PRODUCT_POST_TEXT_PRICE_MISMATCH:
    "النص يذكر سعراً لا يطابق سعر المنتج الحالي. صحّح السعر في النص ثم أعد المحاولة.",
  PRODUCT_POST_TEXT_AVAILABILITY_MISMATCH:
    "النص يذكر توفراً لا يطابق حالة المنتج. صحّح النص ثم أعد المحاولة.",
  PUBLISH_RESULT_UNCERTAIN:
    "لم نتأكد من نتيجة المحاولة. راجع حساب المنصة قبل إعادة المحاولة لتفادي منشور مكرر.",
};

export function publicationJobErrorLabel(reason: unknown): string | null {
  if (typeof reason !== "string") return null;
  const text = reason.trim();
  if (!text) return null;
  const known = publicationJobErrorLabels[text];
  if (known) return known;
  return text;
}

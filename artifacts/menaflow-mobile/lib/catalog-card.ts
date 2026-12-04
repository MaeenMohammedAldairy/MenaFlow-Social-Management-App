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

/**
 * How many posts the merchant's plan still allows, against what this dialog is
 * about to ask for.
 *
 * The server refuses the whole request at 409 when the quota cannot cover the
 * matrix, and the merchant only learns that after choosing nine products and two
 * accounts. The same arithmetic is done here so the refusal is visible before
 * the tap. `null` means «do not know» — no subscription yet, or a plan the
 * overview does not describe — and the dialog then says nothing rather than
 * guessing: the server is still the one that decides.
 */
export type PublicationQuotaState = {
  limit: number;
  remaining: number;
  requested: number;
  exceeds: boolean;
};

export function publicationQuota(
  overview:
    | {
        planId: string;
        usage: { postsCreated: number };
        plans: ReadonlyArray<{ id: string; limits: { postsCreated: number } }>;
      }
    | null
    | undefined,
  requested: number,
): PublicationQuotaState | null {
  const plan = overview?.plans.find((candidate) => candidate.id === overview.planId);
  if (!overview || !plan) return null;
  const limit = plan.limits.postsCreated;
  const remaining = Math.max(0, limit - overview.usage.postsCreated);
  const want = Number.isFinite(requested) ? Math.max(0, Math.floor(requested)) : 0;
  return { limit, remaining, requested: want, exceeds: want > remaining };
}

/**
 * What stands between one product and its publish, as a single badge.
 *
 * Media before length: a missing photo stops Instagram outright, while a long
 * text is a paragraph the merchant can cut. `ready` is returned when nothing in
 * this dialog can block it — the server still runs its own preflight.
 */
export type ProductReviewIssue = "needs_media" | "text_too_long" | "ready";

export function reviewProductIssue(
  product: { mediaUrls: readonly string[] },
  options: {
    instagramSelected: boolean;
    text: string;
    captionLimit?: number;
  },
): ProductReviewIssue {
  if (options.instagramSelected && product.mediaUrls.length === 0) {
    return "needs_media";
  }
  const limit = options.captionLimit ?? INSTAGRAM_CAPTION_LIMIT;
  if (options.instagramSelected && options.text.trim().length > limit) {
    return "text_too_long";
  }
  return "ready";
}

/**
 * The previous publications of one product that land on a destination the
 * merchant has selected right now — the only ones that make the next publish a
 * duplicate.
 *
 * The dialog used to say «سبق نشر 2 من المنتجات»: a number that names neither
 * the account nor the day, so a merchant could not tell a repost from a typo.
 * `latest` is the most recent of them, already ordered.
 */
export type PreviousPublication = {
  count: number;
  latest: {
    channel: string;
    accountId: string;
    permalink: string | null;
    at: string;
  } | null;
};

export function previousPublications(
  product: {
    publicationHistory?:
      | ReadonlyArray<{
          channel: string;
          accountId: string;
          permalink: string | null;
          createdAt: string;
          completedAt: string | null;
        }>
      | null;
  },
  targets: ReadonlyArray<{ channel: string; accountId: string }>,
): PreviousPublication {
  const matching = (product.publicationHistory ?? []).filter((publication) =>
    targets.some(
      (target) =>
        target.channel === publication.channel &&
        target.accountId === publication.accountId,
    ),
  );
  if (matching.length === 0) return { count: 0, latest: null };
  const sorted = [...matching].sort((left, right) => {
    const leftAt = Date.parse(left.completedAt ?? left.createdAt) || 0;
    const rightAt = Date.parse(right.completedAt ?? right.createdAt) || 0;
    return rightAt - leftAt;
  });
  const newest = sorted[0]!;
  return {
    count: sorted.length,
    latest: {
      channel: newest.channel,
      accountId: newest.accountId,
      permalink: newest.permalink,
      at: newest.completedAt ?? newest.createdAt,
    },
  };
}

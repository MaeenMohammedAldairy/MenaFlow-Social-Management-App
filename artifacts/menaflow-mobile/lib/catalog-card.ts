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
/**
 * The outcome the job cannot report: the request left, the answer did not come
 * back. Retrying blindly is how a merchant publishes twice.
 */
const PUBLICATION_UNKNOWN_RESULT =
  "لم نتأكد من نتيجة المحاولة. راجع حساب المنصة قبل إعادة المحاولة لتفادي منشور مكرر.";

/**
 * The reasons the queue writes into `last_error`, in the merchant's words.
 *
 * The map used to cover ten codes; the publisher can emit forty-one. A carousel
 * refused for `INSTAGRAM_CAROUSEL_REQUIRES_2_TO_10_ITEMS` reached the screen as
 * that string. Each sentence ends with what to do, because a reason without an
 * action is a mystery, not an explanation.
 */
const publicationJobErrorLabels: Record<string, string> = {
  PRODUCT_PUBLICATION_DUPLICATE_IN_FLIGHT:
    "توجد عملية أخرى للمنتج والحساب نفسيهما. راجع نتيجة العملية الأخرى قبل إنشاء طلب جديد لتجنب تكرار النشر.",
  "SUBSCRIPTION_LIMIT_REACHED:posts":
    "توقّف النشر مؤقتًا لنفاد حصة المنشورات. ستُستأنف المهمة تلقائيًا بعد تجدد الحصة.",
  PRODUCT_NOT_AVAILABLE:
    "المنتج لم يعد معتمداً أو متاحاً للنشر. راجعه ثم أعد المحاولة.",
  WHATSAPP_BUNDLE_REVIEW_REQUIRED:
    "تعارض في رسائل المصدر. راجع صور المنتج والسعر ثم أعد اعتماد المنتج قبل النشر.",
  PRODUCT_FIELDS_INCOMPLETE:
    "بيانات المنتج ناقصة (الاسم أو الوصف أو السعر أو الوسائط). أكملها ثم أعد المحاولة.",
  PRODUCT_MEDIA_UNAVAILABLE:
    "وسائط المنتج غير متاحة أو لم تُرفع. أعد رفع الصورة ثم حاول مجدداً.",
  PRODUCT_EXTERNAL_MEDIA_NOT_SUPPORTED:
    "إنستغرام لا ينشر وسائط من رابط خارجي. ارفع الوسائط إلى المنتج أولاً.",
  PRODUCT_POST_SOURCE_UNAVAILABLE:
    "لا يوجد منشور مصدر صالح لهذا المنتج. أعد توليد النص أو اكتبه يدوياً.",
  PRODUCT_POST_PREPARATION_FAILED:
    "تعذر تجهيز نص المنشور. أعد المحاولة، وإن تكرر أعد توليد النص.",
  META_ACCOUNT_NOT_CONNECTED:
    "الحساب الذي اختير لهذه العملية لم يعد مرتبطاً. أعد ربطه ثم حاول مجدداً.",
  INSTAGRAM_ACCOUNT_NOT_CONNECTED:
    "حساب إنستغرام غير مرتبط. أعد ربطه ثم حاول مجدداً.",
  META_ACCESS_TOKEN_EXPIRED:
    "انتهت صلاحية ربط ميتا. أعد ربط الحساب ثم حاول مجدداً.",
  META_GRAPH_NETWORK_FAILED:
    "تعذر الوصول إلى ميتا. تحقق من الشبكة ثم أعد المحاولة.",
  META_REQUEST_FAILED:
    "لم يكتمل الطلب إلى ميتا. تحقق من الشبكة ثم أعد المحاولة.",
  META_PUBLISH_FAILED:
    "فشل النشر لدى ميتا دون سبب واضح. أعد المحاولة، وإن تكرر راجع الحساب.",
  PRODUCT_PUBLISH_FAILED:
    "فشل النشر دون سبب واضح. أعد المحاولة، وإن تكرر راجع الحساب.",
  UNKNOWN_ERROR:
    "فشل النشر دون سبب واضح. أعد المحاولة، وإن تكرر راجع الحساب.",
  INSTAGRAM_MEDIA_REQUIRED: "إنستغرام يحتاج صورة أو فيديو لهذا المنتج.",
  INSTAGRAM_CAROUSEL_REQUIRES_2_TO_10_ITEMS:
    "ألبوم إنستغرام يقبل من عنصرين إلى عشرة. عدّل عدد الوسائط.",
  INSTAGRAM_MEDIA_TYPE_UNSUPPORTED:
    "نوع الوسائط غير مدعوم في إنستغرام. استخدم JPG أو MP4.",
  INSTAGRAM_IMAGE_JPEG_REQUIRED:
    "إنستغرام يقبل صور JPEG هنا. حوّل الصورة ثم أعد المحاولة.",
  INSTAGRAM_VIDEO_MP4_REQUIRED:
    "إنستغرام يقبل فيديو MP4 فقط. حوّل الفيديو ثم أعد المحاولة.",
  FACEBOOK_NO_SUPPORTED_MEDIA:
    "فيسبوك لم يقبل وسائط المنتج. استخدم صورة JPG أو فيديو MP4.",
  INSTAGRAM_MEDIA_PROCESSING_TIMEOUT:
    "تأخر تجهيز الوسائط لدى إنستغرام. أعد المحاولة بعد قليل.",
  INSTAGRAM_CAROUSEL_ITEM_PROCESSING_FAILED:
    "تعذر تجهيز أحد عناصر الألبوم لدى إنستغرام. أعد المحاولة، وإن تكرر استبدل تلك الصورة.",
  MEDIA_FILE_MISSING:
    "ملف الوسائط لم يعد موجوداً. أعد رفعه ثم حاول مجدداً.",
  INVALID_MEDIA_STORAGE_PATH:
    "مسار الوسائط غير صالح. أعد رفع الصورة ثم حاول مجدداً.",
  INVALID_PRODUCT_MEDIA_PATH:
    "مسار وسائط المنتج غير صالح. أعد رفع الصورة ثم حاول مجدداً.",
  MEDIA_VALIDATION_FAILED:
    "لم تُجتز الوسائط فحص الصلاحية. استخدم صورة JPG أو فيديو MP4.",
  PRODUCT_POST_CONTENT_REQUIRED:
    "لا يوجد نص منشور لهذا المنتج. اكتبه أو استعد النص التلقائي.",
  PRODUCT_POST_TEXT_REQUIRED:
    "نص المنشور فارغ. اكتبه في نافذة النشر أو استعد النص التلقائي.",
  PRODUCT_POST_TEXT_TOO_LONG: `نص المنشور أطول مما يقبله إنستغرام (${INSTAGRAM_CAPTION_LIMIT} حرفاً). اختصره ثم أعد المحاولة.`,
  PRODUCT_POST_TEXT_PRICE_MISMATCH:
    "النص يذكر سعراً لا يطابق سعر المنتج الحالي. صحّح السعر في النص ثم أعد المحاولة.",
  PRODUCT_POST_TEXT_AVAILABILITY_MISMATCH:
    "النص يذكر توفراً لا يطابق حالة المنتج. صحّح النص ثم أعد المحاولة.",
  FACEBOOK_POST_NOT_FOUND_AFTER_VERIFICATION:
    "لم يُعثر على المنشور أثناء التحقق. يمكنك إعادة المحاولة بعد مراجعة الصفحة.",
  PUBLISH_RESULT_UNCERTAIN: PUBLICATION_UNKNOWN_RESULT,
  PUBLISH_RESULT_PENDING:
    "النشر ما زال قيد المعالجة لدى المنصة. لا تعد المحاولة قبل ظهور النتيجة.",
  ...Object.fromEntries(
    [
      "PREVIOUS_RESULT_UNCERTAIN",
      "META_PUBLISH_RESULT_MISSING",
      "META_GRAPH_RESPONSE_MISSING",
      "META_RESPONSE_MISSING_POST_ID",
      "META_RESPONSE_MISSING_CONTAINER_ID",
      "META_RESPONSE_MISSING_ALBUM_PHOTO_ID",
      "META_RESPONSE_MISSING_CAROUSEL_ITEM_ID",
      "META_RESPONSE_MISSING_FEED_DATA",
    ].map((code) => [code, PUBLICATION_UNKNOWN_RESULT]),
  ),
};

/**
 * The five states a publication job can be in, in the merchant's words.
 *
 * Lived in the status panel; the dialog needs the same words while the batch
 * runs, and a second copy is how «failed» becomes «فشل» on one screen and
 * «تعذر» on another.
 */
const publicationJobStatusLabels: Record<string, string> = {
  queued: "في انتظار النشر",
  processing: "جارٍ تجهيز المحتوى أو النشر",
  published: "تم النشر بنجاح",
  failed: "فشل النشر",
  action_required: "يحتاج إلى إجراء",
};

export function publicationJobStatusLabel(status: unknown, error?: unknown): string {
  if (status === "queued" && error === "SUBSCRIPTION_LIMIT_REACHED:posts") {
    return "متوقف حتى تجدد الحصة";
  }
  return typeof status === "string"
    ? (publicationJobStatusLabels[status] ?? "حالة غير معروفة")
    : "حالة غير معروفة";
}

/** `INSTAGRAM_MEDIA_REQUIRED`, not `Application does not have permission`. */
const PUBLICATION_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

export function publicationJobErrorLabel(reason: unknown, channel?: string, outcomeUncertain = false): string | null {
  if (typeof reason !== "string") return null;
  const text = reason.trim();
  if (!text) return null;
  if (outcomeUncertain && channel === "facebook") return PUBLICATION_UNKNOWN_RESULT;
  if (channel === "instagram" && /^(?:PUBLISH_RESULT_UNCERTAIN|PREVIOUS_RESULT_UNCERTAIN|PUBLISH_RESULT_PENDING|PUBLISH_INTERRUPTED|META_GRAPH_NETWORK_FAILED)(?::|$)/.test(text)) {
    return "لا يتوفر تحقق آلي لإنستغرام هنا. راجع الحساب يدويًا؛ لا تُعِد النشر حتى تتأكد من النتيجة لتجنب التكرار.";
  }
  if (text.toLowerCase().includes("aspect ratio is not supported")) {
    return "رفض إنستغرام أبعاد أحد ملفات الوسائط. راجع الصور أو الفيديو، ثم أعد المحاولة بأبعاد متوافقة.";
  }
  if (text === "SUPABASE_STORAGE_READ_HTTP_503") {
    return "تخزين الوسائط غير متاح مؤقتًا. انتظر قليلًا ثم أعد المحاولة.";
  }
  const known = publicationJobErrorLabels[text];
  if (known) return known;
  // A code we do not know is still a code: it goes inside a sentence so the row
  // stays Arabic, and it stays visible for whoever reads the logs.
  if (PUBLICATION_CODE.test(text)) {
    return `تعذر النشر (${text}). أعد المحاولة، وإن تكرر فتحقق من الحساب وبيانات المنتج.`;
  }
  // Meta's own words, or a sentence the queue wrote: shown as they are.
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
export type ProductReviewIssue =
  | "needs_media"
  | "missing_fields"
  | "text_too_long"
  | "ready";

/**
 * What stops one product, judged by the server's own blocker list rather than by
 * the client's guess.
 *
 * The dialog used to test `mediaUrls.length === 0` and only when Instagram was
 * selected. The queue, however, refuses any product missing `name`, `price`,
 * `currency`, `availability` or `media` **on every channel**: a product with no
 * photo and only a Facebook page was badged «جاهز» and then failed a second
 * later with «بيانات المنتج ناقصة». The rules live in `productPublicationBlockers`
 * on the server and reach the client as `publicationBlockers`, so this only reads
 * them.
 *
 * The caption limit stays client-side and Instagram-only: it is a formatting rule
 * the dialog can see, and Facebook accepts far more text.
 */
export function reviewProductIssue(
  product: {
    mediaUrls: readonly string[];
    /** From the API: the fields whose absence stops publication. */
    publicationBlockers: readonly string[];
  },
  options: {
    instagramSelected: boolean;
    text: string;
    captionLimit?: number;
  },
): ProductReviewIssue {
  if (product.publicationBlockers.includes("media")) return "needs_media";
  if (product.publicationBlockers.length > 0) return "missing_fields";
  const limit = options.captionLimit ?? INSTAGRAM_CAPTION_LIMIT;
  if (options.instagramSelected && options.text.trim().length > limit) {
    return "text_too_long";
  }
  return "ready";
}

/**
 * The first product the queue would refuse for missing data, plus how many share
 * its fate — the sentence a confirmation screen owes before the tap.
 */
export type PublicationBlockerNotice = {
  name: string;
  messages: string[];
  others: number;
};

export function publicationBlockerNotice(
  products: ReadonlyArray<{
    name: string;
    publicationBlocked: boolean;
    publicationBlockerMessages?: readonly string[];
  }>,
): PublicationBlockerNotice | null {
  const blocked = products.filter(
    (product) =>
      product.publicationBlocked ||
      (product.publicationBlockerMessages?.length ?? 0) > 0,
  );
  const first = blocked[0];
  if (!first) return null;
  return {
    name: first.name,
    messages: [...(first.publicationBlockerMessages ?? [])],
    others: blocked.length - 1,
  };
}

/**
 * The previous publications of one product that land on a destination the
 * merchant has selected right now — the only ones that make the next publish a
 * duplicate.
 *
 * The dialog used to say «سبق نشر 2 من المنتجات»: a number that names neither
 * the account nor the day, so a merchant could not tell a repost from a typo.
 * `channels` and `latest` are what the sentence needs, already computed here so
 * the copy stays a formatting decision.
 */
export type PreviousPublication = {
  count: number;
  /** Distinct channels among them: «على فيسبوك وإنستغرام», never a bare number. */
  channels: string[];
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
  if (matching.length === 0) return { count: 0, channels: [], latest: null };
  const sorted = [...matching].sort((left, right) => {
    const leftAt = Date.parse(left.completedAt ?? left.createdAt) || 0;
    const rightAt = Date.parse(right.completedAt ?? right.createdAt) || 0;
    return rightAt - leftAt;
  });
  const newest = sorted[0]!;
  return {
    count: sorted.length,
    channels: [...new Set(sorted.map((publication) => publication.channel))],
    latest: {
      channel: newest.channel,
      accountId: newest.accountId,
      permalink: newest.permalink,
      at: newest.completedAt ?? newest.createdAt,
    },
  };
}

/**
 * Where a batch of publication jobs actually stands.
 *
 * The panel used to print «نُشر 6 · قيد التنفيذ 0 · يحتاج متابعة 0» for a
 * finished batch: correct, and unreadable, because zero-in-progress is the only
 * part that answers «هل انتهى؟». The state is derived here so the component only
 * chooses words.
 *
 * `settled` counts the jobs that reached a final status — published, failed, or
 * waiting for the merchant — because during a run the remaining ones are the
 * only number that is still moving.
 */
export type PublicationProgress = {
  state: "empty" | "running" | "complete" | "incomplete";
  total: number;
  settled: number;
  successful: number;
  /** Failed plus action-required: work the queue will not finish on its own. */
  unattended: number;
  /** Jobs that must be fixed by the merchant; retrying cannot help them. */
  needsAction: number;
};

export function publicationProgress(summary: {
  total: number;
  successful: number;
  failed: number;
  inProgress: number;
  needsAction: number;
}): PublicationProgress {
  const total = Math.max(0, summary.total);
  const successful = Math.max(0, summary.successful);
  const unattended = Math.max(0, summary.failed) + Math.max(0, summary.needsAction);
  const settled = successful + unattended;
  const state: PublicationProgress["state"] =
    total === 0
      ? "empty"
      : summary.inProgress > 0
        ? "running"
        : unattended === 0
          ? "complete"
          : "incomplete";
  return {
    state,
    total,
    settled,
    successful,
    unattended,
    needsAction: Math.max(0, summary.needsAction),
  };
}

/** A day is long enough to answer «هل نُشرت دفعة الليلة؟», short enough not to nag. */
export const LAST_PUBLICATION_MAX_AGE_MS = 45 * 24 * 60 * 60 * 1000;

/**
 * The batch the merchant published last, read back from storage on the next
 * launch.
 *
 * The request key was component state, so closing the app erased the outcome of
 * a batch that may have been in flight: the queue kept working, and the only
 * trace left was a line in each product's history — if he thought to look. The
 * key is a string; remembering it costs one row in storage.
 *
 * Anything unreadable, older than 45 days, or dated in the future (a changed
 * device clock) is dropped rather than shown as «آخر دفعة» — a wrong guess here
 * would point the panel at someone else's jobs.
 */
export function parseLastPublication(
  raw: string | null,
  now: number,
): { requestKey: string } | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as { requestKey?: unknown; at?: unknown };
  if (typeof record.requestKey !== "string" || !record.requestKey.trim()) {
    return null;
  }
  if (typeof record.at !== "string") return null;
  const at = Date.parse(record.at);
  if (!Number.isFinite(at)) return null;
  const age = now - at;
  // Five minutes of tolerance for a device clock that drifts while offline.
  if (age > LAST_PUBLICATION_MAX_AGE_MS || age < -5 * 60 * 1000) return null;
  return { requestKey: record.requestKey.trim() };
}

/** Quota-paused batches can wait weeks; do not poll them every two seconds. */
export function publicationPollInterval(data: { jobs: readonly { status: string; error?: string | null }[]; summary: { inProgress: number } } | undefined): number | false {
  if (!data?.summary.inProgress) return false;
  const active = data.jobs.filter((job) => job.status === "queued" || job.status === "processing");
  return active.length > 0 && active.every((job) => job.status === "queued" && job.error === "SUBSCRIPTION_LIMIT_REACHED:posts") ? 60_000 : 2_000;
}

/** Only Facebook jobs with a plausible uncertain send can be checked via Meta. */
export function canVerifyProductFacebookPublication(job: {
  channel: string;
  status: string;
  postId?: string | null;
  error?: string | null;
}): boolean {
  if (job.channel !== "facebook" || !job.postId || !["failed", "action_required"].includes(job.status) || !job.error) return false;
  return /^(?:PUBLISH_RESULT_UNCERTAIN|PUBLISH_RESULT_PENDING|PUBLISH_INTERRUPTED|PREVIOUS_RESULT_UNCERTAIN|META_PUBLISH_RESULT_MISSING|META_GRAPH_RESPONSE_MISSING|META_RESPONSE_MISSING_POST_ID|META_RESPONSE_MISSING_ALBUM_PHOTO_ID|META_GRAPH_NETWORK_FAILED)(?::|$)/.test(job.error);
}

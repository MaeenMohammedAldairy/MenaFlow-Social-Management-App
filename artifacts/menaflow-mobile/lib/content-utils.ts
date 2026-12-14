import type { Channel, Post, PostStatus } from "@/context/StudioContext";

export type StatusTone = "amber" | "green" | "muted" | "blue" | "red";

export type StatusInfo = {
  label: string;
  tone: StatusTone;
  /** One line explaining what this state means for the post. */
  headline: string;
  /** The single most useful next step for the owner. */
  nextStep: string;
  /** Whether the card should visually demand attention. */
  needsAttention: boolean;
};

/**
 * `approved` is honest only when something will actually publish the post.
 * With auto-publish off it is just "held until you act", and the old label
 * ("معتمد تلقائيًا") promised an automation that does not exist.
 */
export function statusInfo(
  status: PostStatus,
  options: { autoPublish?: boolean } = {},
): StatusInfo {
  switch (status) {
    case "draft":
      return {
        label: "مسودة",
        tone: "muted",
        headline: "لم تُرسل للمراجعة بعد",
        nextStep: "أكمل النص والوسائط ثم أرسلها للمراجعة",
        needsAttention: false,
      };
    case "review":
      return {
        label: "بانتظار المراجعة",
        tone: "amber",
        headline: "جاهزة للفحص قبل النشر",
        nextStep: "راجع المعاينة ثم اعتمد أو انشر",
        needsAttention: true,
      };
    case "approved":
      return options.autoPublish
        ? {
            label: "معتمد · نشر تلقائي",
            tone: "green",
            headline: "سيُنشر تلقائيًا في موعده",
            nextStep: "لا يلزم إجراء — أو انشره الآن",
            needsAttention: false,
          }
        : {
            label: "معتمد — بانتظار النشر",
            tone: "amber",
            headline: "لن يُنشر وحده: النشر التلقائي متوقف",
            nextStep: "انشره الآن، أو فعّل النشر التلقائي من إعداداته",
            needsAttention: true,
          };
    case "scheduled":
      return {
        label: "مجدول",
        tone: "blue",
        headline: "سيُنشر في موعده المحدد",
        nextStep: "يمكنك نشره الآن أو تعديل الموعد",
        needsAttention: false,
      };
    case "publishing":
      return {
        label: "جارٍ النشر…",
        tone: "blue",
        headline: "يُرسل الآن إلى المنصات",
        nextStep: "انتظر اكتمال النشر",
        needsAttention: false,
      };
    case "published":
      return {
        label: "تم النشر",
        tone: "green",
        headline: "منشور على المنصات",
        nextStep: "راجع الأداء أو أنشئ منشورًا جديدًا",
        needsAttention: false,
      };
    case "failed":
      return {
        label: "فشل النشر",
        tone: "red",
        headline: "لم يصل إلى كل المنصات",
        nextStep: "راجع السبب ثم أعد المحاولة",
        needsAttention: true,
      };
  }
}

export function postReadiness(post: Post): {
  hasText: boolean;
  hasMedia: boolean;
} {
  const hasText =
    post.sourceType === "whatsapp"
      ? Boolean(post.body.trim())
      : Boolean(post.body.trim() || post.title.trim());
  const hasMedia = Boolean(post.mediaUrls?.length);
  return { hasText, hasMedia };
}

// Titles the sync pipeline invents when a message has no headline of its own.
const GENERIC_POST_TITLES = [
  "محتوى يحتاج إلى مراجعة",
  "محتوى من واتساب",
  "منشور بدون عنوان",
];

export function hasPostTitle(post: Post): boolean {
  const title = post.title.trim();
  return Boolean(title) && !GENERIC_POST_TITLES.includes(title);
}

/** The line a card (or a decision row) should show as this post's name. */
export function displayPostTitle(post: Post): string {
  if (hasPostTitle(post)) return post.title.trim();
  return (
    (post.body || post.sourceText || "")
      .trim()
      .split(/\r?\n/)
      .find(Boolean)
      ?.replace(/^[*#\s]+/, "")
      .slice(0, 72) ||
    (post.sourceType === "whatsapp" ? "منشور واتساب" : "منشور بدون عنوان")
  );
}

/** True when the post has everything the server's readiness check requires. */
export function isPostReadyToApprove(post: Post): boolean {
  const { hasText, hasMedia } = postReadiness(post);
  return hasText && hasMedia;
}

export function platformLabel(channel: Channel): string {
  switch (channel) {
    case "instagram":
      return "إنستغرام";
    case "facebook":
      return "فيسبوك";
    default:
      return "واتساب";
  }
}

export function publishReasonLabel(reason: unknown): string | null {
  if (typeof reason !== "string") return null;
  const normalizedReason = reason.trim().toLowerCase();
  if (normalizedReason.includes("aspect ratio is not supported")) {
    return "رفض إنستغرام أبعاد أحد ملفات الوسائط. راجع الصور أو الفيديو، ثم أعد المحاولة بأبعاد متوافقة.";
  }
  if (reason === "SUPABASE_STORAGE_READ_HTTP_503") {
    return "تخزين الوسائط غير متاح مؤقتًا. انتظر قليلًا ثم أعد المحاولة.";
  }
  if (
    normalizedReason.includes(
      "only photo or video can be accepted as media type",
    )
  ) {
    return "إنستغرام يقبل الصور والفيديو فقط. احذف الملف غير المدعوم ثم أعد المحاولة.";
  }
  if (reason === "INSTAGRAM_MEDIA_REQUIRED") {
    return "إنستغرام يتطلب صورة أو فيديو واحداً على الأقل.";
  }
  if (reason === "INSTAGRAM_MEDIA_TYPE_UNSUPPORTED") {
    return "نوع أحد الملفات غير مدعوم على إنستغرام. استخدم صورة أو فيديو متوافقاً.";
  }
  if (reason === "INSTAGRAM_IMAGE_JPEG_REQUIRED") {
    return "إنستغرام يتطلب صور JPEG. حوّل الصورة ثم أعد المحاولة.";
  }
  if (reason === "INSTAGRAM_CAROUSEL_REQUIRES_2_TO_10_ITEMS") {
    return "ألبوم إنستغرام يحتاج من صورتين إلى 10 صور أو فيديوهات.";
  }
  if (reason === "INSTAGRAM_MEDIA_PROCESSING_TIMEOUT") {
    return "تأخر إنستغرام في معالجة الوسائط. انتظر قليلاً ثم أعد المحاولة.";
  }
  if (reason === "POST_TEXT_REQUIRED") {
    return "أضف نصاً للمنشور قبل اعتماده أو نشره.";
  }
  if (
    reason === "POST_TEXT_TOO_LONG_FOR_INSTAGRAM" ||
    reason === "INSTAGRAM_CAPTION_TOO_LONG"
  ) {
    return "نص المنشور يتجاوز حد إنستغرام (2200 حرف). اختصر النص أو أزل إنستغرام من القنوات المختارة.";
  }
  if (reason === "POST_NOT_APPROVED") {
    return "اعتمد المنشور أولاً قبل نشره.";
  }
  if (reason === "PUBLISHED_CONTENT_IMMUTABLE") {
    return "لا يمكن تعديل محتوى منشور سبق نشره؛ أنشئ منشوراً جديداً بالنص المعدّل.";
  }
  if (reason === "POST_CONTENT_LOCKED") {
    return "المنشور قيد النشر أو سبق نشره؛ لا يمكن تعديل محتواه أو قنواته الآن.";
  }
  if (reason === "SUBSCRIPTION_LIMIT_REACHED:posts") {
    return "وصلت إلى حد المنشورات الشهري في خطتك. انتظر بداية دورة الاستخدام القادمة.";
  }
  if (reason.startsWith("SUBSCRIPTION_LIMIT_REACHED:")) {
    return "وصلت إلى الحد الشهري المتاح في خطتك. انتظر تجديد دورة الاستخدام.";
  }
  if (reason === "META_ACCOUNT_NOT_CONNECTED") {
    return "اربط حساب فيسبوك أو إنستغرام من صفحة الحسابات قبل النشر.";
  }
  if (reason === "META_ACCESS_TOKEN_EXPIRED") {
    return "انتهت صلاحية ربط حساب Meta. أعد ربط الحساب من صفحة الحسابات ثم أعد المحاولة.";
  }
  if (reason === "META_PERMISSIONS_UNVERIFIED") {
    return "لم يتم التحقق من صلاحيات حساب Meta بعد. أعد ربط الحساب ووافق على أذونات النشر.";
  }
  if (reason.startsWith("META_PUBLISH_PERMISSION_MISSING:")) {
    return "حساب Meta يفتقد إذن النشر المطلوب. أعد ربط الحساب ووافق على جميع أذونات النشر المطلوبة للصفحة أو إنستغرام.";
  }
  if (
    reason === "PUBLISH_RESULT_UNCERTAIN" ||
    reason === "PRODUCT_PUBLICATION_OUTCOME_UNCERTAIN"
  ) {
    return "تعذّر تأكيد ما إذا كان المنشور قد نُشر على المنصة. تحقّق من الحساب قبل إعادة المحاولة حتى لا يتكرر المنشور.";
  }
  if (reason === "POST_MEDIA_REQUIRED") {
    return "أضف وسيطاً واحداً على الأقل قبل اعتماده أو نشره.";
  }
  if (reason === "POST_MEDIA_UNAVAILABLE") {
    return "هناك وسيط غير محفوظ أو غير متاح في مساحة العمل.";
  }
  if (reason === "POST_MEDIA_INCOMPLETE") {
    return "لم يكتمل تحميل وسائط المصدر أو لا يطابق العدد المتوقع.";
  }
  if (reason === "WHATSAPP_ORIGINAL_CONTENT_REQUIRES_REVIEW") {
    return "راجع النص والوسائط قبل اعتماد المنشور للنشر.";
  }
  if (reason.startsWith("META_GRAPH_NETWORK_FAILED:")) {
    const stage = reason.split(":")[1];
    const stageLabel =
      stage === "media_creation"
        ? "إنشاء حاوية الوسائط"
        : stage === "container_status"
          ? "فحص جاهزية الوسائط"
          : stage === "media_publish"
            ? "إرسال المنشور النهائي"
            : "التواصل مع Meta";
    const followUp =
      stage === "media_publish"
        ? "تحقّق من حساب إنستغرام قبل إعادة المحاولة لتجنب نشر نسخة مكررة."
        : "تحقّق من اتصال الخادم بالإنترنت ثم أعد المحاولة.";
    return `انقطع الاتصال بخدمة Meta أثناء ${stageLabel}. ${followUp}`;
  }
  const omittedFacebookMedia = reason.match(
    /^FACEBOOK_UNSUPPORTED_MEDIA_OMITTED:(\d+)$/,
  );
  if (omittedFacebookMedia) {
    return `نُشر ألبوم الصور على فيسبوك، لكن لم تُرفق ${omittedFacebookMedia[1]} وسائط غير مدعومة. يدعم ألبوم فيسبوك صور JPEG أو PNG فقط.`;
  }
  if (reason === "FACEBOOK_NO_SUPPORTED_MEDIA") {
    return "لا توجد وسائط متوافقة للنشر على فيسبوك. استخدم صور JPEG أو PNG أو فيديو MP4 واحدًا.";
  }
  if (reason === "PREVIOUS_RESULT_UNCERTAIN") {
    return "تعذّر التأكد من نتيجة المحاولة السابقة. لم نكرر النشر لتجنب منشور مكرر.";
  }
  if (reason === "FACEBOOK_RESULT_CANNOT_BE_VERIFIED") {
    return "تعذّر التحقق من منشورات صفحة فيسبوك. لم نُعِد النشر لتجنب التكرار؛ تحقق من صلاحيات الصفحة وحاول لاحقاً.";
  }
  if (reason === "FACEBOOK_PAGES_READ_ENGAGEMENT_REQUIRED") {
    return "تعذّر التحقق لأن فيسبوك رفض إذن pages_read_engagement. أعد ربط صفحة فيسبوك ووافق على إذن قراءة تفاعل الصفحة، ثم أعد التحقق. لن تتم إعادة النشر قبل نجاح التحقق.";
  }
  if (reason === "PUBLIC_MEDIA_BASE_URL_REQUIRED") {
    return "يتطلب نشر الوسائط على إنستغرام رابط HTTPS عاماً حتى تتمكن Meta من الوصول إلى الصور والفيديوهات. اضبط MENA_PUBLIC_MEDIA_BASE_URL على عنوان الخادم العام، وليس localhost، ثم أعد النشر.";
  }
  if (reason === "PUBLIC_MEDIA_BASE_URL_INVALID") {
    return "عنوان الخادم العام لإتاحة الوسائط غير صالح. تحقّق من قيمة MENA_PUBLIC_MEDIA_BASE_URL ثم أعد النشر.";
  }
  if (reason === "PUBLIC_MEDIA_URL_MUST_USE_HTTPS") {
    return "يجب أن يستخدم عنوان الخادم العام HTTPS حتى يتمكن إنستغرام من جلب الوسائط. حدّث MENA_PUBLIC_MEDIA_BASE_URL ثم أعد النشر.";
  }
  if (/[\u0600-\u06FF]/.test(reason)) return reason;
  if (
    /permission|not authorized|OAuthException|access token|expired/i.test(
      reason,
    )
  ) {
    return "تعذّر النشر بسبب صلاحيات الحساب أو انتهاء الربط. أعد ربط الحساب ثم حاول مجددًا.";
  }
  if (
    /^#?\d+$|^[A-Z0-9_:-]+$|Graph API|HTTP \d{3}|Unsupported post request/i.test(
      reason,
    )
  ) {
    return "تعذّر النشر على هذه المنصة. تحقق من اتصال الحساب وصلاحياته ثم أعد المحاولة.";
  }
  return "تعذّر النشر على هذه المنصة. راجع إعدادات الحساب ثم أعد المحاولة.";
}

export function whatsappMediaIdFromUrl(mediaUrl: string): string | null {
  try {
    const url = new URL(mediaUrl);
    const match = url.pathname.match(
      /\/api\/social\/whatsapp\/public-media\/([^/]+)$/,
    );
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

export function whatsappMediaExpiryFromUrl(mediaUrl: string): number | null {
  try {
    const value = new URL(mediaUrl).searchParams.get("expires");
    if (!value) return null;
    const expires = Number(value);
    return Number.isSafeInteger(expires) ? expires * 1000 : null;
  } catch {
    return null;
  }
}

export function mediaUrlForApp(mediaUrl: string): string {
  const configuredDomain = process.env.EXPO_PUBLIC_DOMAIN?.trim();
  if (!configuredDomain) return mediaUrl;

  try {
    const mediaUrlObject = new URL(mediaUrl);
    if (
      !/^\/api\/social\/(?:whatsapp|products)\/public-media\/[^/]+$/.test(
        mediaUrlObject.pathname,
      )
    ) {
      return mediaUrl;
    }
    const hasProtocol = /^https?:\/\//i.test(configuredDomain);
    const apiUrl = new URL(
      hasProtocol ? configuredDomain : `https://${configuredDomain}`,
    );
    if (
      !hasProtocol &&
      ["localhost", "127.0.0.1", "[::1]"].includes(apiUrl.hostname)
    ) {
      apiUrl.protocol = "http:";
    }
    mediaUrlObject.host = apiUrl.host;
    mediaUrlObject.protocol = apiUrl.protocol;
    return mediaUrlObject.toString();
  } catch {
    return mediaUrl;
  }
}

export function signedMediaResourceKey(mediaUrl: string): string | null {
  try {
    const url = new URL(mediaUrl);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      !/^\/api\/social\/(?:whatsapp|products)\/public-media\/[^/]+$/.test(
        url.pathname,
      ) ||
      !url.searchParams.has("expires") ||
      !url.searchParams.has("signature")
    ) {
      return null;
    }
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}

export function mediaPreviewUrl(
  mediaUrl: string,
  thumbnailUrl: string | undefined,
  previewUrls: Record<string, string>,
): string {
  const mediaId = whatsappMediaIdFromUrl(mediaUrl);
  const previewUrl =
    (mediaId ? previewUrls[`${mediaId}:thumbnail`] : undefined) ??
    thumbnailUrl ??
    mediaUrl;
  return mediaUrlForApp(previewUrl);
}

export function postMediaType(post: Post, mediaUrl: string): string {
  const productMediaType = /product-media-(image|video)-/.exec(mediaUrl)?.[1];
  if (productMediaType) return productMediaType;
  const mediaId =
    whatsappMediaIdFromUrl(mediaUrl) ??
    (!/^https?:\/\//i.test(mediaUrl) ? mediaUrl : null);
  const sourceMedia = post.metadata?.sourceMedia;
  if (!mediaId || !Array.isArray(sourceMedia)) return "image";
  const metadata = sourceMedia.find(
    (item) =>
      item && typeof item === "object" && "id" in item && item.id === mediaId,
  );
  return metadata &&
    typeof metadata === "object" &&
    "mediaType" in metadata &&
    typeof metadata.mediaType === "string"
    ? metadata.mediaType
    : "image";
}

/** Match the server verification guard; never verify an actively publishing post. */
export {
  canEditPostContent,
  hasPublishedPostContent,
} from "./post-content-policy.ts";

export function canVerifyFacebookOutcome(
  postStatus: string,
  channelStatus: unknown,
): boolean {
  return (
    postStatus === "failed" &&
    (channelStatus === "unknown" || channelStatus === "publishing")
  );
}

/** An interrupted send is uncertain even if its technical error suggests retrying. */
export function publishChannelOutcomeReason(
  postStatus: string,
  channelStatus: string,
  channel: string,
  reason: unknown,
): string | null {
  if (
    postStatus === "failed" &&
    (channelStatus === "unknown" || channelStatus === "publishing")
  ) {
    return channel === "instagram"
      ? "لم نتأكد من النشر. راجع حساب إنستغرام يدويًا قبل إعادة المحاولة لتجنب التكرار؛ لا يتوفر تحقق آلي هنا."
      : "لم نتأكد من النشر. تحقق من صفحة فيسبوك أو استخدم زر التحقق قبل إعادة المحاولة لتجنب التكرار.";
  }
  return publishReasonLabel(reason);
}

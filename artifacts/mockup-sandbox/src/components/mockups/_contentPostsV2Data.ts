import type { MenaColors, ThemeMode } from "./_menaflowGroupSyncData";

/* ------------------------------------------------------------------ */
/*  MenaFlow — "المنشورات" v2 : demo data + decision-queue helpers      */
/*                                                                     */
/*  Mirrors the real mobile domain (StudioContext.Post / publishResults) */
/*  and the API rules that matter to the screen:                        */
/*   • publish is facebook/instagram only (whatsapp = source, not target) */
/*   • a channel that already published cannot be re-published (409)     */
/*   • instagram requires JPEG media + at least one image                */
/*  Everything below is deterministic so the preview can be reviewed.    */
/* ------------------------------------------------------------------ */

export type V2Channel = "facebook" | "instagram";
export type V2ChannelState = "published" | "failed" | "pending" | "idle";

export interface V2Media {
  /** file in public/demo-media */
  url: string;
  kind: "image" | "video";
  /** image encoding — drives the pre-flight rule */
  format?: "jpeg" | "png";
  /** width / height — drives the instagram ratio rule */
  ratio?: number;
  duration?: string;
}

export interface V2ChannelResult {
  status: V2ChannelState;
  /** machine code from the publish API, shown next to a human sentence */
  errorCode?: string;
}

export type V2Status =
  | "draft"
  | "review"
  | "approved"
  | "scheduled"
  | "publishing"
  | "published"
  | "failed";

export interface V2Post {
  id: string;
  title: string;
  body: string;
  /** per-channel text already produced by the composer */
  instagramBody?: string;
  status: V2Status;
  channels: V2Channel[];
  results: Partial<Record<V2Channel, V2ChannelResult>>;
  sourceType: "whatsapp" | "manual" | "meta_import";
  sourceGroup: string;
  media: V2Media[];
  createdAt: string;
  scheduledAt?: string;
  errorCode?: string;
  permalink?: string;
}

/* ------------------------------------------------------------------ */
/*  Arabic helpers — one place so the numbers stay consistent          */
/* ------------------------------------------------------------------ */

const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";

export function arNum(value: number | string): string {
  return String(value).replace(/\d/g, (digit) => AR_DIGITS[Number(digit)]);
}

const AR_MONTHS = [
  "يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو",
  "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر",
];

function clock(date: Date): string {
  const hour = date.getHours() % 12 || 12;
  const minute = String(date.getMinutes()).padStart(2, "0");
  return `${arNum(hour)}:${arNum(minute)} ${date.getHours() < 12 ? "ص" : "م"}`;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** "اليوم ١٠:٤٢ ص" · "أمس ٤:١٥ م" · "٢٨ نوفمبر، ٩:٠٠ ص" */
export function relativeTime(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  if (days === 0) return `اليوم ${clock(date)}`;
  if (days === 1) return `أمس ${clock(date)}`;
  return `${arNum(date.getDate())} ${AR_MONTHS[date.getMonth()]}، ${clock(date)}`;
}

/** "اليوم ٧:٣٠ م" — used for scheduled posts, always future-facing */
export function scheduledLabel(iso: string, now = new Date()): string {
  return relativeTime(iso, now);
}

export function pluralArabic(count: number, forms: {
  one: string; two: string; few: string; many: string;
}): string {
  if (count === 0) return "لا شيء";
  if (count === 1) return forms.one;
  if (count === 2) return forms.two;
  if (count <= 10) return `${arNum(count)} ${forms.few}`;
  return `${arNum(count)} ${forms.many}`;
}

/* ------------------------------------------------------------------ */
/*  Pre-flight — the centrepiece: the reason *before* the failure      */
/* ------------------------------------------------------------------ */

export const INSTAGRAM_CAPTION_LIMIT = 2200;
export const INSTAGRAM_MIN_RATIO = 0.8;
export const INSTAGRAM_MAX_RATIO = 1.91;

export type PreflightId = "no_media" | "needs_jpeg" | "ratio" | "text_long";

export interface PreflightIssue {
  id: PreflightId;
  severity: "block" | "warn";
  /** which channel cannot take the post as-is */
  channel: V2Channel;
  title: string;
  detail: string;
  fixLabel?: string;
}

function firstImage(post: V2Post): V2Media | undefined {
  return post.media.find((item) => item.kind === "image");
}

export function preflightIssues(
  post: V2Post,
  selected: V2Channel[],
): PreflightIssue[] {
  const issues: PreflightIssue[] = [];

  if (selected.includes("instagram")) {
    const image = firstImage(post);
    if (!image) {
      issues.push({
        id: "no_media",
        severity: "block",
        channel: "instagram",
        title: "إنستغرام لا ينشر بدون صورة",
        detail: "اختر صورة من رسالة واتساب المصدر أو أضف واحدة.",
        fixLabel: "أضف من المجموعة",
      });
    } else {
      if (image.format === "png") {
        issues.push({
          id: "needs_jpeg",
          severity: "block",
          channel: "instagram",
          title: "صورة PNG — إنستغرام يحتاج JPEG",
          detail: "تحويل الصورة يستغرق لحظة ويمنع فشل النشر.",
          fixLabel: "حوّلها إلى JPEG",
        });
      }
      if (
        image.ratio !== undefined &&
        (image.ratio < INSTAGRAM_MIN_RATIO || image.ratio > INSTAGRAM_MAX_RATIO)
      ) {
        issues.push({
          id: "ratio",
          severity: "warn",
          channel: "instagram",
          title: "نسبة الصورة خارج ٤:٥ – ١.٩١:١",
          detail: "إنستغرام سيقتطع أطراف الصورة؛ القصّ الآن يبقي التصميم كما قصدته.",
          fixLabel: "اقصص إلى ٤:٥",
        });
      }
    }
    if (post.body.length > INSTAGRAM_CAPTION_LIMIT) {
      issues.push({
        id: "text_long",
        severity: "warn",
        channel: "instagram",
        title: "النص أطول من حد إنستغرام",
        detail: `إنستغرام يقبل ${arNum(INSTAGRAM_CAPTION_LIMIT)} حرفاً؛ الزائد يُقتطع تلقائياً.`,
        fixLabel: "اقصص النص",
      });
    }
  }

  if (!selected.includes("instagram") && post.media.length === 0) {
    issues.push({
      id: "no_media",
      severity: "warn",
      channel: "facebook",
      title: "منشور نصي",
      detail: "فيسبوك ينشر النص وحده، لكن التفاعل يقل بلا صورة.",
    });
  }

  return issues;
}

export function blockingIssues(issues: PreflightIssue[]): PreflightIssue[] {
  return issues.filter((issue) => issue.severity === "block");
}

/* ------------------------------------------------------------------ */
/*  Status vocabulary — 7 machine states, 4 human ones                 */
/* ------------------------------------------------------------------ */

export type QueueTab = "decision" | "scheduled" | "published" | "drafts" | "all";

export const TAB_STATUSES: Record<QueueTab, V2Status[]> = {
  decision: ["review", "failed"],
  scheduled: ["approved", "scheduled", "publishing"],
  published: ["published"],
  drafts: ["draft"],
  all: ["draft", "review", "approved", "scheduled", "publishing", "published", "failed"],
};

export const TAB_LABEL: Record<QueueTab, string> = {
  decision: "يحتاج قرارك",
  scheduled: "مجدول",
  published: "منشور",
  drafts: "مسودات",
  all: "الكل",
};

export interface StatusMeta {
  label: string;
  tone: "amber" | "green" | "red" | "muted" | "blue";
}

/** Labels stay honest: approval alone does not publish anything. */
export const STATUS_META: Record<V2Status, StatusMeta> = {
  draft: { label: "مسودة", tone: "muted" },
  review: { label: "بانتظار قرارك", tone: "amber" },
  approved: { label: "جاهز — عند الموعد", tone: "green" },
  scheduled: { label: "مجدول", tone: "blue" },
  publishing: { label: "جارٍ الإرسال", tone: "blue" },
  published: { label: "نُشر", tone: "green" },
  failed: { label: "فشل النشر", tone: "red" },
};

export interface Tone {
  bg: string;
  fg: string;
  dot: string;
}

export function toneStyle(tone: StatusMeta["tone"], colors: MenaColors): Tone {
  switch (tone) {
    case "amber":
      return { bg: colors.warningSoft, fg: colors.warning, dot: colors.warning };
    case "green":
      return { bg: colors.accent, fg: colors.accentForeground, dot: "#1E9E6A" };
    case "red":
      return { bg: colors.destructiveSoft, fg: colors.destructive, dot: colors.destructive };
    case "blue":
      return { bg: colors.blueSoft, fg: colors.blue, dot: colors.blue };
    default:
      return { bg: colors.secondary, fg: colors.secondaryForeground, dot: colors.mutedForeground };
  }
}

export const CHANNEL_LABEL: Record<V2Channel, string> = {
  facebook: "فيسبوك",
  instagram: "إنستغرام",
};

export function channelStateLabel(
  post: V2Post,
  channel: V2Channel,
): { text: string; state: V2ChannelState } {
  const state = post.results[channel]?.status ?? "idle";
  if (state === "published") return { text: "نُشر", state };
  if (state === "failed") return { text: "فشل", state };
  if (state === "pending") return { text: "جارٍ", state };
  if (post.status === "approved") return { text: "جاهز", state };
  if (post.status === "scheduled") return { text: "مجدول", state };
  if (post.status === "draft") return { text: "مسودة", state };
  return { text: "بانتظار النشر", state };
}

/** A failed post is retried on its failed channels only — the API rejects
 *  channels that already published with 409. */
export function retryChannels(post: V2Post): V2Channel[] {
  return post.channels.filter(
    (channel) => post.results[channel]?.status === "failed",
  );
}

/* ------------------------------------------------------------------ */
/*  Demo data                                                          */
/* ------------------------------------------------------------------ */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function isoAgo(now: number, ms: number): string {
  return new Date(now - ms).toISOString();
}

function isoIn(now: number, ms: number): string {
  return new Date(now + ms).toISOString();
}

export function createDemoPosts(now = Date.now()): V2Post[] {
  return [
    /* 1 — a clean review task: valid JPEG, both channels, ready in one tap */
    {
      id: "r1",
      title: "عرض خاص على ساعات الفينتاج — خصم حتى ٣٠٪",
      body:
        "ساعات فينتاج أصلية بضمان سنتين 🕰️\n" +
        "خصم يصل إلى ٣٠٪ لمدة محدودة على تشكيلة ٢٠٢٦.\n" +
        "التوصيل مجاني داخل جميع المدن.",
      instagramBody:
        "ساعات فينتاج أصلية بضمان سنتين 🕰️\n" +
        "خصم ٣٠٪ لمدة محدودة.\n" +
        "توصيل مجاني لكل المدن.\n" +
        "راسلنا لاختيار موديلك.",
      status: "review",
      channels: ["facebook", "instagram"],
      results: {},
      sourceType: "whatsapp",
      sourceGroup: "عروض المتجر VIP",
      createdAt: isoAgo(now, 3 * HOUR + 12 * MINUTE),
      media: [
        { url: "watch-silver.jpg", kind: "image", format: "jpeg", ratio: 1 },
        { url: "watch-black.jpg", kind: "image", format: "jpeg", ratio: 1 },
        { url: "oud-box.jpg", kind: "image", format: "jpeg", ratio: 1 },
      ],
    },

    /* 2 — review that cannot go to instagram at all (no media) */
    {
      id: "r2",
      title: "عود ملكي — عرض نهاية الأسبوع",
      body:
        "عود ملكي فاخر بتركيبة خاصة 🌿\n" +
        "عرض نهاية الأسبوع: قطعتان بسعر واحدة.\n" +
        "الكمية محدودة جداً.",
      status: "review",
      channels: ["facebook", "instagram"],
      results: {},
      sourceType: "whatsapp",
      sourceGroup: "عطور المبيعات",
      createdAt: isoAgo(now, DAY + 2 * HOUR),
      media: [],
    },

    /* 3 — failed for a fixable reason: PNG on instagram.
     *     facebook already published → retry must target instagram only. */
    {
      id: "r3",
      title: "حقيبة جلد طبيعي — دفعة جديدة وصلت",
      body:
        "حقيبة جلد طبيعي ١٠٠٪ بتصميم عصري.\n" +
        "متوفرة بعدة ألوان — الكمية محدودة.\n" +
        "للطلب راسلنا أو علّق «حقيبة».",
      status: "failed",
      channels: ["facebook", "instagram"],
      results: {
        facebook: { status: "published" },
        instagram: { status: "failed", errorCode: "INSTAGRAM_IMAGE_JPEG_REQUIRED" },
      },
      errorCode: "INSTAGRAM_IMAGE_JPEG_REQUIRED",
      sourceType: "whatsapp",
      sourceGroup: "منتجات جملة",
      createdAt: isoAgo(now, DAY + 9 * HOUR),
      media: [
        { url: "leather-bag.jpg", kind: "image", format: "png", ratio: 1.2 },
        { url: "oud-perfume.jpg", kind: "image", format: "jpeg", ratio: 1.2 },
      ],
    },

    /* 4 — failed on a transient network error: plain retry is right */
    {
      id: "r4",
      title: "تشكيلة العطور الشرقية — فيديو تعريفي",
      body:
        "تشكيلة العطور الشرقية الفاخرة 🧴\n" +
        "شاهد الفيديو التعريفي واختر عطرك المفضل.\n" +
        "الطلب عبر الرسائل الخاصة.",
      status: "failed",
      channels: ["facebook"],
      results: {
        facebook: { status: "failed", errorCode: "META_GRAPH_NETWORK_FAILED" },
      },
      errorCode: "META_GRAPH_NETWORK_FAILED",
      sourceType: "whatsapp",
      sourceGroup: "عطور المبيعات",
      createdAt: isoAgo(now, 2 * DAY + 4 * HOUR),
      media: [{ url: "oud-perfume.jpg", kind: "video", duration: "0:42" }],
    },

    /* 5 — instagram ratio warning (portrait 0.62) */
    {
      id: "r5",
      title: "حقيبة الجلد — لقطة طولية من الاستوديو",
      body:
        "لقطة جديدة لحقيبة الجلد الطبيعي من الاستوديو.\n" +
        "اللون الكرامي متوفر الآن.\n" +
        "راسلنا للطلب.",
      status: "review",
      channels: ["instagram"],
      results: {},
      sourceType: "whatsapp",
      sourceGroup: "منتجات جملة",
      createdAt: isoAgo(now, 5 * HOUR + 20 * MINUTE),
      media: [{ url: "leather-bag.jpg", kind: "image", format: "jpeg", ratio: 0.62 }],
    },

    /* 6 — scheduled later today */
    {
      id: "s1",
      title: "أحذية رياضية بيضاء — وصول جديد",
      body:
        "وصلت تشكيلة الأحذية الرياضية البيضاء 👟\n" +
        "مقاسات ٣٩ إلى ٤٥.\n" +
        "العرض: قطعتان والثالثة بنصف السعر.",
      status: "scheduled",
      channels: ["facebook", "instagram"],
      results: {},
      sourceType: "whatsapp",
      sourceGroup: "عروض المتجر VIP",
      createdAt: isoAgo(now, DAY + 5 * HOUR),
      scheduledAt: isoIn(now, 5 * HOUR),
      media: [
        { url: "sneakers-white.jpg", kind: "image", format: "jpeg", ratio: 1 },
        { url: "watch-black.jpg", kind: "image", format: "jpeg", ratio: 1 },
      ],
    },

    /* 7 — approved, waiting for its slot ("ready") */
    {
      id: "a1",
      title: "افتتاح فرعنا الجديد — هدية ترحيبية",
      body:
        "بكل فخر نعلن افتتاح فرعنا الجديد 🎉\n" +
        "هدية ترحيبية لأول ١٠٠ عميل.\n" +
        "ننتظركم غداً من ١٠ صباحاً حتى ١٠ مساءً.",
      status: "approved",
      channels: ["facebook"],
      results: {},
      sourceType: "manual",
      sourceGroup: "إنشاء يدوي",
      createdAt: isoAgo(now, 2 * DAY + 2 * HOUR),
      scheduledAt: isoIn(now, DAY + 3 * HOUR),
      media: [{ url: "oud-box.jpg", kind: "image", format: "jpeg", ratio: 1 }],
    },

    /* 8 — published, with permalink only (no fake engagement numbers) */
    {
      id: "p1",
      title: "ساعة كلاسيك فضية — الأكثر مبيعاً",
      body:
        "الساعة الكلاسيكية الفضية عادت إلى المخزون ⌚\n" +
        "اطلب الآن قبل نفاد الكمية.",
      status: "published",
      channels: ["facebook", "instagram"],
      results: {
        facebook: { status: "published" },
        instagram: { status: "published" },
      },
      sourceType: "whatsapp",
      sourceGroup: "منتجات جملة",
      createdAt: isoAgo(now, 3 * DAY),
      permalink: "https://facebook.com/menaflow.store",
      media: [{ url: "watch-black.jpg", kind: "image", format: "jpeg", ratio: 1 }],
    },

    /* 9 — draft */
    {
      id: "d1",
      title: "مسودة: تهنئة العيد — صياغة أولية",
      body: "تهنئة بمناسبة العيد — بانتظار اعتماد الصياغة النهائية والصور.",
      status: "draft",
      channels: ["facebook", "instagram"],
      results: {},
      sourceType: "manual",
      sourceGroup: "إنشاء يدوي",
      createdAt: isoAgo(now, 3 * DAY + 6 * HOUR),
      media: [],
    },
  ];
}

/* ------------------------------------------------------------------ */
/*  Demo-only failure codes → one actionable sentence                  */
/* ------------------------------------------------------------------ */

export const ERROR_SENTENCE: Record<string, string> = {
  INSTAGRAM_IMAGE_JPEG_REQUIRED: "إنستغرام رفض الصورة لأنها PNG — حوّلها إلى JPEG ثم أعد المحاولة.",
  META_GRAPH_NETWORK_FAILED: "انقطع الاتصال بخوادم Meta أثناء إنشاء الوسائط — إعادة المحاولة كافية.",
};

/* ------------------------------------------------------------------ */
/*  Design notes shown beside the phone canvas                         */
/* ------------------------------------------------------------------ */

export interface DesignNote {
  title: string;
  body: string;
}

export const DESIGN_NOTES: DesignNote[] = [
  {
    title: "طابور قرارات لا أرشيف",
    body: "«راجع التالي» هو الفعل الأول في الشاشة؛ البطاقات تفاصيل له، لا العكس.",
  },
  {
    title: "الفحص قبل الفشل",
    body: "قواعد إنستغرام (JPEG، صورة، نسبة، ٢٢٠٠ حرف) تُفحص داخل التطبيق مع إصلاح بلمسة.",
  },
  {
    title: "واتساب مصدر لا قناة",
    body: "النشر لفيسبوك وإنستغرام فقط؛ واتساب يظهر كمرشّح مصدر groupes، لا كهدف نشر.",
  },
  {
    title: "إعادة المحاولة للقناة الفاشلة فقط",
    body: "فيسبوك نُشر؟ إذن المحاولة تستهدف إنستغرام وحده — كما يفرضه الخادم (409).",
  },
  {
    title: "صفر أرقام وهمية",
    body: "لا أعجابات ولا مشاهدات قبل وجود مصدر إحصاءات حقيقي؛ «نُشر + افتح على المنصة» فقط.",
  },
  {
    title: "تراجع عن القابل للتراجع",
    body: "اعتماد/تخطي/جدولة لها تراجع فوري؛ الحذف نهائي وله حوار تأكيد صريح.",
  },
];

/* ------------------------------------------------------------------ */
/*  Preview copy — MenaFlow brand voice (serious, no emoji in chrome)  */
/* ------------------------------------------------------------------ */

export const UI_COPY = {
  title: "المنشورات",
  next: "راجع التالي",
  nextEmpty: "لا مهام قرار الآن",
  queueDone: "أنهيت كل مهام القرار",
  approvePublish: "اعتمد ونشر الآن",
  approveSchedule: "اعتمد وجدولة",
  skip: "تخطي",
  details: "التفاصيل",
  skipNote: "بقي في قائمة القرار",
  saveEdit: "احفظ التعديل",
  deleteTitle: "حذف المنشور نهائياً؟",
} as const;

export type { MenaColors, ThemeMode };

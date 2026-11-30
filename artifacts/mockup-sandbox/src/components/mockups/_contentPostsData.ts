import type { MenaColors, ThemeMode } from "./_menaflowGroupSyncData";

/**
 * Demo data + design helpers for the redesigned "المنشورات" (content posts)
 * screen mockup.
 *
 * Mirrors the real domain model of the mobile app
 * (`artifacts/menaflow-mobile/context/StudioContext` + `lib/content-utils.ts`)
 * so statuses, channels and publish states map 1:1 to the production screen.
 */

export type DemoPostStatus =
  | "draft"
  | "review"
  | "approved"
  | "scheduled"
  | "publishing"
  | "published"
  | "failed";

export type DemoChannel = "facebook" | "instagram" | "whatsapp";

export type ChannelPublishState =
  | "published"
  | "pending"
  | "failed"
  | "skipped"
  | "idle";

export interface DemoChannelResult {
  state: ChannelPublishState;
  reason?: string;
}

export interface DemoMedia {
  url: string;
  type: "image" | "video" | "document";
  duration?: string;
}

export interface DemoPost {
  id: string;
  title: string;
  body: string;
  status: DemoPostStatus;
  channels: DemoChannel[];
  channelResults: Partial<Record<DemoChannel, DemoChannelResult>>;
  sourceType: "whatsapp" | "meta_import" | "manual";
  sourceGroup: string;
  createdAt: string;
  scheduledFor?: string;
  media: DemoMedia[];
  reviewReason?: string;
  failureReason?: string;
  metrics?: { likes: number; comments: number; shares: number };
  /** Post exists but is missing text or media (readiness warning). */
  missing?: "media" | "text";
}

export const CHANNEL_LABEL: Record<DemoChannel, string> = {
  facebook: "فيسبوك",
  instagram: "إنستغرام",
  whatsapp: "واتساب",
};

export const CHANNEL_COLOR: Record<DemoChannel, string> = {
  facebook: "#1F5FBF",
  instagram: "#B32D78",
  whatsapp: "#087F68",
};

export type StatusTone = "amber" | "green" | "red" | "muted" | "blue";

export const STATUS_META: Record<
  DemoPostStatus,
  { label: string; tone: StatusTone }
> = {
  draft: { label: "مسودة", tone: "muted" },
  review: { label: "بانتظار المراجعة", tone: "amber" },
  approved: { label: "معتمد للنشر التلقائي", tone: "green" },
  scheduled: { label: "مجدولة", tone: "blue" },
  publishing: { label: "قيد الإرسال", tone: "amber" },
  published: { label: "تم النشر", tone: "green" },
  failed: { label: "فشل النشر", tone: "red" },
};

/** Triage buckets shown as the primary segmented tabs. */
export type TabId = "action" | "scheduled" | "ready" | "published" | "all";

export const TAB_FILTER: Record<TabId, DemoPostStatus[]> = {
  action: ["review", "failed"],
  scheduled: ["scheduled", "publishing"],
  ready: ["draft", "approved"],
  published: ["published"],
  all: [
    "draft",
    "review",
    "approved",
    "scheduled",
    "publishing",
    "published",
    "failed",
  ],
};

export function toneStyle(
  tone: StatusTone,
  colors: MenaColors,
): { bg: string; fg: string; dot: string } {
  switch (tone) {
    case "amber":
      return {
        bg: colors.warningSoft,
        fg: colors.warning,
        dot: colors.warning,
      };
    case "green":
      return { bg: colors.accent, fg: colors.accentForeground, dot: "#1E9E6A" };
    case "red":
      return {
        bg: colors.destructiveSoft,
        fg: colors.destructive,
        dot: colors.destructive,
      };
    case "blue":
      return { bg: colors.blueSoft, fg: colors.blue, dot: colors.blue };
    default:
      return {
        bg: colors.muted,
        fg: colors.mutedForeground,
        dot: colors.mutedForeground,
      };
  }
}

export function pluralArabicPosts(count: number): string {
  if (count === 0) return "لا منشورات";
  if (count === 1) return "منشور واحد";
  if (count === 2) return "منشوران";
  if (count <= 10) return `${count} منشورات`;
  return `${count} منشوراً`;
}

export function formatCount(value: number): string {
  return value >= 1000
    ? `${(value / 1000).toFixed(1).replace(/\.0$/, "")} ألف`
    : String(value);
}

/** Primary, contextual action for a card — always ONE, never hidden. */
export function primaryActionFor(
  post: DemoPost,
): { label: string; icon: "eye" | "send" | "zap" | "check" | "refresh" | "pencil" } | null {
  switch (post.status) {
    case "review":
      return { label: "مراجعة الآن", icon: "eye" };
    case "draft":
      return { label: "متابعة التجهيز", icon: "pencil" };
    case "approved":
      return { label: "نشر الآن", icon: "zap" };
    case "scheduled":
      return { label: "نشر الآن", icon: "send" };
    case "publishing":
      return null;
    case "published":
      return { label: "عرض المنشور", icon: "check" };
    case "failed":
      return { label: "إعادة المحاولة", icon: "refresh" };
  }
}

export function createDemoPosts(): DemoPost[] {
  return [
    {
      id: "p1",
      title: "عرض خاص على ساعات الفينتاج — خصم حتى 30%",
      body:
        "ساعات فينتاج أصلية بضمان سنتين 🕰️\nخصم يصل إلى 30% لمدة محدودة على تشكيلة 2026.\nالتوصيل مجاني داخل جميع المدن.",
      status: "review",
      channels: ["facebook", "instagram"],
      channelResults: {},
      sourceType: "whatsapp",
      sourceGroup: "عروض المتجر VIP",
      createdAt: "اليوم، 10:42 ص",
      media: [
        { url: "watch-silver.jpg", type: "image" },
        { url: "watch-black.jpg", type: "image" },
        { url: "oud-box.jpg", type: "image" },
      ],
      reviewReason: "محتوى أصلي من واتساب — راجع النص والوسائط قبل الاعتماد.",
    },
    {
      id: "p2",
      title: "حقيبة جلد طبيعي — دفعة جديدة وصلت",
      body:
        "حقيبة جلد طبيعي 100% بتصميم عصري.\nمتوفرة بعدة ألوان — الكمية محدودة.\nللطلب راسلنا أو علّق «حقيبة».",
      status: "failed",
      channels: ["facebook", "instagram"],
      channelResults: {
        facebook: { state: "published" },
        instagram: {
          state: "failed",
          reason: "INSTAGRAM_IMAGE_JPEG_REQUIRED",
        },
      },
      sourceType: "whatsapp",
      sourceGroup: "منتجات جملة",
      createdAt: "أمس، 4:15 م",
      media: [
        { url: "leather-bag.jpg", type: "image" },
        { url: "oud-perfume.jpg", type: "image" },
      ],
      failureReason: "إنستغرام يتطلب صور JPEG. حوّل الصورة ثم أعد المحاولة.",
    },
    {
      id: "p3",
      title: "أحذية رياضية بيضاء — وصول جديد",
      body:
        "وصلت تشكيلة الأحذية الرياضية البيضاء الجديدة 👟\nمقاسات من 39 إلى 45.\nالعرض: شراء قطعتين والثالثة بنصف السعر.",
      status: "scheduled",
      channels: ["facebook", "instagram", "whatsapp"],
      channelResults: {},
      sourceType: "whatsapp",
      sourceGroup: "عروض المتجر VIP",
      createdAt: "أمس، 1:30 م",
      scheduledFor: "اليوم، 7:30 م",
      media: [
        { url: "sneakers-white.jpg", type: "image" },
        { url: "watch-black.jpg", type: "image" },
      ],
    },
    {
      id: "p4",
      title: "عود ملكي — عرض نهاية الأسبوع",
      body:
        "عود ملكي فاخر بتركيبة خاصة 🌿\nعرض نهاية الأسبوع: قطعتان بسعر واحدة.\nالكمية محدودة جداً.",
      status: "review",
      channels: ["facebook", "instagram"],
      channelResults: {},
      sourceType: "whatsapp",
      sourceGroup: "عطور المبيعات",
      createdAt: "أمس، 11:05 ص",
      media: [],
      reviewReason: "محتوى أصلي من واتساب — راجع النص والوسائط قبل الاعتماد.",
      missing: "media",
    },
    {
      id: "p5",
      title: "ساعة كلاسيك فضية — الأكثر مبيعاً هذا الأسبوع",
      body:
        "الساعة الكلاسيكية الفضية عادت إلى المخزون ⌚\nأكثر من 500 عميل راضٍ.\nاطلب الآن قبل نفاد الكمية.",
      status: "published",
      channels: ["facebook", "instagram"],
      channelResults: {
        facebook: { state: "published" },
        instagram: { state: "published" },
      },
      sourceType: "whatsapp",
      sourceGroup: "منتجات جملة",
      createdAt: "28 نوفمبر، 9:00 ص",
      media: [
        { url: "watch-silver.jpg", type: "image" },
        { url: "watch-black.jpg", type: "image" },
      ],
      metrics: { likes: 248, comments: 19, shares: 12 },
    },
    {
      id: "p6",
      title: "افتتاح فرعنا الجديد — هدية ترحيبية",
      body:
        "بكل فخر نعلن افتتاح فرعنا الجديد 🎉\nهدية ترحيبية لأول 100 عميل.\nننتظركم غداً من 10 صباحاً حتى 10 مساءً.",
      status: "approved",
      channels: ["facebook", "whatsapp"],
      channelResults: {},
      sourceType: "manual",
      sourceGroup: "إنشاء يدوي",
      createdAt: "27 نوفمبر، 6:20 م",
      media: [{ url: "oud-box.jpg", type: "image" }],
    },
    {
      id: "p7",
      title: "مسودة: تهنئة العيد — صياغة أولية",
      body: "تهنئة بمناسبة العيد — بانتظار اعتماد الصياغة النهائية والصور.",
      status: "draft",
      channels: ["facebook", "instagram"],
      channelResults: {},
      sourceType: "manual",
      sourceGroup: "إنشاء يدوي",
      createdAt: "27 نوفمبر، 2:10 م",
      media: [],
      missing: "media",
    },
    {
      id: "p8",
      title: "تشكيلة العطور الشرقية — فيديو تعريفي",
      body:
        "تشكيلة العطور الشرقية الفاخرة 🧴\nشاهد الفيديو التعريفي واختر عطرك المفضل.\nالطلب عبر الرسائل الخاصة.",
      status: "failed",
      channels: ["facebook"],
      channelResults: {
        facebook: {
          state: "failed",
          reason: "META_GRAPH_NETWORK_FAILED:media_creation",
        },
      },
      sourceType: "whatsapp",
      sourceGroup: "عطور المبيعات",
      createdAt: "26 نوفمبر، 8:45 م",
      media: [
        { url: "oud-perfume.jpg", type: "video", duration: "0:42" },
        { url: "oud-box.jpg", type: "image" },
      ],
      failureReason: "تعذّر الاتصال بخوادم Meta أثناء إنشاء الوسائط.",
    },
    {
      id: "p9",
      title: "ساعة فضية — استيراد من صفحة الفيسبوك",
      body: "منشور مستورد من صفحة المتجر على فيسبوك — يُدار من المنصة الأصلية.",
      status: "published",
      channels: ["facebook"],
      channelResults: { facebook: { state: "published" } },
      sourceType: "meta_import",
      sourceGroup: "استيراد Meta",
      createdAt: "25 نوفمبر، 12:00 م",
      media: [{ url: "watch-silver.jpg", type: "image" }],
      metrics: { likes: 96, comments: 7, shares: 3 },
    },
    {
      id: "p10",
      title: "إرسال تلقائي بعد الموافقة — عرض الجمعة",
      body: "عرض الجمعة البيضاء: خصومات تصل إلى 50% على جميع المنتجات.",
      status: "publishing",
      channels: ["facebook", "instagram"],
      channelResults: {
        facebook: { state: "pending" },
        instagram: { state: "pending" },
      },
      sourceType: "whatsapp",
      sourceGroup: "عروض المتجر VIP",
      createdAt: "اليوم، 9:15 ص",
      media: [{ url: "sneakers-white.jpg", type: "image" }],
    },
  ];
}

export interface DesignNote {
  icon: string;
  title: string;
  body: string;
}

export const DESIGN_NOTES: DesignNote[] = [
  {
    icon: "inbox",
    title: "قائمة عمل لا أرشيف",
    body: "التبويب الأول «يحتاج إجراء» يجمع المراجعات والفشل مع عدّاد أحمر — المدير يرى ما يحتاج قراراً خلال ثوانٍ.",
  },
  {
    icon: "image",
    title: "الوسائط أولاً",
    body: "الصورة بعرض البطاقة كاملة تحتل مكان الصور المصغّرة 96px — لأن المحتوى البصري هو ما يحكم قرار النشر.",
  },
  {
    icon: "layers",
    title: "حالة كل منصة على البطاقة",
    body: "شارات «فيسبوك ✓ / إنستغرام ⚠» تُظهر حالة النشر الجزئي دون فتح المنشور — تحلّ مشكلة «نجح جزئياً».",
  },
  {
    icon: "mouse-pointer",
    title: "إجراءات ظاهرة دائماً",
    body: "زر رئيسي واحد سياقي + أيقونات ثانوية مباشرة — لا إخفاء خلف «المزيد من الإجراءات».",
  },
  {
    icon: "smartphone",
    title: "معاينة بإطار المنصة",
    body: "شريط سفلي يعرض المنشور كما سيظهر فعلاً في إنستغرام/فيسبوك/واتساب — يقلّل التردد قبل الاعتماد.",
  },
  {
    icon: "check-square",
    title: "تحديد جماعي + تراجع",
    body: "الضغط المطوّل يفعّل وضع التحديد للنشر أو الحذف الجماعي، وكل إجراء قابل للتراجع بدل نوافذ التأكيد المعقّدة.",
  },
  {
    icon: "bar-chart",
    title: "حلقة قياس بعد النشر",
    body: "المنشورات المنشورة تعرض الإعجابات والتعليقات ورابط المنصة الأصلية — أداء المحتوى داخل نفس الشاشة.",
  },
  {
    icon: "accessibility",
    title: "عربية أصيلة",
    body: "RTL كامل، خط Cairo، أهداف لمس ≥ 44px، تباين AA، وحالات فارغة/تحميل/خطأ مصمّمة لكل مرشّح.",
  },
];

export type { MenaColors, ThemeMode };

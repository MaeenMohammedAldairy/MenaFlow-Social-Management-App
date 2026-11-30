export type ThemeMode = "light" | "dark";

export interface MenaColors {
  background: string;
  foreground: string;
  card: string;
  primary: string;
  primaryForeground: string;
  secondary: string;
  secondaryForeground: string;
  muted: string;
  mutedForeground: string;
  accent: string;
  accentForeground: string;
  destructive: string;
  destructiveForeground: string;
  destructiveSoft: string;
  border: string;
  controlBorder: string;
  warning: string;
  warningForeground: string;
  warningSoft: string;
  blue: string;
  blueSoft: string;
  overlay: string;
  disabled: string;
  disabledForeground: string;
}

export const MENA_COLORS: Record<ThemeMode, MenaColors> = {
  light: {
    background: "#F5F7F6",
    foreground: "#152B3B",
    card: "#FFFFFF",
    primary: "#087F68",
    primaryForeground: "#FFFFFF",
    secondary: "#EEF2F1",
    secondaryForeground: "#24394B",
    muted: "#E8EEEB",
    mutedForeground: "#5F6F7F",
    accent: "#DDF3E9",
    accentForeground: "#08644F",
    destructive: "#C62828",
    destructiveForeground: "#FFFFFF",
    destructiveSoft: "#FDECEC",
    border: "#D7E1DC",
    controlBorder: "#7B9088",
    warning: "#9A5A00",
    warningForeground: "#FFFFFF",
    warningSoft: "#FEF5E7",
    blue: "#285FA8",
    blueSoft: "#E5EDF9",
    overlay: "rgba(10, 37, 64, 0.48)",
    disabled: "#DDE6E3",
    disabledForeground: "#4A5B6B",
  },
  dark: {
    background: "#0D1722",
    foreground: "#EAF1F5",
    card: "#152331",
    primary: "#35C799",
    primaryForeground: "#07271F",
    secondary: "#20313F",
    secondaryForeground: "#DFE8ED",
    muted: "#20313F",
    mutedForeground: "#A6B6C2",
    accent: "#173D32",
    accentForeground: "#72E0B8",
    destructive: "#FF7A7A",
    destructiveForeground: "#2B080A",
    destructiveSoft: "#381B1F",
    border: "#354B5C",
    controlBorder: "#56738A",
    warning: "#F2BF60",
    warningForeground: "#261A04",
    warningSoft: "#332815",
    blue: "#8DB8F2",
    blueSoft: "#1B3450",
    overlay: "rgba(0, 0, 0, 0.65)",
    disabled: "#243544",
    disabledForeground: "#93A5B5",
  },
};

export type MediaItem = {
  id: string;
  mediaType: "image" | "video" | "document" | "audio";
  downloadStatus: "stored" | "pending" | "failed";
  failureReason?: "WHATSAPP_MEDIA_EXPIRED_UPSTREAM" | "NETWORK_TIMEOUT" | null;
  url?: string;
  thumbnailUrl?: string;
  recoverUrl?: string;
  durationLabel?: string;
  fileName?: string;
  sizeLabel?: string;
};

export type AssociationSuggestion = {
  id: string;
  sourceMessageId: string;
  candidateMessageId: string;
  reasonCode:
    | "SAME_GROUP_SENDER_AND_TIME_ONLY_REQUIRES_REVIEW"
    | "WHATSAPP_REPLY_REFERENCE_REQUIRES_REVIEW"
    | "WHATSAPP_PRODUCT_NAME_REQUIRES_REVIEW";
  secondsApart: number;
  candidateText: string | null;
  candidateMedia: MediaItem[];
};

export type DemoMessageGroup = {
  id: string;
  groupJid: string;
  dateBucket: "اليوم" | "أمس" | "قبل 3 أسابيع";
  timeLabel: string;
  timestampOrder: number;
  senderName: string;
  senderRole: "merchant" | "customer" | "unknown";
  bundleKind: "standalone" | "album" | "bundle";
  messageCount: number;
  replyToQuote?: string | null;
  text: string;
  media: MediaItem[];
  associationSuggestion?: AssociationSuggestion | null;
  extractionCoverage: "not_analyzed" | "current" | "changed" | "unknown";
  extractedProductName?: string | null;
  extractionJobStatus:
    | "processing"
    | "pending"
    | "waiting_media"
    | "waiting_association"
    | "failed"
    | null;
  postId: string | null;
  postStatus:
    | "draft"
    | "review"
    | "approved"
    | "scheduled"
    | "published"
    | "failed"
    | null;
  postPreviewTitle?: string | null;
};

export type DemoSyncGroup = {
  groupJid: string;
  groupName: string;
  status: "complete" | "partial" | "running" | "failed" | "idle";
  savedMessageCount: number;
  importedCount: number;
  skippedCount: number;
  failedCount: number;
  lastSyncedLabel: string;
  lastError: string | null;
  productAutoExtract: boolean;
};

export type WhatsAppDirectoryGroup = {
  groupJid: string;
  groupName: string;
  canPost: boolean;
  memberCount: number;
};

export const WHATSAPP_GROUPS_DIRECTORY: WhatsAppDirectoryGroup[] = [
  {
    groupJid: "12036304111@g.us",
    groupName: "عروض متجر النور — جملة",
    canPost: true,
    memberCount: 214,
  },
  {
    groupJid: "12036304222@g.us",
    groupName: "وصولات العطور والعود VIP",
    canPost: true,
    memberCount: 148,
  },
  {
    groupJid: "12036304333@g.us",
    groupName: "موسم العيد — قسم الأحذية",
    canPost: true,
    memberCount: 96,
  },
  {
    groupJid: "12036304401@g.us",
    groupName: "متجر تك ستور للتسويق",
    canPost: true,
    memberCount: 312,
  },
  {
    groupJid: "12036304402@g.us",
    groupName: "أحمد نجم للتجارة لماركات الأحذية الرياضية",
    canPost: true,
    memberCount: 185,
  },
  {
    groupJid: "12036304403@g.us",
    groupName: "محلات الشجاع التجاري — ملابس رجالي",
    canPost: true,
    memberCount: 264,
  },
  {
    groupJid: "12036304404@g.us",
    groupName: "ملابس جملة سعر الكرتون 8",
    canPost: true,
    memberCount: 410,
  },
  {
    groupJid: "12036304405@g.us",
    groupName: "مستوردون الساعات والإكسسوارات — صنعاء",
    canPost: true,
    memberCount: 173,
  },
  {
    groupJid: "12036304406@g.us",
    groupName: "شنط وحقائب نسائية — جملة ومفرق",
    canPost: true,
    memberCount: 229,
  },
  {
    groupJid: "12036304407@g.us",
    groupName: "عروض الإلكترونيات والملحقات الذكية",
    canPost: false,
    memberCount: 132,
  },
  {
    groupJid: "12036304408@g.us",
    groupName: "مجموعة بخور وعطور الخليج الأصلية",
    canPost: true,
    memberCount: 194,
  },
  {
    groupJid: "12036304409@g.us",
    groupName: "تصفية المخازن الأسبوعية — عروض حصرية",
    canPost: true,
    memberCount: 305,
  },
  {
    groupJid: "12036304410@g.us",
    groupName: "وكلاء النظارات الشمسية والماركات",
    canPost: true,
    memberCount: 88,
  },
  {
    groupJid: "12036304411@g.us",
    groupName: "مستلزمات المنزل والهدايا الفاخرة",
    canPost: true,
    memberCount: 162,
  },
  {
    groupJid: "12036304412@g.us",
    groupName: "توريدات الأزياء الشبابية — موسم 2026",
    canPost: false,
    memberCount: 118,
  },
  {
    groupJid: "12036304413@g.us",
    groupName: "مبيعات الجملة السريعة — عدن وصنعاء",
    canPost: true,
    memberCount: 247,
  },
];

export const POST_STATUS_AR: Record<
  NonNullable<DemoMessageGroup["postStatus"]>,
  string
> = {
  draft: "مسودة",
  review: "بانتظار المراجعة",
  approved: "معتمد",
  scheduled: "مجدول للنشر",
  published: "تم النشر",
  failed: "تعذّر نشره",
};

export function describeAssociationReason(
  suggestion: AssociationSuggestion,
): string {
  switch (suggestion.reasonCode) {
    case "WHATSAPP_REPLY_REFERENCE_REQUIRES_REVIEW":
      return "رد مباشر على نفس الرسالة داخل المجموعة";
    case "WHATSAPP_PRODUCT_NAME_REQUIRES_REVIEW":
      return "تطابق اسم المنتج بين الرسالتين خلال نفس الدفعة";
    default:
      return `أُرسلت من نفس المرسل بعد ${suggestion.secondsApart} ثوانٍ فقط`;
  }
}

export function mediaHasExpired(item: MediaItem): boolean {
  return (
    item.downloadStatus === "failed" &&
    item.failureReason === "WHATSAPP_MEDIA_EXPIRED_UPSTREAM"
  );
}

export function mediaHasRetryableFailure(item: MediaItem): boolean {
  return (
    item.downloadStatus === "failed" &&
    item.failureReason !== "WHATSAPP_MEDIA_EXPIRED_UPSTREAM"
  );
}

/**
 * Accurate Arabic pluralization helpers (0 / 1 / 2 / 3–10 / 11+).
 */
export function formatArabicGroupsCount(count: number): string {
  if (count === 0) return "0 مجموعات";
  if (count === 1) return "مجموعة واحدة";
  if (count === 2) return "مجموعتان";
  if (count >= 3 && count <= 10) return `${count} مجموعات`;
  return `${count} مجموعة`;
}

export function formatArabicGroupsGenitive(count: number): string {
  if (count === 0) return "0 مجموعات";
  if (count === 1) return "مجموعة واحدة";
  if (count === 2) return "مجموعتين";
  if (count >= 3 && count <= 10) return `${count} مجموعات`;
  return `${count} مجموعة`;
}

export function formatArabicMessagesCount(count: number): string {
  if (count === 0) return "0 رسائل";
  if (count === 1) return "رسالة واحدة";
  if (count === 2) return "رسالتان";
  if (count >= 3 && count <= 10) return `${count} رسائل`;
  return `${count} رسالة`;
}

/**
 * Smart compaction rule safe for BOTH store groups AND supplier/wholesale groups:
 * Only treat another participant's message as a quiet short text inquiry when it
 * has NO media, NO merge suggestion, NO active extraction/post, and looks like short
 * text chatter (not a supplier offer with numeric pricing or wholesale units).
 */
export function isShortTextInquiry(msg: DemoMessageGroup): boolean {
  if (msg.senderRole !== "customer") return false;
  if (msg.media.length > 0) return false;
  if (msg.associationSuggestion) return false;
  if (
    msg.extractionJobStatus ||
    msg.extractionCoverage === "current" ||
    msg.postId
  ) {
    return false;
  }
  const text = msg.text.trim();
  const hasNumericPriceOffer =
    /(?:^|[^\d])\d{1,3}[,،]\d{3}(?:[^\d]|$)/.test(text) ||
    /\d+\s*(?:ريال|ر\.س|ر\.ي|دولار|ألف|الف|\$|SAR|USD)/i.test(text) ||
    /(?:سعر\s+الكرتون|سعر\s+الجملة|عرض\s+المورّد|درزن|كرتون\s*\(\d+)/.test(text);
  if (hasNumericPriceOffer) return false;
  return text.length <= 160;
}

export function createInitialGroups(): DemoSyncGroup[] {
  return [
    {
      groupJid: "12036304111@g.us",
      groupName: "عروض متجر النور — جملة",
      status: "complete",
      savedMessageCount: 11,
      importedCount: 11,
      skippedCount: 72,
      failedCount: 0,
      lastSyncedLabel: "منذ 5 دقائق",
      lastError: null,
      productAutoExtract: false,
    },
    {
      groupJid: "12036304222@g.us",
      groupName: "وصولات العطور والعود VIP",
      status: "partial",
      savedMessageCount: 2,
      importedCount: 2,
      skippedCount: 16,
      failedCount: 0,
      lastSyncedLabel: "منذ 24 دقيقة",
      lastError:
        "استورد الخادم جزءًا من السجل لأن المزامنة بلغت أقصى مدة مسموحة. المزامنة التالية تكمل من حيث توقفت.",
      productAutoExtract: true,
    },
    {
      groupJid: "12036304333@g.us",
      groupName: "موسم العيد — قسم الأحذية",
      status: "idle",
      savedMessageCount: 0,
      importedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      lastSyncedLabel: "لم تُزامن بعد",
      lastError: null,
      productAutoExtract: false,
    },
    {
      groupJid: "12036304405@g.us",
      groupName: "مستوردون الساعات والإكسسوارات — صنعاء",
      status: "failed",
      savedMessageCount: 1,
      importedCount: 1,
      skippedCount: 0,
      failedCount: 3,
      lastSyncedLabel: "منذ ساعة",
      lastError: "انقطع الاتصال مؤقتًا أثناء جلب الرسائل — أعد المحاولة الآن.",
      productAutoExtract: false,
    },
  ];
}

export function createInitialMessages(): DemoMessageGroup[] {
  return [
    // ── Group 1: عروض متجر النور — جملة ──
    {
      id: "msg-101",
      groupJid: "12036304111@g.us",
      dateBucket: "اليوم",
      timeLabel: "02:15 م",
      timestampOrder: 100,
      senderName: "إدارة متجر النور",
      senderRole: "merchant",
      bundleKind: "album",
      messageCount: 4,
      replyToQuote: "وصلت الدفعة الجديدة من الساعات الكلاسيكية 2026",
      text: "ساعة كاسيو ستانلس ستيل أصلية — متوفر اللون الفضي والأسود المطفي بعلبة إهداء كاملة.\nالسعر للجملة: 18,500 ريال · متوفر 14 قطعة والتوصيل مجاني داخل صنعاء.",
      media: [
        {
          id: "m-101-1",
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/watch-silver.jpg",
        },
        {
          id: "m-101-2",
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/watch-black.jpg",
        },
        {
          id: "m-101-3",
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/oud-box.jpg",
        },
        {
          id: "m-101-4",
          mediaType: "video",
          downloadStatus: "stored",
          url: "/demo-media/watch-silver.jpg",
          thumbnailUrl: "/demo-media/watch-black.jpg",
          durationLabel: "0:24",
        },
      ],
      associationSuggestion: null,
      extractionCoverage: "not_analyzed",
      extractionJobStatus: null,
      postId: null,
      postStatus: null,
    },
    {
      id: "msg-101b",
      groupJid: "12036304111@g.us",
      dateBucket: "اليوم",
      timeLabel: "02:04 م",
      timestampOrder: 98,
      senderName: "أبو طارق — مورّد جملة",
      senderRole: "customer",
      bundleKind: "album",
      messageCount: 2,
      text: "عرض المورّد اليوم: طقم هدايا عود فاخر بعلبة مخملية أخضر زمردي (عطر 100 مل + مبخرة + كيس إهداء رسمي).\nسعر الكرتون (12 حبة): 144,000 ريال · أقل طلب نصف كرتون (6 حبات بسعر 75,000 ريال).\nمتوفر الشحن الفوري اليوم إلى صنعاء وعدن وتعز والمكلا مع فحص قبل الاستلام وضمان الثبات لأكثر من 12 ساعة.",
      media: [
        {
          id: "m-101b-1",
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/oud-box.jpg",
        },
        {
          id: "m-101b-2",
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/oud-perfume.jpg",
        },
      ],
      associationSuggestion: null,
      extractionCoverage: "not_analyzed",
      extractionJobStatus: null,
      postId: null,
      postStatus: null,
    },
    {
      id: "msg-102",
      groupJid: "12036304111@g.us",
      dateBucket: "اليوم",
      timeLabel: "01:48 م",
      timestampOrder: 95,
      senderName: "إدارة متجر النور",
      senderRole: "merchant",
      bundleKind: "standalone",
      messageCount: 1,
      text: "دهن عود كمبودي معتّق درجة أولى — ثبات يتجاوز 12 ساعة.\nربع التولة: 12,000 ريال · نصف التولة: 22,000 ريال.",
      media: [],
      associationSuggestion: {
        id: "sug-102",
        sourceMessageId: "msg-102",
        candidateMessageId: "msg-102-media",
        reasonCode: "SAME_GROUP_SENDER_AND_TIME_ONLY_REQUIRES_REVIEW",
        secondsApart: 4,
        candidateText: "تصوير طبيعي للعبوة مع صندوق الإهداء المخملي",
        candidateMedia: [
          {
            id: "m-102-1",
            mediaType: "image",
            downloadStatus: "stored",
            url: "/demo-media/oud-perfume.jpg",
          },
          {
            id: "m-102-2",
            mediaType: "image",
            downloadStatus: "stored",
            url: "/demo-media/oud-box.jpg",
          },
        ],
      },
      extractionCoverage: "not_analyzed",
      extractionJobStatus: null,
      postId: null,
      postStatus: null,
    },
    {
      id: "msg-103",
      groupJid: "12036304111@g.us",
      dateBucket: "اليوم",
      timeLabel: "12:30 م",
      timestampOrder: 90,
      senderName: "إدارة متجر النور",
      senderRole: "merchant",
      bundleKind: "album",
      messageCount: 2,
      text: "شنطة جلد طبيعي نسائية بلون جملي كلاسيكي مع قفل ذهبي وحزام كتف إضافي.\nالسعر: 26,000 ريال · الكمية محدودة (6 قطع فقط).",
      media: [
        {
          id: "m-103-1",
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/leather-bag.jpg",
        },
        {
          id: "m-103-2",
          mediaType: "image",
          downloadStatus: "failed",
          failureReason: "NETWORK_TIMEOUT",
          recoverUrl: "/demo-media/leather-bag.jpg",
        },
      ],
      associationSuggestion: null,
      extractionCoverage: "not_analyzed",
      extractionJobStatus: null,
      postId: null,
      postStatus: null,
    },
    {
      id: "msg-103b",
      groupJid: "12036304111@g.us",
      dateBucket: "اليوم",
      timeLabel: "12:34 م",
      timestampOrder: 88,
      senderName: "سارة العامري",
      senderRole: "customer",
      bundleKind: "standalone",
      messageCount: 1,
      text: "لو سمحت هل يتوفر اللون الأسود من شنطة الجلد؟ وهل يمكن الحجز لثلاث قطع؟",
      media: [],
      associationSuggestion: null,
      extractionCoverage: "not_analyzed",
      extractionJobStatus: null,
      postId: null,
      postStatus: null,
    },
    {
      id: "msg-104",
      groupJid: "12036304111@g.us",
      dateBucket: "اليوم",
      timeLabel: "11:12 ص",
      timestampOrder: 85,
      senderName: "إدارة متجر النور",
      senderRole: "merchant",
      bundleKind: "standalone",
      messageCount: 1,
      text: "قائمة أسعار الجملة المحدّثة لشهر نوفمبر مع تسجيل صوتي يوضح خصم الكميات للطلبات فوق 10 قطع.",
      media: [
        {
          id: "m-104-1",
          mediaType: "document",
          downloadStatus: "stored",
          fileName: "قائمة_أسعار_الجملة_نوفمبر.pdf",
          sizeLabel: "1.4 MB",
        },
        {
          id: "m-104-2",
          mediaType: "audio",
          downloadStatus: "stored",
          durationLabel: "0:42",
          fileName: "توضيح خصم الكميات",
        },
      ],
      associationSuggestion: null,
      extractionCoverage: "not_analyzed",
      extractionJobStatus: null,
      postId: null,
      postStatus: null,
    },
    {
      id: "msg-105",
      groupJid: "12036304111@g.us",
      dateBucket: "اليوم",
      timeLabel: "10:05 ص",
      timestampOrder: 80,
      senderName: "خالد المنصوري",
      senderRole: "customer",
      bundleKind: "standalone",
      messageCount: 1,
      text: "السلام عليكم، هل يتوفر مقاس 42 من الحذاء الأبيض؟ وهل يوجد توصيل إلى تعز؟",
      media: [],
      associationSuggestion: null,
      extractionCoverage: "not_analyzed",
      extractionJobStatus: null,
      postId: null,
      postStatus: null,
    },
    {
      id: "msg-106",
      groupJid: "12036304111@g.us",
      dateBucket: "أمس",
      timeLabel: "08:40 م",
      timestampOrder: 70,
      senderName: "إدارة متجر النور",
      senderRole: "merchant",
      bundleKind: "bundle",
      messageCount: 2,
      text: "ساعة كاسيو ستانلس فضي — إصدار محدود مع ضمان سنة كاملة.\nالسعر: 19,000 ريال.",
      media: [
        {
          id: "m-106-1",
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/watch-silver.jpg",
        },
      ],
      associationSuggestion: null,
      extractionCoverage: "current",
      extractedProductName: "ساعة كاسيو ستانلس فضي — 19,000 ريال",
      extractionJobStatus: null,
      postId: null,
      postStatus: null,
    },
    {
      id: "msg-107",
      groupJid: "12036304111@g.us",
      dateBucket: "أمس",
      timeLabel: "06:15 م",
      timestampOrder: 65,
      senderName: "إدارة متجر النور",
      senderRole: "merchant",
      bundleKind: "bundle",
      messageCount: 3,
      text: "باقة عطر العود الملكي مع صندوق مخملي أخضر زمردي — مناسب للهدايا.\nالسعر الخاص: 29,500 ريال.",
      media: [
        {
          id: "m-107-1",
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/oud-perfume.jpg",
        },
        {
          id: "m-107-2",
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/oud-box.jpg",
        },
      ],
      associationSuggestion: null,
      extractionCoverage: "changed",
      extractedProductName: "باقة عطر العود الملكي",
      extractionJobStatus: null,
      postId: "post-442",
      postStatus: "review",
      postPreviewTitle: "عرض خاص: باقة عطر العود الملكي مع علبة الإهداء",
    },
    {
      id: "msg-108",
      groupJid: "12036304111@g.us",
      dateBucket: "أمس",
      timeLabel: "04:05 م",
      timestampOrder: 60,
      senderName: "إدارة متجر النور",
      senderRole: "merchant",
      bundleKind: "album",
      messageCount: 2,
      text: "حذاء رياضي جلد أبيض مريح للاستخدام اليومي — متوفر مقاسات 40 إلى 44.\nالسعر: 16,000 ريال.",
      media: [
        {
          id: "m-108-1",
          mediaType: "image",
          downloadStatus: "pending",
          recoverUrl: "/demo-media/sneakers-white.jpg",
        },
      ],
      associationSuggestion: null,
      extractionCoverage: "not_analyzed",
      extractionJobStatus: "waiting_media",
      postId: null,
      postStatus: null,
    },
    {
      id: "msg-109",
      groupJid: "12036304111@g.us",
      dateBucket: "قبل 3 أسابيع",
      timeLabel: "03:20 م",
      timestampOrder: 40,
      senderName: "إدارة متجر النور",
      senderRole: "merchant",
      bundleKind: "album",
      messageCount: 2,
      text: "سنيكرز أبيض كلاسيكي — بقي 3 مقاسات فقط (41، 42، 43) بسعر تصفية 13,500 ريال.",
      media: [
        {
          id: "m-109-1",
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/sneakers-white.jpg",
        },
        {
          id: "m-109-2",
          mediaType: "image",
          downloadStatus: "failed",
          failureReason: "WHATSAPP_MEDIA_EXPIRED_UPSTREAM",
        },
      ],
      associationSuggestion: null,
      extractionCoverage: "not_analyzed",
      extractionJobStatus: null,
      postId: null,
      postStatus: null,
    },

    // ── Group 2: وصولات العطور والعود VIP ──
    {
      id: "msg-201",
      groupJid: "12036304222@g.us",
      dateBucket: "اليوم",
      timeLabel: "01:10 م",
      timestampOrder: 98,
      senderName: "قسم العطور VIP",
      senderRole: "merchant",
      bundleKind: "bundle",
      messageCount: 2,
      text: "وصل حديثًا: طقم العود الملكي الزمردي 100 مل + علبة إهداء فاخرة.\nالسعر: 34,000 ريال · جاهز للشحن الفوري.",
      media: [
        {
          id: "m-201-1",
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/oud-box.jpg",
        },
        {
          id: "m-201-2",
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/oud-perfume.jpg",
        },
      ],
      associationSuggestion: null,
      extractionCoverage: "not_analyzed",
      extractionJobStatus: "processing",
      postId: null,
      postStatus: null,
    },
    {
      id: "msg-202",
      groupJid: "12036304222@g.us",
      dateBucket: "أمس",
      timeLabel: "09:25 م",
      timestampOrder: 75,
      senderName: "قسم العطور VIP",
      senderRole: "merchant",
      bundleKind: "standalone",
      messageCount: 1,
      text: "تم اعتماد العرض الأسبوعي للعود الكمبودي بخصم 15% حتى نهاية الأسبوع.",
      media: [],
      associationSuggestion: {
        id: "sug-202",
        sourceMessageId: "msg-202",
        candidateMessageId: "msg-202-img",
        reasonCode: "WHATSAPP_REPLY_REFERENCE_REQUIRES_REVIEW",
        secondsApart: 12,
        candidateText: "صورة العرض المعتمدة للنشر",
        candidateMedia: [
          {
            id: "m-202-1",
            mediaType: "image",
            downloadStatus: "stored",
            url: "/demo-media/oud-perfume.jpg",
          },
        ],
      },
      extractionCoverage: "not_analyzed",
      extractionJobStatus: null,
      postId: null,
      postStatus: null,
    },

    // ── Group 4: مستوردون الساعات والإكسسوارات — صنعاء (failed sync recovery demo) ──
    {
      id: "msg-401",
      groupJid: "12036304405@g.us",
      dateBucket: "أمس",
      timeLabel: "05:40 م",
      timestampOrder: 62,
      senderName: "مستوردون الساعات — صنعاء",
      senderRole: "customer",
      bundleKind: "standalone",
      messageCount: 1,
      text: "وصول دفعة ساعات كلاسيك ستانلس جملة — سعر الدرزن (12 ساعة): 185,000 ريال · متوفر الفضي والأسود.",
      media: [
        {
          id: "m-401-1",
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/watch-silver.jpg",
        },
      ],
      associationSuggestion: null,
      extractionCoverage: "not_analyzed",
      extractionJobStatus: null,
      postId: null,
      postStatus: null,
    },
  ];
}

export function createFailedGroupRecoveredMessages(): DemoMessageGroup[] {
  return [
    {
      id: "msg-402",
      groupJid: "12036304405@g.us",
      dateBucket: "اليوم",
      timeLabel: "الآن",
      timestampOrder: 109,
      senderName: "مستورد الساعات — باب اليمن",
      senderRole: "customer",
      bundleKind: "album",
      messageCount: 2,
      text: "وصول دفعة ساعات رولكس كوبي درجة أولى مينا أخضر وأسود مع علبة فاخرة.\nسعر الدرزن: 192,000 ريال · متاح الفحص والمعاينة في المحل.",
      media: [
        {
          id: "m-402-1",
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/watch-black.jpg",
        },
        {
          id: "m-402-2",
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/watch-silver.jpg",
        },
      ],
      associationSuggestion: null,
      extractionCoverage: "not_analyzed",
      extractionJobStatus: null,
      postId: null,
      postStatus: null,
    },
  ];
}

export function createShoeGroupImportedMessages(): DemoMessageGroup[] {
  return [
    {
      id: "msg-301",
      groupJid: "12036304333@g.us",
      dateBucket: "اليوم",
      timeLabel: "الآن",
      timestampOrder: 105,
      senderName: "قسم الأحذية",
      senderRole: "merchant",
      bundleKind: "album",
      messageCount: 2,
      text: "تشكيلة العيد الجديدة — سنيكرز أبيض جلد طبيعي نعل مريح.\nالمقاسات: 40–45 · السعر: 17,500 ريال.",
      media: [
        {
          id: "m-301-1",
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/sneakers-white.jpg",
        },
      ],
      associationSuggestion: null,
      extractionCoverage: "not_analyzed",
      extractionJobStatus: null,
      postId: null,
      postStatus: null,
    },
  ];
}

export function createGenericGroupImportedMessages(
  groupJid: string,
  groupName: string,
): DemoMessageGroup[] {
  const safeId = groupJid.replace(/[^a-zA-Z0-9]/g, "").slice(-6);
  return [
    {
      id: `msg-gen-${safeId}-1`,
      groupJid,
      dateBucket: "اليوم",
      timeLabel: "الآن",
      timestampOrder: 108,
      senderName: `إدارة ${groupName.slice(0, 22)}`,
      senderRole: "merchant",
      bundleKind: "album",
      messageCount: 2,
      text: `وصول دفعة جديدة في ${groupName} — تشكيلة مختارة بجودة ممتازة وأسعار جملة.\nالكمية محدودة والطلب متاح مباشرة عبر الواتساب.`,
      media: [
        {
          id: `m-gen-${safeId}-1`,
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/leather-bag.jpg",
        },
        {
          id: `m-gen-${safeId}-2`,
          mediaType: "image",
          downloadStatus: "stored",
          url: "/demo-media/watch-silver.jpg",
        },
      ],
      associationSuggestion: null,
      extractionCoverage: "not_analyzed",
      extractionJobStatus: null,
      postId: null,
      postStatus: null,
    },
    {
      id: `msg-gen-${safeId}-2`,
      groupJid,
      dateBucket: "اليوم",
      timeLabel: "منذ 18 د",
      timestampOrder: 94,
      senderName: "عميل مستفسر",
      senderRole: "customer",
      bundleKind: "standalone",
      messageCount: 1,
      text: "السلام عليكم، هل يتوفر توصيل للمحافظات وكم أقل كمية للجملة؟",
      media: [],
      associationSuggestion: null,
      extractionCoverage: "not_analyzed",
      extractionJobStatus: null,
      postId: null,
      postStatus: null,
    },
  ];
}

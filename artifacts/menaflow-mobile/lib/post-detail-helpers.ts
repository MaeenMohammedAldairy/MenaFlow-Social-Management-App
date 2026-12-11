import type { LucideIconName } from "@/components/LucideIcon";
import type { Channel, Post } from "@/context/StudioContext";

type ThemeColors = {
  facebook: string;
  instagram: string;
  green: string;
  greenSoft: string;
  blue: string;
  blueSoft: string;
  warning: string;
  warningSoft: string;
  destructive: string;
  destructiveSoft: string;
  accent: string;
  border: string;
  accentForeground: string;
  secondary: string;
  mutedForeground: string;
};
import {
  canVerifyFacebookOutcome,
  mediaPreviewUrl,
  mediaUrlForApp,
  postMediaType,
  postReadiness,
  whatsappMediaIdFromUrl,
} from "@/lib/content-utils";
import { formatArabicNumber } from "@/lib/formatting";

export const SOURCE_LABELS: Record<string, string> = {
  whatsapp: "رسالة واتساب",
  meta_import: "منشور مستورد من ميتا",
  product: "منتج من الكتالوج",
  extraction: "مستخرج من رسالة",
  order: "طلب",
  publication: "نشر",
  manual: "إنشاء يدوي",
};

export const PUBLISH_STATUS_LABELS: Record<string, string> = {
  published: "تم النشر",
  failed: "تعذّر النشر",
  unknown: "غير مؤكد",
  publishing: "جارٍ النشر",
  scheduled: "مجدول",
  skipped: "لم يُرسل",
};

export type MetricKey =
  | "likes"
  | "comments"
  | "shares"
  | "saves"
  | "reach"
  | "impressions"
  | "clicks";

export const METRIC_ROWS: ReadonlyArray<{
  key: MetricKey;
  label: string;
  icon: LucideIconName;
}> = [
  { key: "likes", label: "إعجاب", icon: "heart" },
  { key: "comments", label: "تعليق", icon: "message-circle" },
  { key: "shares", label: "مشاركة", icon: "share-2" },
  { key: "saves", label: "حفظ", icon: "save" },
  { key: "reach", label: "وصول", icon: "users" },
  { key: "impressions", label: "ظهور", icon: "eye" },
  { key: "clicks", label: "نقرة", icon: "link-2" },
];

export type MetaChannel = Extract<Channel, "facebook" | "instagram">;

export type ChannelPublishResult = {
  channel: MetaChannel;
  status: string;
  url: string | null;
  reason: unknown;
};

export type StatusTone = "amber" | "green" | "muted" | "blue" | "red";

export function isMetaChannel(channel: Channel): channel is MetaChannel {
  return channel === "facebook" || channel === "instagram";
}

export function channelResults(post: Post): ChannelPublishResult[] {
  return post.channels.filter(isMetaChannel).flatMap((channel) => {
    const result = post.publishResults?.[channel];
    if (!result || typeof result !== "object") return [];
    const record = result as Record<string, unknown>;
    if (typeof record.status !== "string") return [];
    return [
      {
        channel,
        status: record.status,
        url:
          typeof record.url === "string" && record.url.startsWith("https://")
            ? record.url
            : null,
        reason: record.reason,
      },
    ];
  });
}

export function publishStatusLabel(status: string): string {
  return PUBLISH_STATUS_LABELS[status] ?? status;
}

export function readinessMessageFor(post: Post): string | null {
  const { hasText, hasMedia } = postReadiness(post);
  if (!hasText && !hasMedia) {
    return "أضف نصاً وأرفق وسيطاً واحداً على الأقل قبل الاعتماد أو النشر.";
  }
  if (!hasText) return "أضف نصاً للمنشور قبل اعتماده أو نشره.";
  if (!hasMedia)
    return "أرفق وسيطاً واحداً على الأقل قبل اعتماد المنشور أو نشره.";
  return null;
}

/**
 * The image a media slot can actually render. Videos only get a real thumbnail
 * when one was generated; the raw file must never reach `<Image>` or it flips
 * into a permanent error state.
 */
export function mediaThumbnail(
  post: Post,
  mediaUrl: string,
  index: number,
  previewUrls: Record<string, string>,
): string | null {
  if (postMediaType(post, mediaUrl) === "image") {
    return mediaPreviewUrl(
      mediaUrl,
      post.mediaPreviewUrls?.[index],
      previewUrls,
    );
  }
  const mediaId = whatsappMediaIdFromUrl(mediaUrl);
  const thumbnail =
    (mediaId ? previewUrls[`${mediaId}:thumbnail`] : undefined) ??
    post.mediaPreviewUrls?.[index];
  return thumbnail ? mediaUrlForApp(thumbnail) : null;
}

/** The original (not thumbnail) URL for the full-screen viewer. */
export function fullMediaUrl(
  mediaUrl: string,
  previewUrls: Record<string, string>,
): string {
  const mediaId = whatsappMediaIdFromUrl(mediaUrl);
  return mediaUrlForApp(
    (mediaId ? previewUrls[mediaId] : undefined) ?? mediaUrl,
  );
}

export function instagramBody(post: Post): string | null {
  const body = post.metadata?.instagramBody;
  if (typeof body !== "string") return null;
  const trimmed = body.trim();
  return trimmed && trimmed !== post.body.trim() ? trimmed : null;
}

export function importedPermalink(post: Post): string | null {
  const url = post.metadata?.permalinkUrl;
  return typeof url === "string" && url.startsWith("https://") ? url : null;
}

export function isUnknownFacebook(post: Post): boolean {
  const result = post.publishResults?.facebook;
  return canVerifyFacebookOutcome(
    post.status,
    result && typeof result === "object"
      ? (result as Record<string, unknown>).status
      : null,
  );
}

export function hexColorForChannel(
  channel: Channel,
  colors: ThemeColors,
): string {
  if (channel === "facebook") return colors.facebook;
  if (channel === "instagram") return colors.instagram;
  return colors.green;
}

export function statusStripTheme(
  tone: StatusTone,
  colors: ThemeColors,
) {
  const map = {
    red: {
      icon: "alert-circle" as const,
      backgroundColor: colors.destructiveSoft,
      borderColor: colors.destructive,
      foregroundColor: colors.destructive,
    },
    amber: {
      icon: "clock" as const,
      backgroundColor: colors.warningSoft,
      borderColor: colors.warning,
      foregroundColor: colors.warning,
    },
    green: {
      icon: "check-circle" as const,
      backgroundColor: colors.accent,
      borderColor: colors.border,
      foregroundColor: colors.accentForeground,
    },
    blue: {
      icon: "send" as const,
      backgroundColor: colors.blueSoft,
      borderColor: colors.border,
      foregroundColor: colors.blue,
    },
    muted: {
      icon: "info" as const,
      backgroundColor: colors.secondary,
      borderColor: colors.border,
      foregroundColor: colors.mutedForeground,
    },
  } as const;
  return map[tone];
}

export function publishResultTone(
  status: string,
  colors: ThemeColors,
  options?: { interrupted?: boolean },
) {
  const interrupted = options?.interrupted === true;
  const published = status === "published";
  const pending = !interrupted && (status === "publishing" || status === "scheduled");
  const tone = published
    ? colors.green
    : pending
      ? colors.blue
      : status === "unknown" || status === "skipped" || interrupted
        ? colors.warning
        : colors.destructive;
  const backgroundColor = published
    ? colors.greenSoft
    : pending
      ? colors.blueSoft
      : status === "unknown" || status === "skipped" || interrupted
        ? colors.warningSoft
        : colors.destructiveSoft;
  const icon: LucideIconName = published
    ? "check"
    : pending
      ? "clock"
      : status === "unknown" || status === "skipped" || interrupted
        ? "help-circle"
        : "alert-circle";
  return { tone, backgroundColor, icon, published, pending, interrupted };
}

// A real thumbnail when one was already generated for a video. Falls back to
// null (icon placeholder) rather than the raw video file, which <Image>
// cannot render and would flip into a permanent error state.
export function videoThumbnailUrl(
  post: Post,
  mediaUrl: string,
  index: number,
  mediaPreviewUrls: Record<string, string>,
): string | null {
  const mediaId = whatsappMediaIdFromUrl(mediaUrl);
  const thumbnail =
    (mediaId ? mediaPreviewUrls[`${mediaId}:thumbnail`] : undefined) ??
    post.mediaPreviewUrls?.[index] ??
    null;
  return thumbnail ? mediaUrlForApp(thumbnail) : null;
}

export type ViewableMediaItem = { key: string; uri: string; originalUrl: string; label: string };

export function buildViewableMedia(
  post: Post,
  mediaUrls: string[],
  previewUrls: Record<string, string>,
  failedMediaUrls: ReadonlySet<string>,
): ViewableMediaItem[] {
  return mediaUrls.flatMap((mediaUrl, index) => {
    const mediaType = postMediaType(post, mediaUrl);
    const thumbnail = mediaThumbnail(post, mediaUrl, index, previewUrls);
    if (!thumbnail || failedMediaUrls.has(thumbnail)) return [];
    const originalUrl = fullMediaUrl(mediaUrl, previewUrls);
    return [
      {
        key: `${mediaUrl}-${index}`,
        uri: mediaType === "image" ? originalUrl : thumbnail,
        originalUrl,
        label: `${mediaType === "video" ? "صورة مصغرة للفيديو" : "صورة"} ${formatArabicNumber(index + 1)} من ${formatArabicNumber(mediaUrls.length)}`,
      },
    ];
  });
}

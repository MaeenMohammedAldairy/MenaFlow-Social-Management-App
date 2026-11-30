import type { Channel, Post } from "@/context/StudioContext";

/**
 * Pre-flight: the reason *before* the failure.
 *
 * Every rule here mirrors a rejection the server actually returns, so the
 * client can warn (or block) before the merchant taps publish and learns the
 * same thing from a failed result:
 *
 * | Rule | Server source |
 * |---|---|
 * | instagram needs media | `INSTAGRAM_MEDIA_REQUIRED` in `meta-publishing.ts` |
 * | instagram carousel 2–10 | `INSTAGRAM_CAROUSEL_REQUIRES_2_TO_10_ITEMS` |
 * | instagram media type | `INSTAGRAM_MEDIA_TYPE_UNSUPPORTED` |
 * | instagram video must be MP4 | `INSTAGRAM_VIDEO_MP4_REQUIRED` |
 * | instagram caption 2200 | caption is `.slice(0, 2200)` — silent truncation, so warn |
 * | facebook needs a supported photo/video | `FACEBOOK_NO_SUPPORTED_MEDIA` |
 * | facebook omits unsupported media | `FACEBOOK_UNSUPPORTED_MEDIA_OMITTED:N` — warn |
 * | text required | `POST_TEXT_REQUIRED` in `post-readiness.ts` |
 *
 * Deliberately NOT here: the old "PNG needs JPEG" block. The server now
 * serves instagram images through the `instagram-jpeg` signed-URL variant, so
 * PNG is converted server-side and is not a rejection. Warning about it would
 * be a false alarm.
 *
 * Media facts come from `post.metadata.sourceMedia` (WhatsApp-sourced posts).
 * When a post has no per-media facts (manual/product posts), mime-based
 * checks are skipped rather than guessed — a wrong block is worse than a
 * missing warning.
 */

export type MetaChannel = Extract<Channel, "facebook" | "instagram">;

/**
 * Structurally-typed subject: a `Post` satisfies it, and so does a composer
 * draft that has not been saved yet. Widening to this shape is what lets the
 * composer run the *same* rules as the queue instead of duplicating them.
 */
export interface PreflightSubject {
  title?: string;
  body?: string;
  channels?: string[];
  status?: string;
  sourceType?: string;
  mediaUrls?: string[];
  metadata?: Record<string, unknown>;
  publishResults?: Record<string, unknown>;
}

export const INSTAGRAM_CAPTION_LIMIT = 2200;
export const INSTAGRAM_MAX_MEDIA = 10;

export type PreflightSeverity = "block" | "warn";

export interface PreflightIssue {
  id:
    | "no_text"
    | "no_media"
    | "too_many_media"
    | "unsupported_type"
    | "video_not_mp4"
    | "caption_long"
    | "facebook_no_supported_media"
    | "facebook_omitted_media"
    | "text_only";
  severity: PreflightSeverity;
  channel: MetaChannel;
  title: string;
  detail: string;
}

type MediaFact = {
  mediaType: string;
  mimeType: string | null;
};

/** Per-media facts keyed by media id, from WhatsApp source metadata. */
function mediaFactsById(post: PreflightSubject): Map<string, MediaFact> {
  const facts = new Map<string, MediaFact>();
  const sourceMedia = post.metadata?.sourceMedia;
  if (!Array.isArray(sourceMedia)) return facts;
  for (const item of sourceMedia) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string") continue;
    facts.set(record.id, {
      mediaType:
        typeof record.mediaType === "string" ? record.mediaType : "image",
      mimeType:
        typeof record.mimeType === "string"
          ? record.mimeType.toLowerCase()
          : null,
    });
  }
  return facts;
}

/**
 * Resolve one media url to its facts. Falls back to the same heuristic as
 * `postMediaType` (unknown → image) and leaves mimeType unknown (null) when
 * the post carries no facts, so mime checks skip instead of guessing.
 */
function mediaFactFor(
  post: PreflightSubject,
  mediaUrl: string,
  facts: Map<string, MediaFact>,
): MediaFact {
  const known = facts.get(mediaUrl);
  if (known) return known;
  // WhatsApp media ids appear in the public-media URL path; the stored
  // mediaUrls are those ids, so a direct lookup usually hits. When it does
  // not, treat as image with unknown mime.
  return { mediaType: "image", mimeType: null };
}

function captionFor(post: PreflightSubject, channel: MetaChannel): string {
  const instagramBody = post.metadata?.instagramBody;
  if (
    channel === "instagram" &&
    typeof instagramBody === "string" &&
    instagramBody.trim()
  ) {
    return instagramBody;
  }
  return post.body || post.title || "";
}

function hasText(post: PreflightSubject): boolean {
  const body = post.body?.trim() ?? "";
  const title = post.title?.trim() ?? "";
  return post.sourceType === "whatsapp" ? Boolean(body) : Boolean(body || title);
}

export function preflightIssues(
  post: PreflightSubject,
  selected: MetaChannel[],
): PreflightIssue[] {
  const issues: PreflightIssue[] = [];
  const mediaUrls = post.mediaUrls ?? [];
  const facts = mediaFactsById(post);
  const mediaFacts = mediaUrls.map((url) => mediaFactFor(post, url, facts));

  if (!hasText(post)) {
    for (const channel of selected) {
      issues.push({
        id: "no_text",
        severity: "block",
        channel,
        title: "لا يوجد نص للمنشور",
        detail: "أضف نصاً قبل النشر — الخادم يرفض المنشورات الفارغة.",
      });
    }
  }

  if (selected.includes("instagram")) {
    if (mediaUrls.length === 0) {
      issues.push({
        id: "no_media",
        severity: "block",
        channel: "instagram",
        title: "إنستغرام لا ينشر بدون وسائط",
        detail: "أرفق صورة أو فيديو واحداً على الأقل.",
      });
    } else {
      if (mediaUrls.length > INSTAGRAM_MAX_MEDIA) {
        issues.push({
          id: "too_many_media",
          severity: "block",
          channel: "instagram",
          title: `ألبوم إنستغرام يقبل ${INSTAGRAM_MAX_MEDIA} وسائط كحد أقصى`,
          detail: `لديك ${mediaUrls.length} وسائط — احذف الزائد قبل النشر.`,
        });
      }
      if (
        mediaFacts.some(
          (fact) => fact.mediaType !== "image" && fact.mediaType !== "video",
        )
      ) {
        issues.push({
          id: "unsupported_type",
          severity: "block",
          channel: "instagram",
          title: "نوع وسيط غير مدعوم على إنستغرام",
          detail: "إنستغرام يقبل الصور والفيديو فقط — احذف الملف غير المدعوم.",
        });
      }
      if (
        mediaFacts.some(
          (fact) =>
            fact.mediaType === "video" &&
            fact.mimeType !== null &&
            fact.mimeType !== "video/mp4",
        )
      ) {
        issues.push({
          id: "video_not_mp4",
          severity: "block",
          channel: "instagram",
          title: "فيديو إنستغرام يجب أن يكون MP4",
          detail: "حوّل الفيديو إلى MP4 قبل النشر.",
        });
      }
    }
    const caption = captionFor(post, "instagram");
    if (caption.length > INSTAGRAM_CAPTION_LIMIT) {
      issues.push({
        id: "caption_long",
        severity: "warn",
        channel: "instagram",
        title: `النص أطول من حد إنستغرام (${INSTAGRAM_CAPTION_LIMIT} حرفاً)`,
        detail: "الزائد يُقتطع تلقائياً عند النشر — قصّره الآن إن أردت التحكم.",
      });
    }
  }

  if (selected.includes("facebook")) {
    if (mediaUrls.length === 0) {
      issues.push({
        id: "text_only",
        severity: "warn",
        channel: "facebook",
        title: "منشور نصي",
        detail: "فيسبوك ينشر النص وحده، لكن التفاعل يقل بلا صورة.",
      });
    } else {
      // Mirror `selectFacebookPhotoMedia`: JPEG/PNG photos (max 10), or a
      // single MP4 video. Anything else is omitted; if nothing is supported
      // the publish fails outright.
      const supportedPhotos = mediaFacts.filter(
        (fact) =>
          fact.mediaType === "image" &&
          (fact.mimeType === null ||
            fact.mimeType === "image/jpeg" ||
            fact.mimeType === "image/png"),
      );
      const singleMp4 =
        mediaFacts.length === 1 &&
        mediaFacts[0]?.mediaType === "video" &&
        (mediaFacts[0]?.mimeType === null ||
          mediaFacts[0]?.mimeType === "video/mp4");
      const hasUnknownMime = mediaFacts.some((fact) => fact.mimeType === null);
      if (supportedPhotos.length === 0 && !singleMp4 && !hasUnknownMime) {
        issues.push({
          id: "facebook_no_supported_media",
          severity: "block",
          channel: "facebook",
          title: "لا توجد وسائط متوافقة مع فيسبوك",
          detail:
            "فيسبوك يقبل صور JPEG/PNG أو فيديو MP4 واحداً — استبدل الوسائط الحالية.",
        });
      } else if (!hasUnknownMime) {
        const omitted =
          mediaUrls.length -
          Math.min(supportedPhotos.length, 10) -
          (singleMp4 ? 1 : 0);
        if (omitted > 0) {
          issues.push({
            id: "facebook_omitted_media",
            severity: "warn",
            channel: "facebook",
            title: `${omitted} وسائط لن تُرفق على فيسبوك`,
            detail:
              "ألبوم فيسبوك يقبل صور JPEG/PNG فقط — الوسائط غير المدعومة تُحذف من المنشور.",
          });
        }
      }
    }
  }

  return issues;
}

export function blockingIssues(issues: PreflightIssue[]): PreflightIssue[] {
  return issues.filter((issue) => issue.severity === "block");
}

/**
 * Channels that still need a publish attempt. A channel that already
 * published is never retried — the API answers 409 — so a partial failure
 * retries only its failed/unknown channels.
 */
export function retryChannels(post: Post): MetaChannel[] {
  return post.channels.filter((channel): channel is MetaChannel => {
    if (channel !== "facebook" && channel !== "instagram") return false;
    const result = post.publishResults?.[channel];
    if (!result || typeof result !== "object") return true;
    const status = (result as Record<string, unknown>).status;
    return status !== "published";
  });
}

export type ChannelState = "published" | "failed" | "pending" | "idle";

/** One honest word per channel — never colour alone. */
export function channelStateLabel(
  post: Post,
  channel: MetaChannel,
): { text: string; state: ChannelState } {
  const result = post.publishResults?.[channel];
  const status =
    result && typeof result === "object"
      ? (result as Record<string, unknown>).status
      : undefined;
  if (status === "published") return { text: "نُشر", state: "published" };
  if (status === "failed") return { text: "فشل", state: "failed" };
  if (status === "unknown" || status === "publishing")
    return { text: "جارٍ", state: "pending" };
  if (post.status === "approved") return { text: "جاهز", state: "idle" };
  if (post.status === "scheduled") return { text: "مجدول", state: "idle" };
  if (post.status === "draft") return { text: "مسودة", state: "idle" };
  return { text: "بانتظار النشر", state: "idle" };
}

/** Decision queue: review + failed, in the same priority the list uses. */
export function decisionQueue(posts: Post[]): Post[] {
  const priority: Record<string, number> = {
    review: 0,
    failed: 1,
    scheduled: 2,
    publishing: 3,
    approved: 4,
    draft: 5,
    published: 6,
  };
  return posts
    .filter((post) => post.status === "review" || post.status === "failed")
    .sort(
      (left, right) =>
        (priority[left.status] ?? 99) - (priority[right.status] ?? 99) ||
        Date.parse(right.createdAt) - Date.parse(left.createdAt),
    );
}

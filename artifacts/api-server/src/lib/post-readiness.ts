import { INSTAGRAM_CAPTION_LIMIT } from "./product-post-text.ts";

export type PostReadinessIssue =
  | "POST_TEXT_REQUIRED"
  | "POST_TEXT_TOO_LONG_FOR_INSTAGRAM"
  | "POST_MEDIA_REQUIRED"
  | "POST_MEDIA_UNAVAILABLE"
  | "POST_MEDIA_INCOMPLETE";

export function postReadinessMessage(
  issue: PostReadinessIssue,
  details?: { instagramCaptionLength?: number },
): string {
  switch (issue) {
    case "POST_TEXT_REQUIRED":
      return "أضف نصاً للمنشور قبل اعتماده أو نشره.";
    case "POST_TEXT_TOO_LONG_FOR_INSTAGRAM": {
      const excess =
        typeof details?.instagramCaptionLength === "number"
          ? ` (تجاوزت الحد بـ ${details.instagramCaptionLength - INSTAGRAM_CAPTION_LIMIT} حرفاً)`
          : "";
      return `نص إنستغرام يتجاوز الحد الأقصى ${INSTAGRAM_CAPTION_LIMIT} حرفاً${excess}. اختصر النص أو أزل إنستغرام من القنوات.`;
    }
    case "POST_MEDIA_REQUIRED":
      return "إنستغرام يتطلب صورة أو فيديو واحداً على الأقل قبل اعتماده أو نشره.";
    case "POST_MEDIA_UNAVAILABLE":
      return "هناك وسيط غير محفوظ أو غير متاح في مساحة العمل.";
    case "POST_MEDIA_INCOMPLETE":
      return "لم يكتمل تحميل وسائط المصدر أو لا يطابق العدد المتوقع.";
  }
}

export function instagramCaptionForPost(input: {
  title: string;
  body: string;
  sourceType: string;
  instagramBody?: string;
}): string {
  const override =
    typeof input.instagramBody === "string" ? input.instagramBody.trim() : "";
  if (override) return override;
  return input.sourceType === "whatsapp"
    ? input.body.trim()
    : input.body.trim() || input.title.trim();
}

export function postReadinessIssue(input: {
  title: string;
  body: string;
  sourceType: string;
  mediaUrls: string[];
  availableMediaIds: ReadonlySet<string>;
  /** Target channels. Unknown/omitted defaults to requiring Instagram-safe media. */
  channels?: readonly string[];
  instagramBody?: string;
  sourceMediaComplete?: boolean;
  expectedMediaCount?: number;
  removedSourceMediaIds?: string[];
}): PostReadinessIssue | null {
  const text = input.sourceType === "whatsapp"
    ? input.body.trim()
    : input.body.trim() || input.title.trim();
  if (!text) return "POST_TEXT_REQUIRED";

  const channels = input.channels ?? ["instagram"];
  const targetsInstagram = channels.includes("instagram");
  if (targetsInstagram) {
    const caption = instagramCaptionForPost(input);
    if (caption.length > INSTAGRAM_CAPTION_LIMIT) {
      return "POST_TEXT_TOO_LONG_FOR_INSTAGRAM";
    }
    if (input.mediaUrls.length === 0) return "POST_MEDIA_REQUIRED";
  }

  if (input.mediaUrls.length > 0) {
    if (
      input.sourceType === "whatsapp" &&
      input.mediaUrls.some((mediaUrl) => /^https?:\/\//i.test(mediaUrl))
    ) {
      return "POST_MEDIA_UNAVAILABLE";
    }
    const localMediaIds = input.mediaUrls.filter(
      (mediaUrl) => !/^https?:\/\//i.test(mediaUrl),
    );
    if (localMediaIds.some((mediaId) => !input.availableMediaIds.has(mediaId))) {
      return "POST_MEDIA_UNAVAILABLE";
    }
  }

  if (input.sourceMediaComplete === false) return "POST_MEDIA_INCOMPLETE";
  if (typeof input.expectedMediaCount === "number") {
    const removedMediaIds = new Set(input.removedSourceMediaIds ?? []);
    const remainingExpectedCount = Math.max(
      0,
      input.expectedMediaCount - removedMediaIds.size,
    );
    if (remainingExpectedCount > input.mediaUrls.length) {
      return "POST_MEDIA_INCOMPLETE";
    }
  }
  return null;
}

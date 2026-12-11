import type { Channel, Post } from "@/context/StudioContext";

export type PostEditChannel = Extract<Channel, "facebook" | "instagram">;

export type PostEditDraft = {
  postId: string;
  baseUpdatedAt: string | null;
  title: string;
  body: string;
  channels: PostEditChannel[];
  /** Canonical media ids, never short-lived signed URLs. */
  mediaUrls: string[];
  mediaTypes: Record<string, string>;
  scheduleEnabled: boolean;
  scheduleDate: string;
  scheduleTime: string;
  savedAt: string;
};

const EDITABLE_CHANNELS = new Set<PostEditChannel>(["facebook", "instagram"]);

export function postEditDraftStorageKey(
  workspaceId: string | null | undefined,
  postId: string,
): string {
  const workspace = workspaceId?.trim() || "default";
  return `menaflow:post-edit-draft:${workspace}:${postId.trim()}`;
}

/** Turn signed product/WhatsApp media URLs into stable workspace media ids. */
export function canonicalPostMediaId(value: string): string {
  const input = value.trim();
  if (!input) return "";
  try {
    const url = new URL(input);
    const match = url.pathname.match(
      /^\/api\/social\/(?:products|whatsapp)\/public-media\/([^/]+)$/,
    );
    if (match) return decodeURIComponent(match[1]!);
  } catch {
    // Media ids are allowed as-is; invalid URL-shaped input is handled by the API.
  }
  return input;
}

export function canonicalPostMediaUrls(values: readonly string[]): string[] {
  return values
    .map(canonicalPostMediaId)
    .filter(Boolean)
    .filter((value, index, all) => all.indexOf(value) === index);
}

export function isProductMediaId(value: string): boolean {
  return /^product-media-(?:image|video)-[a-f0-9]{16}-[a-f0-9-]{36}-(?:jpg|png|webp|heic|heif|mp4|mov)$/.test(
    canonicalPostMediaId(value),
  );
}

export function mediaTypeFromProductId(value: string): string | null {
  const id = canonicalPostMediaId(value);
  const match = /^product-media-(image|video)-/.exec(id);
  return match?.[1] ?? null;
}

export function parsePostEditDraft(
  raw: string | null,
  expectedPostId: string,
): PostEditDraft | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return null;
    const value = parsed as Record<string, unknown>;
    if (value.postId !== expectedPostId) return null;
    if (typeof value.title !== "string" || typeof value.body !== "string")
      return null;

    const channels = Array.isArray(value.channels)
      ? [
          ...new Set(
            value.channels.filter(
              (channel): channel is PostEditChannel =>
                typeof channel === "string" &&
                EDITABLE_CHANNELS.has(channel as PostEditChannel),
            ),
          ),
        ]
      : [];
    const mediaUrls = Array.isArray(value.mediaUrls)
      ? canonicalPostMediaUrls(
          value.mediaUrls.filter(
            (item): item is string => typeof item === "string",
          ),
        )
      : [];
    const mediaTypes: Record<string, string> = {};
    if (
      value.mediaTypes &&
      typeof value.mediaTypes === "object" &&
      !Array.isArray(value.mediaTypes)
    ) {
      for (const [id, mediaType] of Object.entries(value.mediaTypes)) {
        if (
          typeof mediaType === "string" &&
          mediaUrls.includes(canonicalPostMediaId(id))
        ) {
          mediaTypes[canonicalPostMediaId(id)] = mediaType;
        }
      }
    }

    return {
      postId: expectedPostId,
      baseUpdatedAt:
        typeof value.baseUpdatedAt === "string" ? value.baseUpdatedAt : null,
      title: value.title,
      body: value.body,
      channels,
      mediaUrls,
      mediaTypes,
      scheduleEnabled: value.scheduleEnabled === true,
      scheduleDate:
        typeof value.scheduleDate === "string" ? value.scheduleDate : "",
      scheduleTime:
        typeof value.scheduleTime === "string" ? value.scheduleTime : "",
      savedAt:
        typeof value.savedAt === "string"
          ? value.savedAt
          : new Date(0).toISOString(),
    };
  } catch {
    return null;
  }
}

export function createPostEditDraft(
  post: Post,
  workspaceMedia: {
    channels: PostEditChannel[];
    mediaUrls: readonly string[];
    mediaTypes: Record<string, string>;
    scheduleDate: string;
    scheduleTime: string;
  },
): PostEditDraft {
  const mediaUrls = canonicalPostMediaUrls(workspaceMedia.mediaUrls);
  const mediaTypes = Object.fromEntries(
    Object.entries(workspaceMedia.mediaTypes).filter(([id]) =>
      mediaUrls.includes(canonicalPostMediaId(id)),
    ),
  );
  return {
    postId: post.id,
    baseUpdatedAt: post.updatedAt ?? null,
    title: post.title,
    body: post.body,
    channels: [...workspaceMedia.channels],
    mediaUrls,
    mediaTypes,
    scheduleEnabled: post.status === "scheduled" && Boolean(post.scheduledAt),
    scheduleDate: workspaceMedia.scheduleDate,
    scheduleTime: workspaceMedia.scheduleTime,
    savedAt: new Date().toISOString(),
  };
}

export function postEditDraftChanged(
  baseline: PostEditDraft,
  draft: PostEditDraft,
): boolean {
  return (
    baseline.title !== draft.title ||
    baseline.body !== draft.body ||
    JSON.stringify(baseline.channels) !== JSON.stringify(draft.channels) ||
    JSON.stringify(baseline.mediaUrls) !== JSON.stringify(draft.mediaUrls) ||
    baseline.scheduleEnabled !== draft.scheduleEnabled ||
    baseline.scheduleDate !== draft.scheduleDate ||
    baseline.scheduleTime !== draft.scheduleTime
  );
}

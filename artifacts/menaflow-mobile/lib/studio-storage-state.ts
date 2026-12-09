export interface StudioPreferencesLike {
  inAppAlerts: boolean;
  reviewBeforePublishing: boolean;
}

export interface StudioAutoPublishLike {
  enabled: boolean;
  channels: string[];
  enabledAt: string | null;
}

export interface StudioStateLike<
  TPost = unknown,
  TChannel extends string = string,
> {
  posts: TPost[];
  preferences: StudioPreferencesLike;
  autoPublishSettings: {
    enabled: boolean;
    channels: TChannel[];
    enabledAt: string | null;
  };
}

export function parseStoredStudioState<T extends StudioStateLike>(
  raw: string,
  fallback: T,
): { state: T; recovered: boolean } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { state: fallback, recovered: true };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { state: fallback, recovered: true };
  }

  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.posts)) {
    return { state: fallback, recovered: true };
  }

  const rawPrefs =
    record.preferences && typeof record.preferences === "object"
      ? (record.preferences as Record<string, unknown>)
      : null;
  const rawAutoPublish =
    record.autoPublishSettings &&
    typeof record.autoPublishSettings === "object"
      ? (record.autoPublishSettings as Record<string, unknown>)
      : null;

  const state: T = {
    ...fallback,
    posts: record.posts,
    preferences: {
      inAppAlerts:
        typeof rawPrefs?.inAppAlerts === "boolean"
          ? rawPrefs.inAppAlerts
          : fallback.preferences.inAppAlerts,
      reviewBeforePublishing:
        typeof rawPrefs?.reviewBeforePublishing === "boolean"
          ? rawPrefs.reviewBeforePublishing
          : fallback.preferences.reviewBeforePublishing,
    },
    autoPublishSettings: {
      enabled:
        typeof rawAutoPublish?.enabled === "boolean"
          ? rawAutoPublish.enabled
          : fallback.autoPublishSettings.enabled,
      channels: Array.isArray(rawAutoPublish?.channels)
        ? rawAutoPublish.channels.filter(
            (channel): channel is T["autoPublishSettings"]["channels"][number] =>
              typeof channel === "string",
          )
        : fallback.autoPublishSettings.channels,
      enabledAt:
        typeof rawAutoPublish?.enabledAt === "string" ||
        rawAutoPublish?.enabledAt === null
          ? rawAutoPublish.enabledAt
          : fallback.autoPublishSettings.enabledAt,
    },
  };

  return { state, recovered: false };
}

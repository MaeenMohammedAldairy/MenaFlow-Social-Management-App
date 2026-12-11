export type PostHistoryChange = {
  field: "title" | "body" | "channels" | "media" | "status" | "scheduledAt";
  before: string | number | string[] | null;
  after: string | number | string[] | null;
};

export type PostHistorySnapshot = {
  title: string;
  body: string;
  channels: readonly string[] | null | undefined;
  mediaUrls: readonly string[] | null | undefined;
  status: string;
  scheduledAt: Date | string | null | undefined;
};

function scheduledValue(
  value: Date | string | null | undefined,
): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** A bounded, field-level audit diff for post edits; media stores counts, not URLs. */
const POST_HISTORY_FIELDS = new Set<PostHistoryChange["field"]>([
  "title",
  "body",
  "channels",
  "media",
  "status",
  "scheduledAt",
]);

function safeHistoryValue(
  field: PostHistoryChange["field"],
  value: unknown,
): PostHistoryChange["before"] {
  if (value === null || value === undefined) return null;
  if (field === "media") {
    return typeof value === "number" && Number.isFinite(value) && value >= 0
      ? Math.floor(value)
      : null;
  }
  if (field === "channels") {
    return Array.isArray(value)
      ? value
          .filter(
            (item): item is string =>
              item === "facebook" || item === "instagram",
          )
          .slice(0, 2)
      : null;
  }
  if (typeof value !== "string") return null;
  if (field === "scheduledAt") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  return value.slice(0, field === "body" ? 5_000 : 500);
}

/** Strip provider IDs, URLs, errors, and malformed data before sending history to clients. */
export function safePostHistoryDetails(
  value: unknown,
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const rawChanges = (value as Record<string, unknown>).changes;
  if (!Array.isArray(rawChanges)) return {};
  const changes: PostHistoryChange[] = rawChanges
    .slice(0, 6)
    .flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const change = item as Record<string, unknown>;
      if (
        typeof change.field !== "string" ||
        !POST_HISTORY_FIELDS.has(change.field as PostHistoryChange["field"])
      )
        return [];
      const field = change.field as PostHistoryChange["field"];
      return [
        {
          field,
          before: safeHistoryValue(field, change.before),
          after: safeHistoryValue(field, change.after),
        },
      ];
    });
  return changes.length ? { changes } : {};
}

export function postHistoryChanges(
  before: PostHistorySnapshot,
  after: PostHistorySnapshot,
): PostHistoryChange[] {
  const changes: PostHistoryChange[] = [];
  const add = (
    field: PostHistoryChange["field"],
    previous: PostHistoryChange["before"],
    next: PostHistoryChange["after"],
  ) => {
    if (!same(previous, next))
      changes.push({ field, before: previous, after: next });
  };

  add("title", before.title, after.title);
  add("body", before.body, after.body);
  add("channels", [...(before.channels ?? [])], [...(after.channels ?? [])]);
  add("media", before.mediaUrls?.length ?? 0, after.mediaUrls?.length ?? 0);
  add("status", before.status, after.status);
  add(
    "scheduledAt",
    scheduledValue(before.scheduledAt),
    scheduledValue(after.scheduledAt),
  );
  return changes;
}

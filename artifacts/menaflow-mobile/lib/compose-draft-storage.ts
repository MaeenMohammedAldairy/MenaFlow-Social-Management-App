export type ComposeTone = "professional" | "friendly" | "promotional" | "concise";
export type ComposeChannel = "facebook" | "instagram" | "whatsapp";

export type SavedComposeMedia = {
  id: string;
  /** Short-lived preview URL; the stable id is what gets submitted. */
  url: string;
  mediaType: string;
};

export type SavedComposeDraft = {
  title: string;
  body: string;
  idea: string;
  businessContext: string;
  tone: ComposeTone;
  selected: ComposeChannel[];
  media?: SavedComposeMedia[];
  scheduleOpen?: boolean;
  scheduleDate?: string;
  scheduleTime?: string;
  savedAt: string;
};

const VALID_TONES = new Set<ComposeTone>([
  "professional",
  "friendly",
  "promotional",
  "concise",
]);
const VALID_CHANNELS = new Set<ComposeChannel>(["facebook", "instagram"]);

export function composeDraftStorageKey(
  workspaceId: string | null | undefined,
  scope?: string,
): string {
  const workspace = workspaceId?.trim() || "default";
  const suffix = scope?.trim();
  return `menaflow:compose-draft:${workspace}${suffix ? `:${suffix}` : ""}`;
}

export function hasMeaningfulComposeDraft(
  draft: Pick<SavedComposeDraft, "title" | "body" | "idea" | "businessContext"> &
    Partial<Pick<SavedComposeDraft, "media" | "scheduleOpen" | "scheduleDate" | "scheduleTime">>,
): boolean {
  return Boolean(
    draft.title.trim() ||
      draft.body.trim() ||
      draft.idea.trim() ||
      draft.businessContext.trim() ||
      draft.media?.length ||
      draft.scheduleOpen ||
      draft.scheduleDate?.trim() ||
      draft.scheduleTime?.trim(),
  );
}

export function parseSavedComposeDraft(raw: string | null): SavedComposeDraft | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    const title = typeof obj.title === "string" ? obj.title : "";
    const body = typeof obj.body === "string" ? obj.body : "";
    const idea = typeof obj.idea === "string" ? obj.idea : "";
    const businessContext =
      typeof obj.businessContext === "string" ? obj.businessContext : "";
    const tone: ComposeTone =
      typeof obj.tone === "string" && VALID_TONES.has(obj.tone as ComposeTone)
        ? (obj.tone as ComposeTone)
        : "friendly";
    const selected = Array.isArray(obj.selected)
      ? obj.selected.filter(
          (ch): ch is ComposeChannel =>
            typeof ch === "string" &&
            VALID_CHANNELS.has(ch as ComposeChannel),
        )
      : [];
    const media = Array.isArray(obj.media)
      ? obj.media.flatMap((item) => {
          if (!item || typeof item !== "object" || Array.isArray(item)) return [];
          const value = item as Record<string, unknown>;
          if (
            typeof value.id !== "string" ||
            !value.id.trim() ||
            typeof value.url !== "string" ||
            typeof value.mediaType !== "string"
          ) {
            return [];
          }
          return [{
            id: value.id.trim(),
            url: value.url,
            mediaType: value.mediaType.trim() || "image",
          }];
        })
      : [];
    const scheduleOpen = obj.scheduleOpen === true;
    const scheduleDate = typeof obj.scheduleDate === "string" ? obj.scheduleDate : "";
    const scheduleTime = typeof obj.scheduleTime === "string" ? obj.scheduleTime : "";
    const savedAt =
      typeof obj.savedAt === "string" ? obj.savedAt : new Date().toISOString();
    const candidate: SavedComposeDraft = {
      title,
      body,
      idea,
      businessContext,
      tone,
      selected: selected.length > 0 ? selected : ["instagram", "facebook"],
      media,
      scheduleOpen,
      scheduleDate,
      scheduleTime,
      savedAt,
    };
    return hasMeaningfulComposeDraft(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

export type ComposeTone = "professional" | "friendly" | "promotional" | "concise";
export type ComposeChannel = "facebook" | "instagram" | "whatsapp";

export type SavedComposeDraft = {
  title: string;
  body: string;
  idea: string;
  businessContext: string;
  tone: ComposeTone;
  selected: ComposeChannel[];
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
): string {
  return `menaflow:compose-draft:${workspaceId?.trim() || "default"}`;
}

export function hasMeaningfulComposeDraft(
  draft: Pick<SavedComposeDraft, "title" | "body" | "idea" | "businessContext">,
): boolean {
  return Boolean(
    draft.title.trim() ||
      draft.body.trim() ||
      draft.idea.trim() ||
      draft.businessContext.trim(),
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
    const savedAt =
      typeof obj.savedAt === "string" ? obj.savedAt : new Date().toISOString();
    const candidate: SavedComposeDraft = {
      title,
      body,
      idea,
      businessContext,
      tone,
      selected: selected.length > 0 ? selected : ["instagram", "facebook"],
      savedAt,
    };
    return hasMeaningfulComposeDraft(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

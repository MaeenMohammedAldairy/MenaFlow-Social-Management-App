export type WhatsAppExtractionCoverage = "not_analyzed" | "current" | "changed" | "unknown";

export function analyzedMessageIds(data: Record<string, unknown> | null | undefined): Set<string> | null {
  const snapshot = data?.analyzed_message_ids;
  if (!Array.isArray(snapshot) || snapshot.length === 0 ||
    snapshot.some((id) => typeof id !== "string" || !id)) return null;
  return new Set(snapshot as string[]);
}

type CoverageSuggestion = {
  id: string;
  createdAt: Date;
  extractedData: Record<string, unknown>;
};
type CoverageSource = { messageId: string; suggestionId: string | null };

/** Compare the latest successful reading's input, not a candidate's evidence.
 * Old records have no input snapshot and must remain explicitly unknown. */
export function whatsappExtractionCoverage(
  members: readonly string[],
  sources: readonly CoverageSource[],
  suggestions: readonly CoverageSuggestion[],
  ambiguous = false,
): WhatsAppExtractionCoverage {
  if (ambiguous) return "unknown";
  const memberSet = new Set(members);
  const relevant = new Set(sources.flatMap((source) =>
    memberSet.has(source.messageId) && source.suggestionId ? [source.suggestionId] : [],
  ));
  const latest = suggestions.filter((item) => relevant.has(item.id)).sort((a, b) =>
    b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
  )[0];
  if (!latest) return "not_analyzed";
  const analyzed = analyzedMessageIds(latest.extractedData);
  if (!analyzed) return "unknown";
  return analyzed.size === memberSet.size && [...memberSet].every((id) => analyzed.has(id))
    ? "current" : "changed";
}

export type WhatsAppGroupJobDisplay = {
  status: "processing" | "pending" | "waiting_media" | "waiting_association" | "failed" | null;
  outcome: "needs_text" | null;
};

/** Active work takes precedence; otherwise report only the newest terminal job,
 * so an earlier failed/no-text member doesn't mask a later successful reading. */
export function whatsappGroupJobDisplay(
  members: readonly string[],
  jobs: readonly { messageId: string; status: string; lastError: string | null; updatedAt: Date; }[],
): WhatsAppGroupJobDisplay {
  const ids = new Set(members);
  const relevant = jobs.filter((job) => ids.has(job.messageId));
  const active = (["processing", "pending", "waiting_media", "waiting_association"] as const)
    .find((status) => relevant.some((job) => job.status === status));
  if (active) return { status: active, outcome: null };
  const latest = relevant.filter((job) => job.status === "complete" || job.status === "failed")
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.messageId.localeCompare(a.messageId))[0];
  if (latest?.status === "failed") return { status: "failed", outcome: null };
  return { status: null, outcome: latest?.lastError === "PRODUCT_TEXT_REQUIRED" ? "needs_text" : null };
}

import { createHash } from "node:crypto";

export type WhatsAppExtractionCoverage = "not_analyzed" | "current" | "changed" | "unknown";

/** Deterministic fingerprint of exactly what the extractor would read. */
export function messageContentFingerprint(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** One fingerprint per message; the unit the coverage decision compares. */
export function contentFingerprintForMessages(
  messages: readonly { id: string; text: string }[],
): Record<string, string> {
  const fingerprints: Record<string, string> = {};
  for (const message of messages) {
    fingerprints[message.id] = messageContentFingerprint(message.text);
  }
  return fingerprints;
}

/**
 * Stored fingerprints of everything a reading consumed, from the same
 * `extracted_data` JSON object that keeps `analyzed_message_ids`. Legacy rows
 * have none and parse to null, which means "do not invalidate" — old records
 * keep behaving exactly as they did when the fingerprint did not exist.
 */
export function analyzedContentFingerprints(
  data: Record<string, unknown> | null | undefined,
): Record<string, string> | null {
  const raw = data?.analyzed_content_fingerprints;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const fingerprints: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Boolean(key) && typeof value === "string" && value.length > 0) {
      fingerprints[key] = value;
    }
  }
  return Object.keys(fingerprints).length > 0 ? fingerprints : null;
}

/** The exact text the extractor reads, per message. What is fingerprinted at
 * write time and what is fingerprinted at coverage time must be the same
 * string, or every read is invalidated by drift instead of by change. */
export function messageTextForExtraction(message: {
  textBody: string | null;
  caption: string | null;
}): string {
  return [...new Set(
    [message.textBody, message.caption]
      .map((text) => text?.trim())
      .filter((text): text is string => Boolean(text)),
  )].join("\n").slice(0, 6000);
}

/** Compare the fingerprints stored on the latest reading to what the group
 * holds now. A reading from before fingerprints existed is `legacy` and its
 * absence of data invalidates nothing — old rows behave exactly as before. */
export function contentFingerprintState(
  latest: { extractedData: Record<string, unknown> } | null | undefined,
  current: Record<string, string>,
): { legacy: boolean; changed: string[] } {
  const stored = analyzedContentFingerprints(latest?.extractedData);
  if (!stored) return { legacy: true, changed: [] };
  return {
    legacy: false,
    changed: Object.keys(current).filter((id) => stored[id] !== current[id]),
  };
}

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
  outcome: "needs_text" | "quota_paused" | null;
  failureHint?: string;
  providerBackoff?: boolean;
};

const PROVIDER_BACKOFF_REASONS = /^(?:(?:OPENAI|GEMINI)_(?:HTTP_)?(?:429|503)|AI_PROVIDER_COOLING_DOWN)$/;
const PROVIDER_BACKOFF_HINT = "مزود التحليل مزدحم مؤقتًا؛ ستُعاد المحاولة تلقائيًا.";

/** Active work takes precedence; otherwise report only the newest terminal job,
 * so an earlier failed/no-text member doesn't mask a later successful reading. */
export function whatsappGroupJobDisplay(
  members: readonly string[],
  jobs: readonly {
    messageId: string;
    status: string;
    reasonCode?: string | null;
    lastError: string | null;
    updatedAt: Date;
  }[],
): WhatsAppGroupJobDisplay {
  const ids = new Set(members);
  const relevant = jobs.filter((job) => ids.has(job.messageId));
  const isQuotaPaused = (job: (typeof relevant)[number]) =>
    job.status === "pending" &&
    (job.reasonCode === "PAUSED_AI_QUOTA" ||
      job.lastError === "PAUSED_AI_QUOTA" ||
      job.lastError?.startsWith("SUBSCRIPTION_LIMIT_REACHED") === true);
  const isProviderBackoff = (job: (typeof relevant)[number]) =>
    job.status === "pending" &&
    !isQuotaPaused(job) &&
    Boolean(job.lastError && PROVIDER_BACKOFF_REASONS.test(job.lastError.trim()));
  const active = (
    ["processing", "pending", "waiting_media", "waiting_association"] as const
  ).find((status) =>
    relevant.some(
      (job) =>
        job.status === status &&
        !(status === "pending" && (isQuotaPaused(job) || isProviderBackoff(job))),
    ),
  );
  if (active) return { status: active, outcome: null };
  if (relevant.some(isProviderBackoff)) {
    return {
      status: "pending",
      outcome: null,
      providerBackoff: true,
      failureHint: PROVIDER_BACKOFF_HINT,
    };
  }
  if (relevant.some(isQuotaPaused)) {
    return { status: null, outcome: "quota_paused" };
  }
  const latest = relevant.filter((job) => job.status === "complete" || job.status === "failed")
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.messageId.localeCompare(a.messageId))[0];
  if (latest?.status === "failed") {
    // Only return fixed copy. The provider error can contain private message data.
    const hints: Record<string, string> = {
      FAILED_MEDIA_UNRECOVERABLE: "لم تصل الوسائط. تحقّق من توفرها قبل إعادة المحاولة.",
      FAILED_ASSOCIATED_MESSAGE_UNAVAILABLE: "إحدى الرسائل المرتبطة غير متاحة. راجع الربط أولًا.",
      FAILED_MODEL_RESPONSE: "تعذّر الحصول على نتيجة من خدمة التحليل. حاول مجددًا لاحقًا.",
      FAILED_PERSISTENCE: "تعذّر حفظ نتيجة التحليل. أعد المحاولة.",
    };
    const code = latest.reasonCode;
    const failureHint = code && Object.hasOwn(hints, code) ? hints[code] : null;
    return { status: "failed", outcome: null, ...(failureHint ? { failureHint } : {}) };
  }
  return { status: null, outcome: latest?.lastError === "PRODUCT_TEXT_REQUIRED" ? "needs_text" : null };
}

/** Metadata snapshot for deciding whether an already queued job may be skipped.
 * A storage hash detects changed bytes when available; without one this is only
 * a metadata fingerprint, not proof that the object bytes are unchanged. */
export function mediaSnapshotFingerprint(
  media: readonly { id: string; messageId: string; mediaIndex: number; mediaType: string; mimeType: string | null; downloadStatus: string; sha256: string | null; sizeBytes: number | null; storageProvider: string; storageKey: string; storagePath: string }[],
  visionEnabled: boolean,
): string {
  const rows = media.map((row) => [row.id, row.messageId, row.mediaIndex, row.mediaType, row.mimeType,
    row.downloadStatus, row.sha256, row.sizeBytes, row.storageProvider, row.storageKey, row.storagePath])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return createHash("sha256").update(JSON.stringify([visionEnabled, rows])).digest("hex");
}

/** Legacy rows have no media snapshot and require explicit re-analysis. */
export function mediaSnapshotChanged(data: Record<string, unknown> | null | undefined, current: string): boolean {
  return typeof data?.analyzed_media_fingerprint === "string" && data.analyzed_media_fingerprint !== current;
}

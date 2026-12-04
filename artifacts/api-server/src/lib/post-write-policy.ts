/**
 * Client write policy for `mena_posts`.
 *
 * `metadata` also carries server-owned state (`sourceMediaComplete`,
 * `sourceExpectedMediaCount`, `removedSourceMediaIds`, `productId`,
 * `publicationJobId`, `importedFromMeta`, …) that readiness and the publisher
 * trust. Merging arbitrary client JSON into it let a client mark incomplete
 * source media complete or rewrite import/publication links.
 */

const CLIENT_STRING_METADATA_LIMITS: Record<string, number> = {
  aiProvider: 64,
  aiModel: 128,
  aiGeneratedAt: 64,
  instagramBody: 10_000,
};

export function pickClientPostMetadata(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (typeof source.aiGenerated === "boolean") {
    out.aiGenerated = source.aiGenerated;
  }
  for (const [key, maxLength] of Object.entries(CLIENT_STRING_METADATA_LIMITS)) {
    const value = source[key];
    if (typeof value === "string" && value.length > 0 && value.length <= maxLength) {
      out[key] = value;
    }
  }
  return out;
}

/** True once any channel actually reached Meta (or the whole row is published). */
export function hasPublishedChannel(
  status: string,
  publishResults: unknown,
): boolean {
  if (status === "published") return true;
  if (!publishResults || typeof publishResults !== "object" || Array.isArray(publishResults)) {
    return false;
  }
  return Object.values(publishResults).some(
    (entry) =>
      Boolean(entry) &&
      typeof entry === "object" &&
      (entry as Record<string, unknown>).status === "published",
  );
}

/** Fields that change what is (or would be) live on Meta. */
export function isPostContentEditRequested(rawBody: Record<string, unknown>): boolean {
  return (
    rawBody.title !== undefined ||
    rawBody.body !== undefined ||
    rawBody.channels !== undefined ||
    Array.isArray(rawBody.mediaUrls) ||
    (pickClientPostMetadata(rawBody.metadata).instagramBody !== undefined)
  );
}

/**
 * Merges an allowed client metadata patch over existing server metadata. When
 * `body` changes without an explicit `instagramBody`, any stale Instagram
 * override is cleared so Instagram publishes the newly reviewed body, never an
 * old caption.
 */
export function mergePostMetadata(params: {
  currentMetadata: Record<string, unknown>;
  rawClientMetadata: unknown;
  bodyChanged: boolean;
  nextBody?: string;
}): Record<string, unknown> {
  const clientPatch = pickClientPostMetadata(params.rawClientMetadata);
  const merged = { ...params.currentMetadata, ...clientPatch };
  if (params.bodyChanged && clientPatch.instagramBody === undefined) {
    delete merged.instagramBody;
  }
  return merged;
}

export const MANUAL_PUBLISH_STATUSES = ["approved", "scheduled", "failed"] as const;

export function canManuallyPublishStatus(status: string): boolean {
  return (MANUAL_PUBLISH_STATUSES as readonly string[]).includes(status);
}

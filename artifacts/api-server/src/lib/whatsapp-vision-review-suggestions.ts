import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  menaWhatsAppImageFingerprints,
  menaWhatsAppMessageMedia,
} from "@workspace/db";
import type {
  WhatsAppAssociationSuggestion,
  WhatsAppSuggestionMessage,
} from "./whatsapp-association-suggestions.ts";
import { logger } from "./logger.ts";
import { parseStoredWhatsAppImageFingerprint, visionGroupingMode } from "./whatsapp-image-fingerprint.ts";
import {
  buildVisionMatchInputs,
  groupVisionMatchDecisions,
  matchWhatsAppImagesToTexts,
  visionReviewSuggestions,
  type VisionFingerprintRow,
  type VisionLinkEdge,
} from "./whatsapp-vision-matching.ts";

/**
 * Recompute vision `review` suggestions from stored fingerprints.
 *
 * Read-only by design: this never calls a model and never writes an
 * association. The worker already persisted one fingerprint per readable
 * photo; the pure matcher turns those rows back into decisions, and only the
 * `review` ones become suggestions for the merchant. `auto` decisions stay
 * in the worker's guarded auto-link path, while `orphan` decisions are offered
 * to nobody. A missing fingerprint table, or grouping switched off/shadow,
 * yields no suggestions — never a failed page.
 */
export async function loadWhatsAppVisionReviewSuggestions(
  scope: { workspaceId: string; instanceName: string; groupId: string },
  messages: readonly WhatsAppSuggestionMessage[],
  edges: readonly VisionLinkEdge[] = [],
): Promise<WhatsAppAssociationSuggestion[]> {
  if (visionGroupingMode() !== "live" || messages.length < 2) return [];
  const messageIds = [...new Set(messages.map((message) => message.id))];
  if (messageIds.length === 0) return [];
  try {
    const rows = await db
      .select({
        messageId: menaWhatsAppImageFingerprints.messageId,
        mediaId: menaWhatsAppImageFingerprints.mediaId,
        mediaIndex: menaWhatsAppMessageMedia.mediaIndex,
        fingerprint: menaWhatsAppImageFingerprints.fingerprint,
      })
      .from(menaWhatsAppImageFingerprints)
      .innerJoin(
        menaWhatsAppMessageMedia,
        eq(menaWhatsAppImageFingerprints.mediaId, menaWhatsAppMessageMedia.id),
      )
      .where(and(
        eq(menaWhatsAppImageFingerprints.workspaceId, scope.workspaceId),
        eq(menaWhatsAppMessageMedia.workspaceId, scope.workspaceId),
        eq(menaWhatsAppMessageMedia.instanceName, scope.instanceName),
        eq(menaWhatsAppMessageMedia.groupId, scope.groupId),
        inArray(menaWhatsAppImageFingerprints.messageId, messageIds),
      ));
    const messageOrder = new Map(messages.map((message, index) => [message.id, index]));
    const fingerprintRows: VisionFingerprintRow[] = [...rows]
      .sort((left, right) =>
        (messageOrder.get(left.messageId) ?? Number.MAX_SAFE_INTEGER) -
          (messageOrder.get(right.messageId) ?? Number.MAX_SAFE_INTEGER) ||
        (left.mediaIndex ?? 0) - (right.mediaIndex ?? 0) ||
        left.mediaId.localeCompare(right.mediaId),
      )
      .flatMap((row) => {
        const fingerprint = parseStoredWhatsAppImageFingerprint(row.fingerprint);
        return fingerprint ? [{ messageId: row.messageId, fingerprint }] : [];
      });
    if (fingerprintRows.length === 0) return [];
    const { texts, images } = buildVisionMatchInputs(messages, fingerprintRows);
    if (texts.length === 0 || images.length === 0) return [];
    const groups = groupVisionMatchDecisions(
      matchWhatsAppImagesToTexts(texts, images),
      messages,
    );
    return visionReviewSuggestions({
      groups,
      messagesById: new Map(messages.map((message) => [message.id, message])),
      edges,
    });
  } catch (error) {
    logger.warn(
      { error, workspaceId: scope.workspaceId, groupId: scope.groupId },
      "WHATSAPP_VISION_REVIEW_SUGGESTIONS_UNAVAILABLE",
    );
    return [];
  }
}

/**
 * whatsapp-product-bundle-gate.ts
 *
 * The three questions asked before a bundle is read, in one place:
 *
 *   1. does this bundle conflict at all?
 *   2. if it does, may its text be read without a decision (see
 *      `whatsapp-association-fallback.ts`)?
 *   3. and if so, which messages go on to be read?
 *
 * They live here rather than in `whatsapp-product-extraction.ts` because that
 * function is already at the file-length ceiling the lint ratchet holds it to, and
 * because the whole point of this policy is that it can be read and tested on its
 * own: the extractor's job is to run it, not to contain it.
 *
 * The order matters and is the reason this is one function instead of three:
 * narrowing a *healthy* bundle by age silently drops a sibling's price line — a
 * live test caught exactly that — so the conflict is established on the whole
 * bundle first, and nothing is narrowed unless it was found.
 */

import type * as schema from "@workspace/db";
import { bundleConflict } from "./whatsapp-bundle-quality.ts";
import {
  decideWhatsAppAssociationFallback,
  type WhatsAppAssociationFallbackDecision,
} from "./whatsapp-association-fallback.ts";
import { messageTextForExtraction } from "./whatsapp-extraction-coverage.ts";

/** A bundle member as every function here needs it: text plus photo evidence. */
export type WhatsAppBundleMemberRow =
  typeof schema.menaWhatsAppMessages.$inferSelect;

/** The early decision, when only the job's own message is known. */
export function planWhatsAppAssociationFallbackForAnchor(input: {
  jobCreatedAt: Date | null | undefined;
  anchorMessageId: string;
  anchorHasText: boolean;
  now?: Date;
}): WhatsAppAssociationFallbackDecision {
  return decideWhatsAppAssociationFallback({
    jobCreatedAt: input.jobCreatedAt,
    anchorMessageId: input.anchorMessageId,
    members: [{ id: input.anchorMessageId, hasText: input.anchorHasText }],
    // One text cannot disagree with itself; the bundle decision, taken later, can
    // narrow further but never widen this.
    textsAgree: true,
    now: input.now,
  });
}

/**
 * Whether the bundle is worth the photo-evidence query at all.
 *
 * A single message with no caption and no media cannot conflict with anything, so
 * the common case (one photo, one message) pays nothing.
 */
export function shouldCheckWhatsAppBundleConflict(
  candidates: readonly WhatsAppBundleMemberRow[],
): boolean {
  return (
    candidates.length > 1 ||
    candidates.some(
      (row) => row.mediaAvailable && (row.caption || row.textBody),
    )
  );
}

export type WhatsAppBundleReadingPlan<Row extends WhatsAppBundleMemberRow> = {
  /**
   * The reason code the job is parked on, or `null` when the bundle is healthy.
   * Named exactly as the parking branch always named it, so the stored
   * `last_error` does not change meaning.
   */
  conflict: string | null;
  fallback: WhatsAppAssociationFallbackDecision;
  /** Whether the narrowing actually applies to this reading. */
  applies: boolean;
  /** Whole bundle, or the text-only subset that will be read. */
  sourceMessages: readonly Row[];
  sourceMessageIds: string[];
  textsAgree: boolean;
};

export function planWhatsAppBundleReading<
  Row extends WhatsAppBundleMemberRow,
>(input: {
  jobCreatedAt: Date | null | undefined;
  anchorMessageId: string;
  candidates: readonly Row[];
  /** The association resolver's own verdict (`resolveProductGroup().conflict`). */
  groupConflict: boolean;
  /** Stored photo evidence per message id, from `storedPhotoEvidence`. */
  categories: ReadonlyMap<string, { category: string; model: string | null }[]>;
  now?: Date;
}): WhatsAppBundleReadingPlan<Row> {
  const candidateConflict = shouldCheckWhatsAppBundleConflict(input.candidates)
    ? bundleConflict([...input.candidates], input.categories, false)
    : null;
  const conflict = input.groupConflict
    ? "WHATSAPP_CONTENT_ASSOCIATION_ALBUM_CONFLICT"
    : candidateConflict
      ? `WHATSAPP_BUNDLE_${candidateConflict.toUpperCase()}`
      : null;
  // The texts are checked by the same rule, with no photo evidence at all: a
  // caption that says «ساعة» next to one that says «خيمة» is a conflict of its own,
  // and reading both would be the guess one layer down.
  const textsAgree =
    bundleConflict(
      input.candidates.filter(
        (row) => messageTextForExtraction(row).length > 0,
      ),
      new Map(),
      false,
    ) === null;
  const fallback = decideWhatsAppAssociationFallback({
    jobCreatedAt: input.jobCreatedAt,
    anchorMessageId: input.anchorMessageId,
    members: input.candidates.map((row) => ({
      id: row.id,
      hasText: messageTextForExtraction(row).length > 0,
    })),
    textsAgree,
    now: input.now,
  });
  const narrowed =
    fallback.action === "text-only"
      ? input.candidates.filter((row) =>
          fallback.sourceMessageIds.includes(row.id),
        )
      : [];
  // A narrowing that found nothing is not a narrowing — the group may name an id
  // the query no longer returns — so the bundle is then read exactly as before.
  const applies = conflict !== null && narrowed.length > 0;
  return {
    conflict,
    fallback,
    applies,
    sourceMessages: applies ? narrowed : input.candidates,
    sourceMessageIds: applies
      ? narrowed.map((row) => row.id)
      : input.candidates.map((row) => row.id),
    textsAgree,
  };
}

/**
 * whatsapp-message-edit-rearm.ts
 *
 * Edited-message re-extraction for imported WhatsApp messages (Phase 0).
 *
 * The extraction job row is unique per message, so the plain insert in
 * `persistImportedMessage` silently swallows a later edit to a message that
 * was already extracted: the upsert updates the stored text, but no new job
 * can be created. These two helpers close that gap without touching the
 * queue model:
 *
 * 1. `snapshotStoredWhatsAppContent` reads the readable content currently
 *    stored, before the upsert overwrites it.
 * 2. `rearmExtractionJobOnEditedMessage` runs after the upsert. When the
 *    effective text/caption actually changed — and extraction is still
 *    eligible for this group — it resets the existing job to a fresh
 *    pending request against the new text. Duplicate webhook replays
 *    compare equal and stay no-ops.
 *
 * Bumping `requestGeneration` (and clearing the claim token) invalidates
 * any run still in flight on the old text, exactly like an explicit
 * requeue, and `attempts` resets so a dead-lettered job earns a full new
 * attempt budget for the new content.
 */

import { and, eq, sql } from "drizzle-orm";
import {
  db,
  menaWhatsAppMessages,
  whatsappProductExtractionJobs,
} from "@workspace/db";
import { hasWhatsAppImportedContentChanged } from "./whatsapp-message-scope.ts";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type StoredWhatsAppReadableContent = {
  textBody: string | null;
  caption: string | null;
};

/**
 * The readable content currently stored for one imported message, or
 * undefined on first sighting. Must be read inside the same transaction
 * and before the upsert that may overwrite it.
 */
export async function snapshotStoredWhatsAppContent(
  transaction: Transaction,
  keys: {
    workspaceId: string;
    instanceName: string;
    groupId: string;
    remoteMessageId: string;
  },
): Promise<StoredWhatsAppReadableContent | undefined> {
  const [existing] = await transaction
    .select({
      textBody: menaWhatsAppMessages.textBody,
      caption: menaWhatsAppMessages.caption,
    })
    .from(menaWhatsAppMessages)
    .where(
      and(
        eq(menaWhatsAppMessages.workspaceId, keys.workspaceId),
        eq(menaWhatsAppMessages.instanceName, keys.instanceName),
        eq(menaWhatsAppMessages.groupId, keys.groupId),
        eq(menaWhatsAppMessages.remoteMessageId, keys.remoteMessageId),
      ),
    )
    .limit(1);
  return existing;
}

/**
 * Re-arm the existing extraction job when an edit changed the readable
 * content. Returns whether the job was reset. `next` values are the
 * incoming row's; a null there means "this payload carried no text", so
 * the stored value is kept for the comparison — a media-only update can
 * never register as a content change. Media-only edits are out of scope:
 * they do not change what text extraction read.
 */
export async function rearmExtractionJobOnEditedMessage(
  transaction: Transaction,
  input: {
    workspaceId: string;
    saved:
      | { id: string; source: string | null; messageStatus: string | null }
      | undefined;
    existing: StoredWhatsAppReadableContent | undefined;
    next: { textBody?: string | null; caption?: string | null };
    groupVerified: boolean;
    shouldAutoExtractProducts: boolean;
    isEmptyAlbumContainer: boolean;
  },
): Promise<boolean> {
  const { saved, existing } = input;
  if (!saved || !existing) return false;
  if (saved.source === "archive" || saved.messageStatus !== "received") {
    return false;
  }
  if (!input.groupVerified || !input.shouldAutoExtractProducts) return false;
  if (input.isEmptyAlbumContainer) return false;
  const changed = hasWhatsAppImportedContentChanged(existing, {
    textBody: input.next.textBody ?? existing.textBody,
    caption: input.next.caption ?? existing.caption,
  });
  if (!changed) return false;
  await transaction
    .update(whatsappProductExtractionJobs)
    .set({
      status: "pending",
      stage: "received",
      attempts: 0,
      claimToken: null,
      requestGeneration: sql`${whatsappProductExtractionJobs.requestGeneration} + 1`,
      deadLetterAt: null,
      reasonCode: null,
      lastError: null,
      nextRunAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(whatsappProductExtractionJobs.workspaceId, input.workspaceId),
        eq(whatsappProductExtractionJobs.messageId, saved.id),
      ),
    );
  return true;
}

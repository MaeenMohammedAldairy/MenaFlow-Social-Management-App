import { and, asc, eq, inArray } from "drizzle-orm";
import { db, menaWhatsAppMessages } from "@workspace/db";
import { resetFailedWhatsAppMedia } from "./whatsapp-media-reset.ts";
import { GROUP_REOPEN_MEMBER_LIMIT, reopenWhatsAppProductExtractionGroup } from "./whatsapp-product-group-reopen.ts";

/** Explicit review requests share one transactional scheduling/media path. */
export async function requestWhatsAppProductGroupReview(workspaceId: string, memberIds: readonly string[]) {
  const members = [...new Set(memberIds)];
  if (members.length > GROUP_REOPEN_MEMBER_LIMIT) throw new Error("WHATSAPP_PRODUCT_GROUP_TOO_LARGE");
  if (members.length === 0) throw new Error("WHATSAPP_ASSOCIATED_MESSAGE_UNAVAILABLE");
  return db.transaction(async (transaction) => {
    // Match the group-claim lock order (messages, then jobs) before the media
    // reset updates messages, avoiding a lock-order inversion with workers.
    const lockedMembers = await transaction.select({ id: menaWhatsAppMessages.id })
      .from(menaWhatsAppMessages).where(and(
        eq(menaWhatsAppMessages.workspaceId, workspaceId),
        inArray(menaWhatsAppMessages.id, members),
      )).orderBy(asc(menaWhatsAppMessages.id)).for("update");
    if (lockedMembers.length !== members.length) throw new Error("WHATSAPP_ASSOCIATED_MESSAGE_UNAVAILABLE");
    const result = await reopenWhatsAppProductExtractionGroup({
      workspaceId, messageIds: members, reason: "manual_reprocess", skipActive: true,
    }, transaction);
    if (result.reopened + result.deferred + result.created > 0) {
      // Nothing is visible to a worker until both scheduling and the media
      // reset commit. A repeated request leaves already-active work untouched.
      await resetFailedWhatsAppMedia(workspaceId, members, transaction);
    }
    return result;
  });
}

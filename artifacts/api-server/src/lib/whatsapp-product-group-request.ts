import { and, asc, eq, inArray } from "drizzle-orm";
import { db, menaWhatsAppMessages } from "@workspace/db";
import { resetFailedWhatsAppMedia } from "./whatsapp-media-reset.ts";
import { GROUP_REOPEN_MEMBER_LIMIT, reopenWhatsAppProductExtractionGroup } from "./whatsapp-product-group-reopen.ts";

/** Explicit review requests share one transactional scheduling/media path. */
export async function requestWhatsAppProductGroupReview(workspaceId: string, memberIds: readonly string[]) {
  const [result] = await requestWhatsAppProductGroupsReview(workspaceId, [memberIds]);
  return result;
}

/** Lock all messages in a stable order and commit the whole selection together. */
export async function requestWhatsAppProductGroupsReview(workspaceId: string, groups: readonly (readonly string[])[]) {
  const normalized = groups.map((ids) => [...new Set(ids)]);
  for (const members of normalized) {
    if (members.length > GROUP_REOPEN_MEMBER_LIMIT) throw new Error("WHATSAPP_PRODUCT_GROUP_TOO_LARGE");
    if (members.length === 0) throw new Error("WHATSAPP_ASSOCIATED_MESSAGE_UNAVAILABLE");
  }
  const allMembers = [...new Set(normalized.flat())];
  if (allMembers.length === 0) return [];
  return db.transaction(async (transaction) => {
    // Match the group-claim lock order (messages, then jobs).
    const lockedMembers = await transaction.select({ id: menaWhatsAppMessages.id })
      .from(menaWhatsAppMessages).where(and(
        eq(menaWhatsAppMessages.workspaceId, workspaceId),
        inArray(menaWhatsAppMessages.id, allMembers),
      )).orderBy(asc(menaWhatsAppMessages.id)).for("update");
    if (lockedMembers.length !== allMembers.length) throw new Error("WHATSAPP_ASSOCIATED_MESSAGE_UNAVAILABLE");
    const results = [];
    for (const members of normalized) {
      const result = await reopenWhatsAppProductExtractionGroup({
        workspaceId, messageIds: members, reason: "manual_reprocess", skipActive: true,
      }, transaction);
      if (result.reopened + result.deferred + result.created > 0) {
        await resetFailedWhatsAppMedia(workspaceId, members, transaction);
      }
      results.push(result);
    }
    return results;
  });
}

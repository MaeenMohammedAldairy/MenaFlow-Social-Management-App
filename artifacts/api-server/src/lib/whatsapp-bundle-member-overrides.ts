/**
 * whatsapp-bundle-member-overrides.ts
 *
 * Photo-level split of an accepted content bundle (A7).
 *
 * WhatsApp albums sometimes mix two products in one multi-photo send. Protocol
 * album identity is still preserved — we never rewrite `media_group_id` or
 * delete accepted edges — but `resolveProductGroup` (the single grouping
 * authority) subtracts detached messages from the bundle and lets detached
 * album siblings be read together as their own split-off offer.
 */

import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  menaWhatsAppContentAssociations,
  menaWhatsAppMessages,
} from "@workspace/db";
import { menaWhatsAppBundleMemberOverrides } from "@workspace/db/schema";
import { isConfirmedWhatsAppMediaGroupSource } from "./whatsapp-album-relations.ts";
import {
  GROUP_REOPEN_MEMBER_LIMIT,
  reopenWhatsAppProductExtractionGroup,
} from "./whatsapp-product-group-reopen.ts";

export class WhatsAppBundleOverrideError extends Error {
  readonly code: "BUNDLE_NOT_FOUND" | "MESSAGE_NOT_IN_BUNDLE" | "BUNDLE_TOO_LARGE";

  constructor(code: "BUNDLE_NOT_FOUND" | "MESSAGE_NOT_IN_BUNDLE" | "BUNDLE_TOO_LARGE") {
    super(code);
    this.code = code;
  }
}

/** `bundleId -> (messageId -> included)`. Only explicit override rows appear. */
export async function getWhatsAppBundleMemberOverrides(
  workspaceId: string,
  bundleIds: readonly string[],
): Promise<Map<string, Map<string, boolean>>> {
  const result = new Map<string, Map<string, boolean>>();
  const ids = [...new Set(bundleIds.filter(Boolean))];
  if (ids.length === 0) return result;
  let rows: { bundleId: string; messageId: string; included: boolean }[];
  try {
    rows = await db
      .select({
        bundleId: menaWhatsAppBundleMemberOverrides.bundleId,
        messageId: menaWhatsAppBundleMemberOverrides.messageId,
        included: menaWhatsAppBundleMemberOverrides.included,
      })
      .from(menaWhatsAppBundleMemberOverrides)
      .where(and(
        eq(menaWhatsAppBundleMemberOverrides.workspaceId, workspaceId),
        inArray(menaWhatsAppBundleMemberOverrides.bundleId, ids),
      ));
  } catch (error) {
    const code = (error as { code?: string; cause?: { code?: string } } | null)?.code ??
      (error as { cause?: { code?: string } } | null)?.cause?.code;
    if (code !== "42P01" && !(error instanceof TypeError)) throw error;
    return result;
  }
  for (const row of rows) {
    const members = result.get(row.bundleId) ?? new Map<string, boolean>();
    members.set(row.messageId, row.included);
    result.set(row.bundleId, members);
  }
  return result;
}

async function assertMessagesBelongToBundle(
  workspaceId: string,
  bundleId: string,
  messageIds: readonly string[],
): Promise<void> {
  // Explicit edge endpoints of the bundle and their confirmed album ids.
  const edgeRows = await db
    .select({
      leftMessageId: menaWhatsAppContentAssociations.leftMessageId,
      rightMessageId: menaWhatsAppContentAssociations.rightMessageId,
    })
    .from(menaWhatsAppContentAssociations)
    .where(and(
      eq(menaWhatsAppContentAssociations.workspaceId, workspaceId),
      eq(menaWhatsAppContentAssociations.contentBundleId, bundleId),
      eq(menaWhatsAppContentAssociations.decision, "accepted"),
    ));
  const explicitIds = new Set(edgeRows.flatMap((row) => [row.leftMessageId, row.rightMessageId]));
  const priorOverrides = await db
    .select({ messageId: menaWhatsAppBundleMemberOverrides.messageId })
    .from(menaWhatsAppBundleMemberOverrides)
    .where(and(
      eq(menaWhatsAppBundleMemberOverrides.workspaceId, workspaceId),
      eq(menaWhatsAppBundleMemberOverrides.bundleId, bundleId),
    ));
  if (explicitIds.size === 0 && priorOverrides.length === 0) {
    throw new WhatsAppBundleOverrideError("BUNDLE_NOT_FOUND");
  }
  const albumIds = explicitIds.size > 0
    ? await db
        .select({ mediaGroupId: menaWhatsAppMessages.mediaGroupId, mediaGroupSource: menaWhatsAppMessages.mediaGroupSource })
        .from(menaWhatsAppMessages)
        .where(and(
          eq(menaWhatsAppMessages.workspaceId, workspaceId),
          inArray(menaWhatsAppMessages.id, [...explicitIds]),
        ))
        .then((rows) => new Set(rows.flatMap((row) =>
          row.mediaGroupId && isConfirmedWhatsAppMediaGroupSource(row.mediaGroupSource)
            ? [row.mediaGroupId]
            : [],
        )))
    : new Set<string>();
  const targets = await db
    .select({
      id: menaWhatsAppMessages.id,
      mediaGroupId: menaWhatsAppMessages.mediaGroupId,
      mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
    })
    .from(menaWhatsAppMessages)
    .where(and(
      eq(menaWhatsAppMessages.workspaceId, workspaceId),
      inArray(menaWhatsAppMessages.id, [...messageIds]),
    ));
  const priorSet = new Set(priorOverrides.map((row) => row.messageId));
  if (targets.length !== messageIds.length) {
    throw new WhatsAppBundleOverrideError("MESSAGE_NOT_IN_BUNDLE");
  }
  for (const target of targets) {
    const inAlbum = Boolean(
      target.mediaGroupId &&
      albumIds.has(target.mediaGroupId) &&
      isConfirmedWhatsAppMediaGroupSource(target.mediaGroupSource),
    );
    if (!explicitIds.has(target.id) && !inAlbum && !priorSet.has(target.id)) {
      throw new WhatsAppBundleOverrideError("MESSAGE_NOT_IN_BUNDLE");
    }
  }
}

export async function setWhatsAppBundleMemberOverrides(input: {
  workspaceId: string;
  decidedBy: string;
  bundleId: string;
  updates: readonly { messageId: string; included: boolean }[];
}): Promise<{ updated: number; detachedMessageIds: string[]; remainingMemberIds: string[] }> {
  const updates = [...new Map(input.updates.map((item) => [item.messageId, item])).values()];
  if (updates.length === 0) {
    return { updated: 0, detachedMessageIds: [], remainingMemberIds: [] };
  }
  if (updates.length > GROUP_REOPEN_MEMBER_LIMIT) {
    throw new WhatsAppBundleOverrideError("BUNDLE_TOO_LARGE");
  }
  const messageIds = updates.map((item) => item.messageId);
  await assertMessagesBelongToBundle(input.workspaceId, input.bundleId, messageIds);
  const ownerRows = await db
    .select({ id: menaWhatsAppMessages.id, ownerId: menaWhatsAppMessages.ownerId })
    .from(menaWhatsAppMessages)
    .where(and(
      eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
      inArray(menaWhatsAppMessages.id, messageIds),
    ));
  const ownerById = new Map(ownerRows.map((row) => [row.id, row.ownerId]));

  await db.transaction(async (transaction) => {
    await transaction.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(json_build_array(${input.workspaceId}::text, 'bundle-override', ${input.bundleId}::text)::text, 41771))`,
    );
    for (const update of updates) {
      await transaction
        .insert(menaWhatsAppBundleMemberOverrides)
        .values({
          id: randomUUID(),
          ownerId: ownerById.get(update.messageId)!,
          workspaceId: input.workspaceId,
          bundleId: input.bundleId,
          messageId: update.messageId,
          included: update.included,
          decidedBy: input.decidedBy,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [
            menaWhatsAppBundleMemberOverrides.workspaceId,
            menaWhatsAppBundleMemberOverrides.bundleId,
            menaWhatsAppBundleMemberOverrides.messageId,
          ],
          set: {
            included: update.included,
            decidedBy: input.decidedBy,
            updatedAt: new Date(),
          },
        });
    }
  });

  // Re-arm both halves after commit: the remaining bundle loses the detached
  // photos, and detached photos (with their detached album siblings) are read
  // as their own offer instead of staying frozen under the old card.
  // Dynamic import avoids a static cycle with the pure grouping resolver.
  const { resolveProductGroup } = await import("./whatsapp-product-group.ts");
  const detachedMessageIds = updates.filter((item) => !item.included).map((item) => item.messageId);
  const remainingMemberIds = new Set<string>();
  for (const update of updates) {
    const resolved = await resolveProductGroup(input.workspaceId, update.messageId);
    if (!resolved || resolved.conflict) continue;
    if (resolved.bundleId === input.bundleId) {
      for (const id of resolved.memberIds) remainingMemberIds.add(id);
    }
  }
  const reopenTargets: string[][] = [];
  if (remainingMemberIds.size > 0) reopenTargets.push([...remainingMemberIds]);
  const seenDetached = new Set<string>();
  for (const id of detachedMessageIds) {
    if (seenDetached.has(id)) continue;
    const resolved = await resolveProductGroup(input.workspaceId, id);
    const groupIds = resolved && !resolved.conflict ? resolved.memberIds : [id];
    for (const member of groupIds) seenDetached.add(member);
    reopenTargets.push(groupIds);
  }
  for (const target of reopenTargets) {
    if (target.length === 0 || target.length > GROUP_REOPEN_MEMBER_LIMIT) continue;
    await reopenWhatsAppProductExtractionGroup({
      workspaceId: input.workspaceId,
      messageIds: target,
      reason: "association_reverted",
    });
  }
  return {
    updated: updates.length,
    detachedMessageIds,
    remainingMemberIds: [...remainingMemberIds].sort(),
  };
}

/** List explicit overrides for messages (used by link-review / group payloads). */
export async function listOverridesForMessages(
  workspaceId: string,
  messageIds: readonly string[],
): Promise<Map<string, { bundleId: string; included: boolean }[]>> {
  const result = new Map<string, { bundleId: string; included: boolean }[]>();
  const ids = [...new Set(messageIds)];
  if (ids.length === 0) return result;
  const rows = await db
    .select({
      messageId: menaWhatsAppBundleMemberOverrides.messageId,
      bundleId: menaWhatsAppBundleMemberOverrides.bundleId,
      included: menaWhatsAppBundleMemberOverrides.included,
    })
    .from(menaWhatsAppBundleMemberOverrides)
    .where(and(
      eq(menaWhatsAppBundleMemberOverrides.workspaceId, workspaceId),
      inArray(menaWhatsAppBundleMemberOverrides.messageId, ids),
    ))
    .orderBy(asc(menaWhatsAppBundleMemberOverrides.bundleId));
  for (const row of rows) {
    const list = result.get(row.messageId) ?? [];
    list.push({ bundleId: row.bundleId, included: row.included });
    result.set(row.messageId, list);
  }
  return result;
}

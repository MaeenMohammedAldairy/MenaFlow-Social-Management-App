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
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  menaWhatsAppContentAssociations,
  menaWhatsAppMessages,
  menaWhatsAppMessageMedia,
} from "@workspace/db";
import { menaWhatsAppBundleMemberOverrides } from "@workspace/db/schema";
import { isOptionalWhatsAppTableUnavailable } from "./whatsapp-content-association-logic.ts";
import {
  GROUP_REOPEN_MEMBER_LIMIT,
  reopenWhatsAppProductExtractionGroup,
} from "./whatsapp-product-group-reopen.ts";

export class WhatsAppBundleOverrideError extends Error {
  readonly code:
    | "BUNDLE_NOT_FOUND"
    | "MESSAGE_NOT_IN_BUNDLE"
    | "BUNDLE_TOO_LARGE"
    | "INVALID_CHOICE"
    // One code per merchant-actionable refusal rule, so the editor can name
    // the exact fix instead of one generic «تعذّر تطبيق الاختيار» for every
    // cause. INVALID_CHOICE remains the stale/structural fallback.
    | "MOVE_TARGET_NOT_FOUND"
    | "MOVE_SENDER_MISMATCH"
    | "MOVE_BLOCKED_BY_REJECTION"
    | "MOVE_WITH_TEXT_NOT_ALLOWED"
    | "MOVE_WITH_CAPTION_NOT_ALLOWED"
    | "MOVE_MEDIA_NOT_STORED"
    | "BUNDLE_TOO_SMALL_TO_REMOVE"
    | "PRIMARY_AD_REQUIRES_TEXT"
    | "COVER_MEDIA_INVALID"
    | "MULTIPLE_PRIMARY_ADS"
    | "MULTIPLE_COVERS";

  constructor(code: WhatsAppBundleOverrideError["code"]) {
    super(code);
    this.code = code;
  }
}

/** `bundleId -> (messageId -> included)`. Only explicit override rows appear. */
export async function getWhatsAppBundleMemberOverrides(
  workspaceId: string,
  bundleIds: readonly string[],
  reader: Pick<typeof db, "select"> = db,
) {
  const members = new Map<string, Map<string, boolean>>();
  const covers = new Map<string, string>();
  const ads = new Map<string, string>();
  const moves = new Map<string, { from: string; to: string }>();
  const result = { members, covers, ads, moves };
  const ids = [...new Set(bundleIds.filter(Boolean))];
  if (ids.length === 0 || !menaWhatsAppBundleMemberOverrides) return result;
  let rows;
  try {
    rows = await reader
      .select({
        bundleId: menaWhatsAppBundleMemberOverrides.bundleId,
        messageId: menaWhatsAppBundleMemberOverrides.messageId,
        included: menaWhatsAppBundleMemberOverrides.included,
        cover: menaWhatsAppBundleMemberOverrides.coverMediaId,
        primary: menaWhatsAppBundleMemberOverrides.primaryAd,
        to: menaWhatsAppBundleMemberOverrides.movedToBundleId,
      })
      .from(menaWhatsAppBundleMemberOverrides)
      .where(
        and(
          eq(menaWhatsAppBundleMemberOverrides.workspaceId, workspaceId),
          inArray(menaWhatsAppBundleMemberOverrides.bundleId, ids),
        ),
      );
  } catch (error) {
    if (!isOptionalWhatsAppTableUnavailable(error)) throw error;
    return result;
  }
  for (const row of rows) {
    const entries = members.get(row.bundleId) ?? new Map<string, boolean>();
    entries.set(row.messageId, row.included);
    members.set(row.bundleId, entries);
    if (row.cover) covers.set(row.bundleId, row.cover);
    if (row.primary) ads.set(row.bundleId, row.messageId);
    if (row.to) moves.set(row.messageId, { from: row.bundleId, to: row.to });
  }
  return result;
}

export type BundleUpdate = {
  messageId: string;
  included: boolean;
  coverMediaId?: string;
  primaryAd?: boolean;
};

export async function setWhatsAppBundleMemberOverrides(input: {
  workspaceId: string;
  decidedBy: string;
  bundleId: string;
  moveToBundleId?: string;
  updates: readonly BundleUpdate[];
}) {
  const { workspaceId, bundleId, updates, moveToBundleId: destination } = input;
  const ids = updates.map((item) => item.messageId);
  const invalid = () => new WhatsAppBundleOverrideError("INVALID_CHOICE");
  if (updates.filter((u) => u.primaryAd).length > 1)
    throw new WhatsAppBundleOverrideError("MULTIPLE_PRIMARY_ADS");
  if (updates.filter((u) => u.coverMediaId).length > 1)
    throw new WhatsAppBundleOverrideError("MULTIPLE_COVERS");
  if (
    !ids.length ||
    new Set(ids).size !== ids.length ||
    destination === bundleId ||
    updates.some(
      (u) => (u.primaryAd || u.coverMediaId) && (!u.included || destination),
    ) ||
    (destination && updates.some((u) => u.included !== updates[0].included))
  )
    throw invalid();
  if (ids.length > GROUP_REOPEN_MEMBER_LIMIT)
    throw new WhatsAppBundleOverrideError("BUNDLE_TOO_LARGE");
  const { resolveProductGroup } = await import("./whatsapp-product-group.ts");
  const overrides = menaWhatsAppBundleMemberOverrides;
  const edges = menaWhatsAppContentAssociations;
  return db.transaction(async (tx) => {
    const findEdge = async (id: string) =>
      (
        await tx
          .select({
            left: edges.leftMessageId,
            right: edges.rightMessageId,
            groupId: edges.groupId,
            instanceName: edges.instanceName,
          })
          .from(edges)
          .where(
            and(
              eq(edges.workspaceId, workspaceId),
              eq(edges.contentBundleId, id),
              eq(edges.decision, "accepted"),
            ),
          )
          .limit(1)
      )[0];
    const scope = await findEdge(bundleId);
    if (!scope) throw new WhatsAppBundleOverrideError("BUNDLE_NOT_FOUND");
    // Same group lock as association decisions, including both ends of a transfer.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(json_build_array(${workspaceId}::text, ${scope.instanceName}::text, ${scope.groupId}::text)::text, 41771))`,
    );
    const component = async (id: string) => {
      const edge = await findEdge(id);
      if (
        !edge ||
        edge.groupId !== scope.groupId ||
        edge.instanceName !== scope.instanceName
      )
        throw invalid();
      for (const seed of [edge.left, edge.right]) {
        const group = await resolveProductGroup(workspaceId, seed, tx);
        if (group && !group.conflict && group.bundleId === id) return group;
      }
      return null;
    };
    const source = await component(bundleId);
    const target = destination ? await component(destination) : null;
    // Cannot detach a transferred member again. Use an explicit return to its
    // original bundle first, so a stale undo cannot overwrite a later move.
    const incoming = await tx
      .select({ id: overrides.messageId })
      .from(overrides)
      .where(
        and(
          eq(overrides.workspaceId, workspaceId),
          eq(overrides.movedToBundleId, bundleId),
          inArray(overrides.messageId, ids),
        ),
      );
    if (
      incoming.some((m) =>
        updates.some((u) => u.messageId === m.id && !u.included),
      )
    )
      throw invalid();
    const previous = await getWhatsAppBundleMemberOverrides(
      workspaceId,
      [bundleId],
      tx,
    );
    const returning = Boolean(destination && updates[0].included);
    if (destination && (!source || !target))
      throw new WhatsAppBundleOverrideError("MOVE_TARGET_NOT_FOUND");
    const sourceIds = new Set(
      source?.memberIds ??
        [scope.left, scope.right].filter(
          (id) => previous.members.get(bundleId)?.get(id) !== false,
        ),
    );
    const targetIds = new Set(target?.memberIds);
    const all = [...new Set([...sourceIds, ...targetIds, ...ids])];
    const messages = await tx
      .select({
        id: menaWhatsAppMessages.id,
        ownerId: menaWhatsAppMessages.ownerId,
        sender: menaWhatsAppMessages.senderId,
        text: menaWhatsAppMessages.textBody,
        caption: menaWhatsAppMessages.caption,
      })
      .from(menaWhatsAppMessages)
      .where(
        and(
          eq(menaWhatsAppMessages.workspaceId, workspaceId),
          eq(menaWhatsAppMessages.instanceName, scope.instanceName),
          eq(menaWhatsAppMessages.groupId, scope.groupId),
          eq(menaWhatsAppMessages.messageStatus, "received"),
          inArray(menaWhatsAppMessages.id, all),
        ),
      );
    if (messages.length !== all.length)
      throw new WhatsAppBundleOverrideError("MESSAGE_NOT_IN_BUNDLE");
    if (destination) {
      if (
        !messages[0].sender ||
        messages.some((m) => m.sender !== messages[0].sender)
      )
        throw new WhatsAppBundleOverrideError("MOVE_SENDER_MISMATCH");
      const from = returning ? targetIds : sourceIds;
      const to = returning ? sourceIds : targetIds;
      if (from.size - ids.length < 2)
        throw new WhatsAppBundleOverrideError("BUNDLE_TOO_SMALL_TO_REMOVE");
      if (to.size + ids.length > GROUP_REOPEN_MEMBER_LIMIT)
        throw new WhatsAppBundleOverrideError("BUNDLE_TOO_LARGE");
      const veto = await tx
        .select({ id: edges.id })
        .from(edges)
        .where(
          and(
            eq(edges.workspaceId, workspaceId),
            sql`${edges.decision} <> 'accepted'`,
            sql`((${inArray(edges.leftMessageId, ids)} and ${inArray(edges.rightMessageId, [...to])}) or (${inArray(edges.rightMessageId, ids)} and ${inArray(edges.leftMessageId, [...to])}))`,
          ),
        )
        .limit(1);
      if (veto.length)
        throw new WhatsAppBundleOverrideError("MOVE_BLOCKED_BY_REJECTION");
    }
    const media = await tx
      .select({
        id: menaWhatsAppMessageMedia.id,
        messageId: menaWhatsAppMessageMedia.messageId,
        type: menaWhatsAppMessageMedia.mediaType,
        status: menaWhatsAppMessageMedia.downloadStatus,
      })
      .from(menaWhatsAppMessageMedia)
      .where(
        and(
          eq(menaWhatsAppMessageMedia.workspaceId, workspaceId),
          inArray(menaWhatsAppMessageMedia.messageId, ids),
        ),
      );
    const scopeFilter = and(
      eq(overrides.workspaceId, workspaceId),
      eq(overrides.bundleId, bundleId),
    );
    let membershipChanged = false;
    for (const item of updates) {
      const id = item.messageId;
      const row = messages.find((m) => m.id === id)!;
      const wasDetached = previous.members.get(bundleId)?.get(id) === false;
      if (
        !sourceIds.has(id) &&
        !(wasDetached && item.included && !item.primaryAd && !item.coverMediaId)
      )
        throw new WhatsAppBundleOverrideError("MESSAGE_NOT_IN_BUNDLE");
      if (previous.moves.get(id)?.to !== (returning ? destination : undefined))
        throw invalid();
      if (item.primaryAd && !row.text?.trim() && !row.caption?.trim())
        throw new WhatsAppBundleOverrideError("PRIMARY_AD_REQUIRES_TEXT");
      const files = media.filter((m) => m.messageId === id);
      if (
        item.coverMediaId &&
        !files.some(
          (m) =>
            m.id === item.coverMediaId &&
            m.type === "image" &&
            m.status === "stored",
        )
      )
        throw new WhatsAppBundleOverrideError("COVER_MEDIA_INVALID");
      if (destination && !returning) {
        if (row.text?.trim())
          throw new WhatsAppBundleOverrideError("MOVE_WITH_TEXT_NOT_ALLOWED");
        if (row.caption?.trim())
          throw new WhatsAppBundleOverrideError(
            "MOVE_WITH_CAPTION_NOT_ALLOWED",
          );
        if (
          !files.length ||
          files.some((m) => m.type !== "image" || m.status !== "stored")
        )
          throw new WhatsAppBundleOverrideError("MOVE_MEDIA_NOT_STORED");
      }
      if (!item.included && !files.length) throw invalid();
      if (!source && (!item.included || item.primaryAd || item.coverMediaId))
        throw invalid();
      if (item.primaryAd)
        await tx
          .update(overrides)
          .set({ primaryAd: false })
          .where(and(scopeFilter, eq(overrides.primaryAd, true)));
      if (item.coverMediaId)
        await tx
          .update(overrides)
          .set({ coverMediaId: null })
          .where(and(scopeFilter, sql`${overrides.coverMediaId} is not null`));
      if (returning)
        await tx
          .delete(overrides)
          .where(
            and(
              eq(overrides.workspaceId, workspaceId),
              eq(overrides.bundleId, destination!),
              eq(overrides.messageId, id),
              eq(overrides.included, true),
            ),
          );
      const changes = {
        included: item.included,
        decidedBy: input.decidedBy,
        updatedAt: new Date(),
        movedToBundleId: item.included ? null : (destination ?? null),
        ...(!item.included
          ? { primaryAd: false, coverMediaId: null }
          : { primaryAd: item.primaryAd, coverMediaId: item.coverMediaId }),
      };
      await tx
        .insert(overrides)
        .values({
          id: randomUUID(),
          workspaceId,
          bundleId,
          messageId: id,
          ownerId: row.ownerId,
          ...changes,
        })
        .onConflictDoUpdate({
          target: [
            overrides.workspaceId,
            overrides.bundleId,
            overrides.messageId,
          ],
          set: changes,
        });
      if (item.included !== !wasDetached) membershipChanged = true;
      if (item.included) sourceIds.add(id);
      else sourceIds.delete(id);
    }
    // Re-resolve after edits. A stale split or conflicting destination must roll
    // back both halves, including any queued work. Presentation alone is free.
    if (membershipChanged) {
      const seen = new Set<string>();
      for (const seed of [...ids, ...sourceIds, ...targetIds]) {
        if (seen.has(seed)) continue;
        const group = await resolveProductGroup(workspaceId, seed, tx);
        if (
          !group ||
          group.conflict ||
          (destination &&
            group.bundleId !== (sourceIds.has(seed) ? bundleId : destination))
        )
          throw invalid();
        if (group.memberIds.length > GROUP_REOPEN_MEMBER_LIMIT)
          throw new WhatsAppBundleOverrideError("BUNDLE_TOO_LARGE");
        for (const member of group.memberIds) {
          if (
            seen.has(member) ||
            (destination &&
              sourceIds.has(member) !== (group.bundleId === bundleId))
          )
            throw invalid();
          seen.add(member);
        }
        await reopenWhatsAppProductExtractionGroup(
          {
            workspaceId,
            messageIds: group.memberIds,
            reason: "association_reverted",
          },
          tx,
        );
      }
    }
    return {
      updated: updates.length,
      detachedMessageIds: updates
        .filter((u) => !u.included)
        .map((u) => u.messageId),
      remainingMemberIds: [...sourceIds].sort(),
    };
  });
}

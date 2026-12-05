/**
 * WhatsApp product-group resolver — the GROUP stage of the pipeline.
 *
 *   INGEST → STORAGE → GROUP → AI EXTRACTION → VALIDATION → PRODUCT REVIEW
 *
 * This module owns ONE decision: "these messages and media belong to the same
 * product offer, for the purpose of reading them together." It is deliberately
 * pure storage-to-decision: it reads what was stored (provider album identity,
 * merchant-accepted content associations) and nothing else. It must never:
 *
 *   - call the AI, or influence what the AI is asked to do beyond grouping;
 *   - write to any table, or accept/reject an association;
 *   - consult the catalogue, names, or prices to "help" grouping;
 *   - apply time windows — freshness rules live in the candidate-suggestion
 *     and gate layers, not here;
 *   - guess on a conflict: an incoherent component is reported as
 *     `conflict: true` so the caller can park the job for merchant review.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, menaWhatsAppMessages } from "@workspace/db";
import { canAttachWhatsAppAlbumMember } from "./whatsapp-content-association-logic.ts";
import {
  WHATSAPP_MEDIA_GROUP_SOURCES,
  isConfirmedWhatsAppMediaGroupSource,
} from "./whatsapp-album-relations.ts";
import {
  getWhatsAppContentBundle,
  getWhatsAppPageAssociations,
} from "./whatsapp-content-associations.ts";
import { getWhatsAppBundleMemberOverrides } from "./whatsapp-bundle-member-overrides.ts";

/** The resolved product group for one message. `null` when the message itself is unknown. */
export type ProductGroupResolution = {
  instanceName: string;
  groupId: string | null;
  /** All message ids that must be read together, in send order (self always included). */
  memberIds: string[];
  bundleId: string | null;
  /** True when stored state contradicts itself (mixed accepted components / refused album sibling). Never auto-resolved. */
  conflict: boolean;
};

/**
 * The messages that make up one product group, in the order they were sent.
 *
 * THE single grouping authority for the WhatsApp → product pipeline.
 * Answers exactly one question — which messages and media the extractor
 * must read together — and nothing else: it never extracts a product, never
 * writes a row, never accepts an edge, and never looks at the catalogue.
 * Callers: the media/extraction worker, the association gate, the auto-accept
 * policy, and the message list route. Do not add a second resolver.
 *
 * One rule, three callers: the media gate, the extraction pass, and the wake-up
 * a finished download has to trigger. It is a single function because the day the
 * definitions differ is the day a bundle is extracted by one rule and revived by
 * another — which is what left six of thirteen jobs parked: the download worker
 * woke the job of the message it had just stored, and every other member of the
 * group stayed asleep.
 *
 * An accepted content bundle wins over an album: a merchant (or the auto-accept
 * rule) that linked a caption to its photos has said something the provider's
 * album id has not.
 */
export async function resolveProductGroup(
  workspaceId: string,
  messageId: string,
): Promise<ProductGroupResolution | null> {
  const [message] = await db
    .select({
      instanceName: menaWhatsAppMessages.instanceName,
      groupId: menaWhatsAppMessages.groupId,
      mediaGroupId: menaWhatsAppMessages.mediaGroupId,
      mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
    })
    .from(menaWhatsAppMessages)
    .where(and(
      eq(menaWhatsAppMessages.id, messageId),
      eq(menaWhatsAppMessages.workspaceId, workspaceId),
    ))
    .limit(1);
  if (!message) return null;
  const result = {
    instanceName: message.instanceName,
    groupId: message.groupId,
    memberIds: [messageId],
    bundleId: null as string | null,
    conflict: false,
  };
  if (!message.groupId) return result;
  const scope = { workspaceId, instanceName: message.instanceName, groupId: message.groupId };
  const loadAlbumMembers = async (
    albumIds: string[],
  ): Promise<{ id: string; mediaGroupId: string | null }[]> => {
    if (albumIds.length === 0) return [];
    return db
      .select({
        id: menaWhatsAppMessages.id,
        mediaGroupId: menaWhatsAppMessages.mediaGroupId,
      })
      .from(menaWhatsAppMessages)
      .where(and(
        eq(menaWhatsAppMessages.workspaceId, workspaceId),
        eq(menaWhatsAppMessages.instanceName, message.instanceName),
        eq(menaWhatsAppMessages.groupId, message.groupId!),
        inArray(menaWhatsAppMessages.mediaGroupId, albumIds),
        inArray(menaWhatsAppMessages.mediaGroupSource, [...WHATSAPP_MEDIA_GROUP_SOURCES]),
      ));
  };

  let bundle = await getWhatsAppContentBundle(scope, messageId);
  // An album member may have no explicit edge while another sibling is linked
  // to a caption. Look up all siblings together before treating it as standalone.
  if (!bundle && message.mediaGroupId && isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource)) {
    const members = await loadAlbumMembers([message.mediaGroupId]);
    const associations = await getWhatsAppPageAssociations(scope, new Map([[message.groupId, members.map((item) => item.id)]]));
    const bundles = new Map<string, { id: string; messageIds: string[] }>();
    for (const member of members) {
      const found = associations.bundlesByMessage.get(member.id);
      if (found) bundles.set(found.id, found);
    }
    if (bundles.size > 1) return { ...result, conflict: true };
    bundle = bundles.size === 1 ? [...bundles.values()][0]! : null;
    if (!bundle) return { ...result, memberIds: members.map((item) => item.id).sort() };
    // A photo explicitly detached from this bundle by the merchant does not
    // join it (and does not conflict with it): it forms a split-off group with
    // any other album siblings detached from the same bundle.
    const overrides = (await getWhatsAppBundleMemberOverrides(workspaceId, [bundle.id])).get(bundle.id);
    if (overrides && overrides.get(messageId) === false) {
      const detachedIds = members
        .filter((item) => overrides.get(item.id) === false)
        .map((item) => item.id)
        .sort();
      return {
        ...result,
        memberIds: detachedIds.includes(messageId) ? detachedIds : [messageId],
      };
    }
  }
  if (!bundle) return result;
  const bundleOverrides = (await getWhatsAppBundleMemberOverrides(workspaceId, [bundle.id])).get(bundle.id);
  if (bundleOverrides?.get(messageId) === false) {
    return { ...result, memberIds: [messageId] };
  }

  // Expand only albums actually represented by the accepted component. Verify
  // every candidate against explicit decisions and other accepted components.
  const acceptedMembers = await db
    .select({ mediaGroupId: menaWhatsAppMessages.mediaGroupId, mediaGroupSource: menaWhatsAppMessages.mediaGroupSource })
    .from(menaWhatsAppMessages)
    .where(and(
      eq(menaWhatsAppMessages.workspaceId, workspaceId),
      eq(menaWhatsAppMessages.instanceName, message.instanceName),
      eq(menaWhatsAppMessages.groupId, message.groupId),
      inArray(menaWhatsAppMessages.id, bundle.messageIds),
    ));
  const albumIds = [...new Set(acceptedMembers.flatMap((member) =>
    member.mediaGroupId && isConfirmedWhatsAppMediaGroupSource(member.mediaGroupSource)
      ? [member.mediaGroupId]
      : [],
  ))];
  const albumMembers = await loadAlbumMembers(albumIds);
  const unifiedMemberIds = new Set<string>(bundle.messageIds);
  if (albumMembers.length > 0) {
    const associations = await getWhatsAppPageAssociations(scope, new Map([[message.groupId, albumMembers.map((item) => item.id)]]));
    const decisions = associations.decisionsByGroup.get(message.groupId);
    for (const member of albumMembers) {
      if (bundleOverrides?.get(member.id) === false) continue;
      const existing = associations.bundlesByMessage.get(member.id);
      if ((existing && existing.id !== bundle.id) ||
        !canAttachWhatsAppAlbumMember(member.id, bundle, decisions)) {
        return { ...result, bundleId: bundle.id, conflict: true };
      }
      unifiedMemberIds.add(member.id);
      if (existing && existing.id === bundle.id) {
        for (const linkedId of existing.messageIds) {
          if (bundleOverrides?.get(linkedId) === false) continue;
          unifiedMemberIds.add(linkedId);
        }
      }
    }
  }
  const memberIds = [...unifiedMemberIds]
    .filter((id) => bundleOverrides?.get(id) !== false)
    .sort();
  if (memberIds.length === 0) return result;
  return {
    ...result,
    bundleId: memberIds.length > 1 ? bundle.id : null,
    memberIds,
  };
}

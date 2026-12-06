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
import {
  db,
  menaWhatsAppContentAssociations,
  menaWhatsAppMessages,
} from "@workspace/db";
import {
  canAttachWhatsAppAlbumMember,
  groupWhatsAppContentAssociations,
  whatsappAssociationPairKey,
  type WhatsAppContentAssociationDecision,
} from "./whatsapp-content-association-logic.ts";
import {
  WHATSAPP_MEDIA_GROUP_SOURCES,
  isConfirmedWhatsAppMediaGroupSource,
} from "./whatsapp-album-relations.ts";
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
 * Reads the group's association rows once and the bundle's A7 member overrides
 * once per resolution.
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

  // Single scan of `mena_whatsapp_content_associations` for this group, reused
  // across direct lookup, sibling-album lookup, and final album expansion.
  const associationRows = await db
    .select({
      leftMessageId: menaWhatsAppContentAssociations.leftMessageId,
      rightMessageId: menaWhatsAppContentAssociations.rightMessageId,
      decision: menaWhatsAppContentAssociations.decision,
      contentBundleId: menaWhatsAppContentAssociations.contentBundleId,
      createdAt: menaWhatsAppContentAssociations.createdAt,
    })
    .from(menaWhatsAppContentAssociations)
    .where(and(
      eq(menaWhatsAppContentAssociations.workspaceId, workspaceId),
      eq(menaWhatsAppContentAssociations.instanceName, message.instanceName),
      eq(menaWhatsAppContentAssociations.groupId, message.groupId),
    ));

  let bundle = groupWhatsAppContentAssociations([messageId], associationRows).get(messageId) ?? null;
  let bundleOverridesLoaded = false;
  let bundleOverrides: ReadonlyMap<string, boolean> | undefined;
  const loadBundleOverrides = async (bundleId: string) => {
    if (!bundleOverridesLoaded) {
      bundleOverridesLoaded = true;
      bundleOverrides = (await getWhatsAppBundleMemberOverrides(workspaceId, [bundleId])).get(bundleId);
    }
    return bundleOverrides;
  };

  // Cache confirmed album members fetched for the initial message so final
  // expansion doesn't re-query the exact same single-album ID.
  const initialAlbumId =
    message.mediaGroupId && isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource)
      ? message.mediaGroupId
      : null;
  let initialAlbumMembers: { id: string; mediaGroupId: string | null }[] | null = null;

  // An album member may have no explicit edge while another sibling is linked
  // to a caption. Look up all siblings together before treating it as standalone.
  if (!bundle && initialAlbumId) {
    const members = await loadAlbumMembers([initialAlbumId]);
    initialAlbumMembers = members;
    const siblingBundles = groupWhatsAppContentAssociations(
      members.map((item) => item.id),
      associationRows,
    );
    const bundles = new Map<string, { id: string; messageIds: string[] }>();
    for (const member of members) {
      const found = siblingBundles.get(member.id);
      if (found) bundles.set(found.id, found);
    }
    if (bundles.size > 1) return { ...result, conflict: true };
    bundle = bundles.size === 1 ? [...bundles.values()][0]! : null;
    if (!bundle) return { ...result, memberIds: members.map((item) => item.id).sort() };
    // A photo explicitly detached from this bundle by the merchant does not
    // join it (and does not conflict with it): it forms a split-off group with
    // any other album siblings detached from the same bundle.
    const overrides = await loadBundleOverrides(bundle.id);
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
  const overrides = await loadBundleOverrides(bundle.id);
  if (overrides?.get(messageId) === false) {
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
  const albumMembers =
    initialAlbumMembers && albumIds.length === 1 && albumIds[0] === initialAlbumId
      ? initialAlbumMembers
      : await loadAlbumMembers(albumIds);
  const unifiedMemberIds = new Set<string>(bundle.messageIds);
  if (albumMembers.length > 0) {
    const memberBundles = groupWhatsAppContentAssociations(
      albumMembers.map((item) => item.id),
      associationRows,
    );
    const decisions = new Map<string, WhatsAppContentAssociationDecision>();
    for (const row of associationRows) {
      decisions.set(
        whatsappAssociationPairKey(row.leftMessageId, row.rightMessageId),
        row.decision as WhatsAppContentAssociationDecision,
      );
    }
    for (const member of albumMembers) {
      if (overrides?.get(member.id) === false) continue;
      const existing = memberBundles.get(member.id);
      if ((existing && existing.id !== bundle.id) ||
        !canAttachWhatsAppAlbumMember(member.id, bundle, decisions)) {
        return { ...result, bundleId: bundle.id, conflict: true };
      }
      unifiedMemberIds.add(member.id);
      if (existing && existing.id === bundle.id) {
        for (const linkedId of existing.messageIds) {
          if (overrides?.get(linkedId) === false) continue;
          unifiedMemberIds.add(linkedId);
        }
      }
    }
  }
  const memberIds = [...unifiedMemberIds]
    .filter((id) => overrides?.get(id) !== false)
    .sort();
  if (memberIds.length === 0) return result;
  return {
    ...result,
    bundleId: memberIds.length > 1 ? bundle.id : null,
    memberIds,
  };
}

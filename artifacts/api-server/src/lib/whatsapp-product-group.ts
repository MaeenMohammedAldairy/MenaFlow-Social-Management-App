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
  /** Protocol counts include deliberately removed photos, never wait on them. */
  excludedAlbumCounts?: Record<string,number>;
  /** Album/bundle members marked `deleted` and stripped from `memberIds` so extraction still records `sealed_member_deleted`. */
  deletedMemberIds?: string[];
  transferredIds?: string[];
  primaryAdId?: string;
  coverMediaId?: string;
  /** True when stored state contradicts itself (mixed accepted components / refused album sibling). Never auto-resolved. */
  conflict: boolean;
};

type GroupMessageRow = {
  id: string;
  instanceName: string;
  groupId: string | null;
  mediaGroupId: string | null;
  mediaGroupSource: string | null;
  messageStatus: string | null;
};

type AssociationRow = {
  leftMessageId: string;
  rightMessageId: string;
  decision: WhatsAppContentAssociationDecision;
  contentBundleId: string | null;
  createdAt: Date;
};

type AlbumMemberRow = {
  id: string;
  mediaGroupId: string | null;
  messageStatus?: string | null;
};

type BundleOverridesResult = Awaited<
  ReturnType<typeof getWhatsAppBundleMemberOverrides>
>;

function groupScopeKey(instanceName: string, groupId: string): string {
  return `${instanceName}\0${groupId}`;
}

function albumScopeKey(
  instanceName: string,
  groupId: string,
  mediaGroupId: string,
): string {
  return `${instanceName}\0${groupId}\0${mediaGroupId}`;
}

function resolveLoadedProductGroup(input: {
  messageId: string;
  message: Omit<GroupMessageRow, "id">;
  associationRows: AssociationRow[];
  choices: BundleOverridesResult;
  loadAlbumMembersSync: (albumIds: string[]) => AlbumMemberRow[];
  loadAcceptedMembersSync: (messageIds: string[]) => GroupMessageRow[];
}): ProductGroupResolution {
  const { messageId, message, associationRows, choices } = input;
  const result = {
    instanceName: message.instanceName,
    groupId: message.groupId,
    memberIds: [messageId],
    bundleId: null as string | null,
    conflict: false,
  };
  if (!message.groupId) return result;

  let bundle =
    groupWhatsAppContentAssociations([messageId], associationRows).get(
      messageId,
    ) ?? null;
  // Resolve the destination component without expanding the transferred photo's
  // protocol album into it. Original album membership is never rewritten.
  const move = choices.moves.get(messageId);
  if (move) {
    const edge = associationRows.find(
      (row) => row.decision === "accepted" && row.contentBundleId === move.to,
    );
    if (!edge) return { ...result, conflict: true };
    bundle =
      groupWhatsAppContentAssociations([edge.leftMessageId], associationRows).get(
        edge.leftMessageId,
      ) ?? null;
    if (bundle?.id !== move.to) return { ...result, conflict: true };
  }

  const initialAlbumId =
    message.mediaGroupId &&
    isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource)
      ? message.mediaGroupId
      : null;
  let initialAlbumMembers: AlbumMemberRow[] | null = null;

  if (!bundle && initialAlbumId) {
    const members = input.loadAlbumMembersSync([initialAlbumId]);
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
    if (!bundle) {
      const deletedMemberIds = members
        .filter((item) => item.messageStatus === "deleted")
        .map((item) => item.id)
        .sort();
      const liveIds = members
        .filter((item) => item.messageStatus !== "deleted")
        .map((item) => item.id)
        .sort();
      return {
        ...result,
        ...(deletedMemberIds.length ? { deletedMemberIds } : {}),
        memberIds: liveIds.length > 0 ? liveIds : [messageId],
      };
    }
    const overrides = choices.members.get(bundle.id);
    if (overrides && overrides.get(messageId) === false) {
      const detachedIds = members
        .filter(
          (item) =>
            overrides.get(item.id) === false && !choices.moves.has(item.id),
        )
        .map((item) => item.id)
        .sort();
      return {
        ...result,
        memberIds: detachedIds.includes(messageId) ? detachedIds : [messageId],
      };
    }
  }
  if (!bundle) return result;
  const overrides = choices.members.get(bundle.id);
  if (overrides?.get(messageId) === false) {
    return { ...result, memberIds: [messageId] };
  }

  const acceptedMembers = input.loadAcceptedMembersSync(bundle.messageIds);
  const albumIds = [
    ...new Set(
      acceptedMembers.flatMap((member) =>
        member.mediaGroupId &&
        isConfirmedWhatsAppMediaGroupSource(member.mediaGroupSource)
          ? [member.mediaGroupId]
          : [],
      ),
    ),
  ];
  const albumMembers =
    initialAlbumMembers &&
    albumIds.length === 1 &&
    albumIds[0] === initialAlbumId
      ? initialAlbumMembers
      : input.loadAlbumMembersSync(albumIds);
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
      if (
        (existing && existing.id !== bundle.id) ||
        !canAttachWhatsAppAlbumMember(member.id, bundle, decisions)
      ) {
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
  const transferredIds: string[] = [];
  const excluded = new Map<string, number>();
  for (const member of albumMembers) {
    if (member.mediaGroupId && overrides?.get(member.id) === false) {
      excluded.set(
        member.mediaGroupId,
        (excluded.get(member.mediaGroupId) ?? 0) + 1,
      );
    }
  }
  for (const [id, transfer] of choices.moves) {
    if (transfer.to !== bundle.id) continue;
    if (
      associationRows.some(
        (row) =>
          row.decision !== "accepted" &&
          ((row.leftMessageId === id &&
            unifiedMemberIds.has(row.rightMessageId)) ||
            (row.rightMessageId === id &&
              unifiedMemberIds.has(row.leftMessageId))),
      )
    ) {
      return { ...result, conflict: true };
    }
    transferredIds.push(id);
    unifiedMemberIds.add(id);
  }
  const deletedIds = new Set<string>();
  if (message.messageStatus === "deleted") deletedIds.add(messageId);
  for (const member of acceptedMembers) {
    if (member.messageStatus === "deleted") deletedIds.add(member.id);
  }
  for (const member of albumMembers) {
    if (member.messageStatus === "deleted") deletedIds.add(member.id);
  }
  const activeCandidateIds = [...unifiedMemberIds]
    .filter((id) => overrides?.get(id) !== false)
    .sort();
  if (activeCandidateIds.length === 0) return result;
  const deletedMemberIds = activeCandidateIds.filter((id) =>
    deletedIds.has(id),
  );
  const memberIds = activeCandidateIds.filter((id) => !deletedIds.has(id));
  if (memberIds.length === 0) {
    return {
      ...result,
      ...(deletedMemberIds.length ? { deletedMemberIds } : {}),
    };
  }
  return {
    ...result,
    ...(excluded.size
      ? { excludedAlbumCounts: Object.fromEntries(excluded) }
      : {}),
    ...(deletedMemberIds.length ? { deletedMemberIds } : {}),
    ...(transferredIds.length ? { transferredIds: transferredIds.sort() } : {}),
    ...(choices.ads.has(bundle.id) &&
    memberIds.includes(choices.ads.get(bundle.id)!)
      ? { primaryAdId: choices.ads.get(bundle.id) }
      : {}),
    ...(choices.covers.has(bundle.id)
      ? { coverMediaId: choices.covers.get(bundle.id) }
      : {}),
    bundleId: memberIds.length > 1 ? bundle.id : null,
    memberIds,
  };
}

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
  reader: Pick<typeof db,"select"> = db,
): Promise<ProductGroupResolution | null> {
  const [message] = await reader
    .select({
      instanceName: menaWhatsAppMessages.instanceName,
      groupId: menaWhatsAppMessages.groupId,
      mediaGroupId: menaWhatsAppMessages.mediaGroupId,
      mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
      messageStatus: menaWhatsAppMessages.messageStatus,
    })
    .from(menaWhatsAppMessages)
    .where(and(
      eq(menaWhatsAppMessages.id, messageId),
      eq(menaWhatsAppMessages.workspaceId, workspaceId),
    ))
    .limit(1);
  if (!message) return null;
  if (!message.groupId) {
    return {
      instanceName: message.instanceName,
      groupId: message.groupId,
      memberIds: [messageId],
      bundleId: null,
      conflict: false,
    };
  }
  const loadAlbumMembers = async (
    albumIds: string[],
  ): Promise<AlbumMemberRow[]> => {
    if (albumIds.length === 0) return [];
    return reader
      .select({
        id: menaWhatsAppMessages.id,
        mediaGroupId: menaWhatsAppMessages.mediaGroupId,
        messageStatus: menaWhatsAppMessages.messageStatus,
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
  const associationRows = await reader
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
  const activeIds = associationRows.flatMap(edge => edge.decision === "accepted" && edge.contentBundleId ? [edge.contentBundleId] : []);
  const choices = await getWhatsAppBundleMemberOverrides(workspaceId,activeIds,reader);
  // Resolve the destination component without expanding the transferred photo's
  // protocol album into it. Original album membership is never rewritten.
  const move = choices.moves.get(messageId);
  if (move) {
    const edge = associationRows.find(row => row.decision === "accepted" && row.contentBundleId === move.to);
    if (!edge) {
      return {
        instanceName: message.instanceName,
        groupId: message.groupId,
        memberIds: [messageId],
        bundleId: null,
        conflict: true,
      };
    }
    bundle = groupWhatsAppContentAssociations([edge.leftMessageId],associationRows).get(edge.leftMessageId) ?? null;
    if (bundle?.id !== move.to) {
      return {
        instanceName: message.instanceName,
        groupId: message.groupId,
        memberIds: [messageId],
        bundleId: null,
        conflict: true,
      };
    }
  }

  // Cache confirmed album members fetched for the initial message so final
  // expansion doesn't re-query the exact same single-album ID.
  const initialAlbumId =
    message.mediaGroupId && isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource)
      ? message.mediaGroupId
      : null;
  let initialAlbumMembers: AlbumMemberRow[] | null = null;
  const albumCache = new Map<string, AlbumMemberRow[]>();

  if (!bundle && initialAlbumId) {
    initialAlbumMembers = await loadAlbumMembers([initialAlbumId]);
    albumCache.set(initialAlbumId, initialAlbumMembers);
    const siblingBundles = groupWhatsAppContentAssociations(
      initialAlbumMembers.map((item) => item.id),
      associationRows,
    );
    const bundles = new Map<string, { id: string; messageIds: string[] }>();
    for (const member of initialAlbumMembers) {
      const found = siblingBundles.get(member.id);
      if (found) bundles.set(found.id, found);
    }
    if (bundles.size === 1) bundle = [...bundles.values()][0]!;
  }

  const acceptedMembers = bundle
    ? await reader
        .select({
          id: menaWhatsAppMessages.id,
          instanceName: menaWhatsAppMessages.instanceName,
          groupId: menaWhatsAppMessages.groupId,
          mediaGroupId: menaWhatsAppMessages.mediaGroupId,
          mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
          messageStatus: menaWhatsAppMessages.messageStatus,
        })
        .from(menaWhatsAppMessages)
        .where(and(
          eq(menaWhatsAppMessages.workspaceId, workspaceId),
          eq(menaWhatsAppMessages.instanceName, message.instanceName),
          eq(menaWhatsAppMessages.groupId, message.groupId),
          inArray(menaWhatsAppMessages.id, bundle.messageIds),
        ))
    : [];
  const neededAlbumIds = [
    ...new Set(
      acceptedMembers.flatMap((member) =>
        member.mediaGroupId &&
        isConfirmedWhatsAppMediaGroupSource(member.mediaGroupSource) &&
        !albumCache.has(member.mediaGroupId)
          ? [member.mediaGroupId]
          : [],
      ),
    ),
  ];
  if (neededAlbumIds.length > 0) {
    const loaded = await loadAlbumMembers(neededAlbumIds);
    for (const albumId of neededAlbumIds) {
      albumCache.set(
        albumId,
        loaded.filter((row) => row.mediaGroupId === albumId),
      );
    }
  }

  return resolveLoadedProductGroup({
    messageId,
    message,
    associationRows,
    choices,
    loadAlbumMembersSync: (albumIds) =>
      albumIds.flatMap((albumId) => albumCache.get(albumId) ?? []),
    loadAcceptedMembersSync: () => acceptedMembers,
  });
}

/**
 * Batched variant of `resolveProductGroup` for list endpoints: loads messages,
 * group associations, A7 bundle overrides, accepted bundle members, and album
 * siblings in at most 6 queries instead of 3–5 sequential round trips per card,
 * then feeds every message through the exact same pure resolver.
 */
export async function resolveProductGroups(
  workspaceId: string,
  messageIds: readonly string[],
  reader: Pick<typeof db, "select"> = db,
): Promise<Map<string, ProductGroupResolution | null>> {
  const uniqueIds = [...new Set(messageIds.filter(Boolean))];
  const results = new Map<string, ProductGroupResolution | null>();
  if (uniqueIds.length === 0) return results;

  const initialRows = await reader
    .select({
      id: menaWhatsAppMessages.id,
      instanceName: menaWhatsAppMessages.instanceName,
      groupId: menaWhatsAppMessages.groupId,
      mediaGroupId: menaWhatsAppMessages.mediaGroupId,
      mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
      messageStatus: menaWhatsAppMessages.messageStatus,
    })
    .from(menaWhatsAppMessages)
    .where(
      and(
        eq(menaWhatsAppMessages.workspaceId, workspaceId),
        inArray(menaWhatsAppMessages.id, uniqueIds),
      ),
    );
  const messageById = new Map<string, GroupMessageRow>(
    initialRows.map((row) => [row.id, row]),
  );

  const uniqueGroupIds = [
    ...new Set(
      initialRows
        .map((row) => row.groupId)
        .filter((groupId): groupId is string => Boolean(groupId)),
    ),
  ];
  const groupKeys = new Set(
    initialRows
      .filter((row): row is GroupMessageRow & { groupId: string } =>
        Boolean(row.groupId),
      )
      .map((row) => groupScopeKey(row.instanceName, row.groupId)),
  );

  const associationsByGroup = new Map<string, AssociationRow[]>();
  const activeBundleIds: string[] = [];
  if (uniqueGroupIds.length > 0) {
    const allAssociationRows = await reader
      .select({
        instanceName: menaWhatsAppContentAssociations.instanceName,
        groupId: menaWhatsAppContentAssociations.groupId,
        leftMessageId: menaWhatsAppContentAssociations.leftMessageId,
        rightMessageId: menaWhatsAppContentAssociations.rightMessageId,
        decision: menaWhatsAppContentAssociations.decision,
        contentBundleId: menaWhatsAppContentAssociations.contentBundleId,
        createdAt: menaWhatsAppContentAssociations.createdAt,
      })
      .from(menaWhatsAppContentAssociations)
      .where(
        and(
          eq(menaWhatsAppContentAssociations.workspaceId, workspaceId),
          inArray(menaWhatsAppContentAssociations.groupId, uniqueGroupIds),
        ),
      );
    for (const row of allAssociationRows) {
      const key = groupScopeKey(row.instanceName, row.groupId);
      if (!groupKeys.has(key)) continue;
      const list = associationsByGroup.get(key) ?? [];
      list.push({
        leftMessageId: row.leftMessageId,
        rightMessageId: row.rightMessageId,
        decision: row.decision,
        contentBundleId: row.contentBundleId,
        createdAt: row.createdAt,
      });
      associationsByGroup.set(key, list);
      if (row.decision === "accepted" && row.contentBundleId) {
        activeBundleIds.push(row.contentBundleId);
      }
    }
  }

  const choices = await getWhatsAppBundleMemberOverrides(
    workspaceId,
    activeBundleIds,
    reader,
  );

  const initialAlbumIds = [
    ...new Set(
      initialRows.flatMap((row) =>
        row.groupId &&
        row.mediaGroupId &&
        isConfirmedWhatsAppMediaGroupSource(row.mediaGroupSource)
          ? [row.mediaGroupId]
          : [],
      ),
    ),
  ];
  const albumMembersByKey = new Map<string, AlbumMemberRow[]>();
  const loadAlbums = async (albumIds: readonly string[]) => {
    const pending = [...new Set(albumIds)];
    if (pending.length === 0 || uniqueGroupIds.length === 0) return;
    const rows = await reader
      .select({
        id: menaWhatsAppMessages.id,
        instanceName: menaWhatsAppMessages.instanceName,
        groupId: menaWhatsAppMessages.groupId,
        mediaGroupId: menaWhatsAppMessages.mediaGroupId,
        messageStatus: menaWhatsAppMessages.messageStatus,
      })
      .from(menaWhatsAppMessages)
      .where(
        and(
          eq(menaWhatsAppMessages.workspaceId, workspaceId),
          inArray(menaWhatsAppMessages.groupId, uniqueGroupIds),
          inArray(menaWhatsAppMessages.mediaGroupId, pending),
          inArray(menaWhatsAppMessages.mediaGroupSource, [
            ...WHATSAPP_MEDIA_GROUP_SOURCES,
          ]),
        ),
      );
    for (const row of rows) {
      if (!row.groupId || !row.mediaGroupId) continue;
      if (!groupKeys.has(groupScopeKey(row.instanceName, row.groupId))) continue;
      const key = albumScopeKey(row.instanceName, row.groupId, row.mediaGroupId);
      const list = albumMembersByKey.get(key) ?? [];
      list.push({
        id: row.id,
        mediaGroupId: row.mediaGroupId,
        messageStatus: row.messageStatus,
      });
      albumMembersByKey.set(key, list);
    }
  };
  await loadAlbums(initialAlbumIds);

  const acceptedMemberIdsToFetch = new Set<string>();
  for (const messageId of uniqueIds) {
    const message = messageById.get(messageId);
    if (!message || !message.groupId) continue;
    const associationRows =
      associationsByGroup.get(groupScopeKey(message.instanceName, message.groupId)) ??
      [];
    let bundle =
      groupWhatsAppContentAssociations([messageId], associationRows).get(
        messageId,
      ) ?? null;
    const move = choices.moves.get(messageId);
    if (move) {
      const edge = associationRows.find(
        (row) => row.decision === "accepted" && row.contentBundleId === move.to,
      );
      if (!edge) continue;
      bundle =
        groupWhatsAppContentAssociations(
          [edge.leftMessageId],
          associationRows,
        ).get(edge.leftMessageId) ?? null;
      if (bundle?.id !== move.to) continue;
    }
    if (
      !bundle &&
      message.mediaGroupId &&
      isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource)
    ) {
      const siblings =
        albumMembersByKey.get(
          albumScopeKey(
            message.instanceName,
            message.groupId,
            message.mediaGroupId,
          ),
        ) ?? [];
      const siblingBundles = groupWhatsAppContentAssociations(
        siblings.map((item) => item.id),
        associationRows,
      );
      const bundles = new Map<string, { id: string; messageIds: string[] }>();
      for (const sibling of siblings) {
        const found = siblingBundles.get(sibling.id);
        if (found) bundles.set(found.id, found);
      }
      if (bundles.size === 1) bundle = [...bundles.values()][0]!;
    }
    if (bundle) {
      for (const memberId of bundle.messageIds) {
        acceptedMemberIdsToFetch.add(memberId);
      }
    }
  }

  const acceptedMemberByKey = new Map<string, GroupMessageRow>();
  if (acceptedMemberIdsToFetch.size > 0) {
    const acceptedRows = await reader
      .select({
        id: menaWhatsAppMessages.id,
        instanceName: menaWhatsAppMessages.instanceName,
        groupId: menaWhatsAppMessages.groupId,
        mediaGroupId: menaWhatsAppMessages.mediaGroupId,
        mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
        messageStatus: menaWhatsAppMessages.messageStatus,
      })
      .from(menaWhatsAppMessages)
      .where(
        and(
          eq(menaWhatsAppMessages.workspaceId, workspaceId),
          inArray(menaWhatsAppMessages.id, [...acceptedMemberIdsToFetch]),
        ),
      );
    for (const row of acceptedRows) {
      if (!row.groupId) continue;
      acceptedMemberByKey.set(
        `${groupScopeKey(row.instanceName, row.groupId)}\0${row.id}`,
        row,
      );
    }
    const extraAlbumIds = [
      ...new Set(
        acceptedRows.flatMap((row) =>
          row.groupId &&
          row.mediaGroupId &&
          isConfirmedWhatsAppMediaGroupSource(row.mediaGroupSource) &&
          !initialAlbumIds.includes(row.mediaGroupId)
            ? [row.mediaGroupId]
            : [],
        ),
      ),
    ];
    await loadAlbums(extraAlbumIds);
  }

  for (const messageId of uniqueIds) {
    const message = messageById.get(messageId);
    if (!message) {
      results.set(messageId, null);
      continue;
    }
    if (!message.groupId) {
      results.set(messageId, {
        instanceName: message.instanceName,
        groupId: message.groupId,
        memberIds: [messageId],
        bundleId: null,
        conflict: false,
      });
      continue;
    }
    const gKey = groupScopeKey(message.instanceName, message.groupId);
    const associationRows = associationsByGroup.get(gKey) ?? [];
    results.set(
      messageId,
      resolveLoadedProductGroup({
        messageId,
        message,
        associationRows,
        choices,
        loadAlbumMembersSync: (albumIds) =>
          albumIds.flatMap(
            (albumId) =>
              albumMembersByKey.get(
                albumScopeKey(
                  message.instanceName,
                  message.groupId!,
                  albumId,
                ),
              ) ?? [],
          ),
        loadAcceptedMembersSync: (ids) =>
          ids.flatMap((id) => {
            const found = acceptedMemberByKey.get(`${gKey}\0${id}`);
            return found ? [found] : [];
          }),
      }),
    );
  }
  return results;
}

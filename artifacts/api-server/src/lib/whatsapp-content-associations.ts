import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  db,
  menaWhatsAppContentAssociations,
  menaWhatsAppGroupSelections,
  menaWhatsAppGroups,
  menaWhatsAppMessages,
  productExtractionSources,
  whatsappProductExtractionJobs,
} from "@workspace/db";
import {
  findWhatsAppProductBundleSuggestions,
  selectAutoAcceptableProductBundleSuggestions,
  type WhatsAppSuggestionMessage,
} from "./whatsapp-association-suggestions.ts";
import {
  areWhatsAppMessagesInSameContentScope as messagesShareContentScope,
  connectedWhatsAppMessageIds,
  groupWhatsAppContentAssociations,
  normalizeWhatsAppAssociationPair,
  whatsAppContentAssociationComponents,
  whatsappAssociationPairKey,
  whatsappProductBundleId,
  type WhatsAppContentAssociationDecision,
} from "./whatsapp-content-association-logic.ts";
import { GROUP_REOPEN_MEMBER_LIMIT, reopenWhatsAppProductExtractionGroup } from "./whatsapp-product-group-reopen.ts";
import { WHATSAPP_MEDIA_GROUP_SOURCES, isConfirmedWhatsAppMediaGroupSource } from "./whatsapp-album-relations.ts";

export {
  areWhatsAppMessagesInSameContentScope,
  connectedWhatsAppMessageIds,
  normalizeWhatsAppAssociationPair,
  whatsappAssociationPairKey,
  whatsappProductBundleId,
} from "./whatsapp-content-association-logic.ts";
export type { WhatsAppContentAssociationDecision } from "./whatsapp-content-association-logic.ts";

type AssociationTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Find jobs whose current confirmed component can contain either endpoint.
 * This is a wake-up scope only: it never accepts an edge or asserts that an
 * ambiguous album belongs to a bundle. The worker re-resolves that itself. */
async function affectedAssociationMessageIds(
  transaction: AssociationTransaction,
  scope: AssociationScope,
  endpoints: readonly string[],
): Promise<string[]> {
  const edges = await transaction.select({
    leftMessageId: menaWhatsAppContentAssociations.leftMessageId,
    rightMessageId: menaWhatsAppContentAssociations.rightMessageId,
    decision: menaWhatsAppContentAssociations.decision,
  }).from(menaWhatsAppContentAssociations).where(and(
    eq(menaWhatsAppContentAssociations.workspaceId, scope.workspaceId),
    eq(menaWhatsAppContentAssociations.instanceName, scope.instanceName),
    eq(menaWhatsAppContentAssociations.groupId, scope.groupId),
  ));
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.decision !== "accepted") continue;
    adjacency.set(edge.leftMessageId, [...(adjacency.get(edge.leftMessageId) ?? []), edge.rightMessageId]);
    adjacency.set(edge.rightMessageId, [...(adjacency.get(edge.rightMessageId) ?? []), edge.leftMessageId]);
  }
  const found = new Set(endpoints);
  const expandedEdges = new Set<string>();
  const inspected = new Set<string>();
  const seenAlbums = new Set<string>();
  while (true) {
    const pending = [...found].filter((id) => !expandedEdges.has(id));
    while (pending.length) {
      const id = pending.pop()!;
      if (expandedEdges.has(id)) continue;
      expandedEdges.add(id);
      for (const connected of adjacency.get(id) ?? []) {
        if (!found.has(connected)) { found.add(connected); pending.push(connected); }
      }
    }
    const frontier = [...found].filter((id) => !inspected.has(id));
    if (!frontier.length) break;
    frontier.forEach((id) => inspected.add(id));
    const members = await transaction.select({
      mediaGroupId: menaWhatsAppMessages.mediaGroupId,
      mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
    }).from(menaWhatsAppMessages).where(and(
      eq(menaWhatsAppMessages.workspaceId, scope.workspaceId),
      eq(menaWhatsAppMessages.instanceName, scope.instanceName),
      eq(menaWhatsAppMessages.groupId, scope.groupId),
      inArray(menaWhatsAppMessages.id, frontier),
    ));
    const albums = [...new Set(members.flatMap((member) =>
      member.mediaGroupId && isConfirmedWhatsAppMediaGroupSource(member.mediaGroupSource) && !seenAlbums.has(member.mediaGroupId)
        ? [member.mediaGroupId] : [],
    ))];
    if (!albums.length) continue;
    albums.forEach((id) => seenAlbums.add(id));
    const siblings = await transaction.select({ id: menaWhatsAppMessages.id }).from(menaWhatsAppMessages).where(and(
      eq(menaWhatsAppMessages.workspaceId, scope.workspaceId),
      eq(menaWhatsAppMessages.instanceName, scope.instanceName),
      eq(menaWhatsAppMessages.groupId, scope.groupId),
      inArray(menaWhatsAppMessages.mediaGroupId, albums),
      inArray(menaWhatsAppMessages.mediaGroupSource, [...WHATSAPP_MEDIA_GROUP_SOURCES]),
    ));
    siblings.forEach((item) => found.add(item.id));
  }
  return [...found].sort();
}

/** Resume only requests that were already waiting on a decision. A worker that
 * is still checking associations gets a newer generation, so it cannot park
 * on the just-resolved decision after this transaction commits. */
async function resumeRejectedAssociationRequests(
  transaction: AssociationTransaction,
  workspaceId: string,
  messageIds: readonly string[],
  invalidateCheckingWorkers: boolean,
  invalidateExtractingWorkers = false,
): Promise<void> {
  const jobs = await transaction.select().from(whatsappProductExtractionJobs).where(and(
    eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
    inArray(whatsappProductExtractionJobs.messageId, [...messageIds]),
  )).orderBy(asc(whatsappProductExtractionJobs.id)).for("update");
  const now = new Date();
  for (const job of jobs) {
    const waitingForDecision = job.status === "waiting_association" &&
      job.lastError === "WHATSAPP_CONTENT_ASSOCIATION_REQUIRES_REVIEW";
    const checking = invalidateCheckingWorkers && job.status === "processing" &&
      (invalidateExtractingWorkers || job.stage !== "extraction");
    if (!waitingForDecision && !checking) continue;
    await transaction.update(whatsappProductExtractionJobs).set(waitingForDecision ? {
      status: "pending", stage: "received", lastError: null, reasonCode: null,
      claimToken: null, nextRunAt: now, updatedAt: now,
    } : {
      requestGeneration: job.requestGeneration + 1, updatedAt: now,
    }).where(and(
      eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
      eq(whatsappProductExtractionJobs.id, job.id),
    ));
  }
}

type AssociationScope = {
  workspaceId: string;
  instanceName: string;
  groupId: string;
};

type AssociationEdge = {
  leftMessageId: string;
  rightMessageId: string;
  decision: WhatsAppContentAssociationDecision;
  contentBundleId: string | null;
  createdAt: Date;
};

export class WhatsAppContentAssociationError extends Error {
  readonly code:
    | "MESSAGE_SCOPE_MISMATCH"
    | "GROUP_NOT_SELECTED"
    | "MESSAGE_NOT_AVAILABLE"
    | "ASSOCIATION_DECISION_CONFLICT"
    | "ASSOCIATION_DECISION_NOT_FOUND"
    | "ASSOCIATION_BUNDLE_TOO_LARGE";

  constructor(
    code:
      | "MESSAGE_SCOPE_MISMATCH"
      | "GROUP_NOT_SELECTED"
      | "MESSAGE_NOT_AVAILABLE"
      | "ASSOCIATION_DECISION_CONFLICT"
      | "ASSOCIATION_DECISION_NOT_FOUND"
      | "ASSOCIATION_BUNDLE_TOO_LARGE",
  ) {
    super(code);
    this.code = code;
  }
}

/** Lock and validate the pair's ownership, provider group, and current selection.
 * Undo is allowed for deleted messages so a stale accepted bundle can still be
 * corrected after its source message was hidden. */
async function loadAssociationContext(
  transaction: AssociationTransaction,
  input: {
    workspaceId: string;
    leftMessageId: string;
    rightMessageId: string;
  },
  allowDeletedMessages = false,
) {
  const [leftMessage] = await transaction
    .select({
      id: menaWhatsAppMessages.id,
      ownerId: menaWhatsAppMessages.ownerId,
      workspaceId: menaWhatsAppMessages.workspaceId,
      instanceName: menaWhatsAppMessages.instanceName,
      groupId: menaWhatsAppMessages.groupId,
      groupJid: menaWhatsAppMessages.groupJid,
      messageStatus: menaWhatsAppMessages.messageStatus,
      mediaGroupId: menaWhatsAppMessages.mediaGroupId,
      mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
    })
    .from(menaWhatsAppMessages)
    .where(and(
      eq(menaWhatsAppMessages.id, input.leftMessageId),
      eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
    ))
    .limit(1);
  const [rightMessage] = await transaction
    .select({
      id: menaWhatsAppMessages.id,
      ownerId: menaWhatsAppMessages.ownerId,
      workspaceId: menaWhatsAppMessages.workspaceId,
      instanceName: menaWhatsAppMessages.instanceName,
      groupId: menaWhatsAppMessages.groupId,
      groupJid: menaWhatsAppMessages.groupJid,
      messageStatus: menaWhatsAppMessages.messageStatus,
      mediaGroupId: menaWhatsAppMessages.mediaGroupId,
      mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
    })
    .from(menaWhatsAppMessages)
    .where(and(
      eq(menaWhatsAppMessages.id, input.rightMessageId),
      eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
    ))
    .limit(1);
  if (
    !leftMessage ||
    !rightMessage ||
    !leftMessage.groupId ||
    !messagesShareContentScope(leftMessage, rightMessage)
  ) {
    throw new WhatsAppContentAssociationError("MESSAGE_SCOPE_MISMATCH");
  }
  if (
    !allowDeletedMessages &&
    (leftMessage.messageStatus === "deleted" ||
      rightMessage.messageStatus === "deleted")
  ) {
    throw new WhatsAppContentAssociationError("MESSAGE_NOT_AVAILABLE");
  }

  const [group] = await transaction
    .select({ parentGroupId: menaWhatsAppGroups.parentGroupId })
    .from(menaWhatsAppGroups)
    .where(and(
      eq(menaWhatsAppGroups.id, leftMessage.groupId),
      eq(menaWhatsAppGroups.workspaceId, input.workspaceId),
      eq(menaWhatsAppGroups.instanceName, leftMessage.instanceName),
    ))
    .limit(1)
    .for("update");
  if (!group) {
    throw new WhatsAppContentAssociationError("MESSAGE_SCOPE_MISMATCH");
  }
  const selectableGroupIds = [
    leftMessage.groupId,
    group.parentGroupId,
  ].filter((id): id is string => Boolean(id));
  const selections = await transaction
    .select({
      id: menaWhatsAppGroupSelections.id,
      productAutoExtract: menaWhatsAppGroupSelections.productAutoExtract,
    })
    .from(menaWhatsAppGroupSelections)
    .where(and(
      eq(menaWhatsAppGroupSelections.workspaceId, input.workspaceId),
      eq(menaWhatsAppGroupSelections.instanceName, leftMessage.instanceName),
      eq(menaWhatsAppGroupSelections.selected, true),
      inArray(menaWhatsAppGroupSelections.groupId, selectableGroupIds),
    ));
  if (selections.length === 0) {
    throw new WhatsAppContentAssociationError("GROUP_NOT_SELECTED");
  }

  return {
    leftMessage,
    rightMessage,
    selections,
    scope: {
      workspaceId: input.workspaceId,
      instanceName: leftMessage.instanceName,
      groupId: leftMessage.groupId,
    },
  };
}

export async function getWhatsAppContentAssociationDecisions(
  scope: AssociationScope,
): Promise<Map<string, WhatsAppContentAssociationDecision>> {
  const rows = await db
    .select({
      leftMessageId: menaWhatsAppContentAssociations.leftMessageId,
      rightMessageId: menaWhatsAppContentAssociations.rightMessageId,
      decision: menaWhatsAppContentAssociations.decision,
    })
    .from(menaWhatsAppContentAssociations)
    .where(and(
      eq(menaWhatsAppContentAssociations.workspaceId, scope.workspaceId),
      eq(menaWhatsAppContentAssociations.instanceName, scope.instanceName),
      eq(menaWhatsAppContentAssociations.groupId, scope.groupId),
    ));
  return new Map(rows.map((row) => [
    whatsappAssociationPairKey(row.leftMessageId, row.rightMessageId),
    row.decision,
  ]));
}

/** Load decisions once for every group represented on a page. */
export async function getWhatsAppPageAssociations(
  scope: { workspaceId: string; instanceName: string },
  messageIdsByGroup: ReadonlyMap<string, readonly string[]>,
): Promise<{
  bundlesByMessage: Map<string, { id: string; messageIds: string[] }>;
  decisionsByGroup: Map<string, Map<string, WhatsAppContentAssociationDecision>>;
  associationRowsByGroup: Map<string, AssociationEdge[]>;
}> {
  const groupIds = [...messageIdsByGroup.keys()];
  const bundlesByMessage = new Map<string, { id: string; messageIds: string[] }>();
  const decisionsByGroup = new Map<string, Map<string, WhatsAppContentAssociationDecision>>();
  const associationRowsByGroup = new Map<string, AssociationEdge[]>();
  if (groupIds.length === 0) return { bundlesByMessage, decisionsByGroup, associationRowsByGroup };
  const rows = await db.select({
    groupId: menaWhatsAppContentAssociations.groupId,
    leftMessageId: menaWhatsAppContentAssociations.leftMessageId,
    rightMessageId: menaWhatsAppContentAssociations.rightMessageId,
    decision: menaWhatsAppContentAssociations.decision,
    contentBundleId: menaWhatsAppContentAssociations.contentBundleId,
    createdAt: menaWhatsAppContentAssociations.createdAt,
  }).from(menaWhatsAppContentAssociations).where(and(
    eq(menaWhatsAppContentAssociations.workspaceId, scope.workspaceId),
    eq(menaWhatsAppContentAssociations.instanceName, scope.instanceName),
    inArray(menaWhatsAppContentAssociations.groupId, groupIds),
  ));
  for (const row of rows) {
    const groupRows = associationRowsByGroup.get(row.groupId) ?? [];
    groupRows.push(row);
    associationRowsByGroup.set(row.groupId, groupRows);
    const decisions = decisionsByGroup.get(row.groupId) ?? new Map();
    decisions.set(whatsappAssociationPairKey(row.leftMessageId, row.rightMessageId), row.decision);
    decisionsByGroup.set(row.groupId, decisions);
  }
  for (const [groupId, ids] of messageIdsByGroup) {
    const groupRows = associationRowsByGroup.get(groupId) ?? [];
    for (const [id, bundle] of groupWhatsAppContentAssociations(ids, groupRows)) {
      bundlesByMessage.set(id, bundle);
    }
  }
  return { bundlesByMessage, decisionsByGroup, associationRowsByGroup };
}

export async function getWhatsAppContentBundle(
  scope: AssociationScope,
  messageId: string,
): Promise<{ id: string; messageIds: string[] } | null> {
  const rows = await db
    .select({
      leftMessageId: menaWhatsAppContentAssociations.leftMessageId,
      rightMessageId: menaWhatsAppContentAssociations.rightMessageId,
      decision: menaWhatsAppContentAssociations.decision,
      contentBundleId: menaWhatsAppContentAssociations.contentBundleId,
      createdAt: menaWhatsAppContentAssociations.createdAt,
    })
    .from(menaWhatsAppContentAssociations)
    .where(and(
      eq(menaWhatsAppContentAssociations.workspaceId, scope.workspaceId),
      eq(menaWhatsAppContentAssociations.instanceName, scope.instanceName),
      eq(menaWhatsAppContentAssociations.groupId, scope.groupId),
      eq(menaWhatsAppContentAssociations.decision, "accepted"),
    ));
  const messageIds = connectedWhatsAppMessageIds(messageId, rows);
  if (messageIds.length < 2) return null;
  const messageSet = new Set(messageIds);
  const bundle = rows
    .filter((row) =>
      messageSet.has(row.leftMessageId) && messageSet.has(row.rightMessageId),
    )
    .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
    .find((row) => row.contentBundleId)?.contentBundleId;
  if (!bundle) throw new Error("WHATSAPP_CONTENT_BUNDLE_MISSING");
  return { id: bundle, messageIds };
}

/** Persists the unambiguous suggestions so content is linked without a click. */
export const WHATSAPP_AUTO_ASSOCIATION_DECIDED_BY = "whatsapp-auto-association";

export async function autoAcceptWhatsAppSuggestions(input: {
  workspaceId: string;
  instanceName: string;
  groupId: string;
  messages: WhatsAppSuggestionMessage[];
  decidedBy?: string;
}): Promise<{ acceptedCount: number; messageIds: string[] }> {
  const scope = {
    workspaceId: input.workspaceId,
    instanceName: input.instanceName,
    groupId: input.groupId,
  };
  const suggestions = findWhatsAppProductBundleSuggestions(input.messages);
  const autoAcceptable = selectAutoAcceptableProductBundleSuggestions(suggestions);
  if (autoAcceptable.length === 0) return { acceptedCount: 0, messageIds: [] };
  const decisions = await getWhatsAppContentAssociationDecisions(scope);
  const edges = [...decisions].map(([pair, decision]) => {
    const [leftMessageId, rightMessageId] = pair.split("\u0000");
    return { leftMessageId, rightMessageId, decision };
  });
  const messagesById = new Map(input.messages.map((message) => [message.id, message]));
  const acceptedMessageIds = new Set<string>();
  let acceptedCount = 0;
  for (const suggestion of autoAcceptable) {
    const sourceMessage = messagesById.get(suggestion.sourceMessageId);
    const candidateMessage = messagesById.get(suggestion.candidateMessageId);
    // Two members of the same confirmed album are already grouped by WhatsApp;
    // never emit a redundant intra-album content association edge.
    if (
      sourceMessage?.mediaGroupId &&
      sourceMessage.mediaGroupId === candidateMessage?.mediaGroupId &&
      isConfirmedWhatsAppMediaGroupSource(sourceMessage.mediaGroupSource) &&
      isConfirmedWhatsAppMediaGroupSource(candidateMessage?.mediaGroupSource)
    ) continue;
    const pairKey = whatsappAssociationPairKey(
      suggestion.sourceMessageId,
      suggestion.candidateMessageId,
    );
    if (decisions.has(pairKey)) continue;
    const sourceComponent = connectedWhatsAppMessageIds(
      suggestion.sourceMessageId,
      edges,
    );
    const candidateAlbumMembers =
      candidateMessage?.mediaGroupId &&
      isConfirmedWhatsAppMediaGroupSource(candidateMessage.mediaGroupSource)
        ? input.messages
            .filter((item) =>
              item.mediaGroupId === candidateMessage.mediaGroupId &&
              isConfirmedWhatsAppMediaGroupSource(item.mediaGroupSource),
            )
            .map((item) => item.id)
        : [suggestion.candidateMessageId];
    const candidateComponentSet = new Set<string>();
    for (const memberId of candidateAlbumMembers) {
      for (const connectedId of connectedWhatsAppMessageIds(memberId, edges)) {
        candidateComponentSet.add(connectedId);
      }
    }
    const candidateComponent = [...candidateComponentSet];
    const sourceSet = new Set(sourceComponent);
    if (candidateComponent.some((id) => sourceSet.has(id))) continue;
    // Never auto-accept an unambiguous album link onto an album/photo that is
    // already attached to an existing accepted bundle (could be a different ad).
    if (suggestion.reason === "WHATSAPP_UNAMBIGUOUS_PRODUCT_ALBUM") {
      const albumMemberSet = new Set(candidateAlbumMembers);
      if (candidateComponent.some((id) => !albumMemberSet.has(id))) continue;
    }
    // A merchant's earlier "reject" is a decision, not an absent suggestion.
    if ([...sourceSet].some((id) =>
      candidateComponent.some((candidateId) =>
        decisions.get(whatsappAssociationPairKey(id, candidateId)) === "rejected",
      ),
    )) continue;
    try {
      await decideWhatsAppContentAssociation({
        decidedBy: input.decidedBy ?? WHATSAPP_AUTO_ASSOCIATION_DECIDED_BY,
        workspaceId: input.workspaceId,
        firstMessageId: suggestion.sourceMessageId,
        secondMessageId: suggestion.candidateMessageId,
        decision: "accepted",
      });
      edges.push({
        leftMessageId: normalizeWhatsAppAssociationPair(
          suggestion.sourceMessageId,
          suggestion.candidateMessageId,
        )[0],
        rightMessageId: normalizeWhatsAppAssociationPair(
          suggestion.sourceMessageId,
          suggestion.candidateMessageId,
        )[1],
        decision: "accepted",
      });
    } catch (error) {
      // Another request may have decided the pair between the read and write.
      if (
        error instanceof WhatsAppContentAssociationError &&
        (error.code === "ASSOCIATION_DECISION_CONFLICT" ||
          error.code === "ASSOCIATION_BUNDLE_TOO_LARGE")
      ) continue;
      throw error;
    }
    acceptedCount += 1;
    acceptedMessageIds.add(suggestion.sourceMessageId);
    acceptedMessageIds.add(suggestion.candidateMessageId);
  }
  return { acceptedCount, messageIds: [...acceptedMessageIds] };
}

export async function decideWhatsAppContentAssociation(input: {
  decidedBy: string;
  workspaceId: string;
  firstMessageId: string;
  secondMessageId: string;
  decision: WhatsAppContentAssociationDecision;
}): Promise<{ decision: WhatsAppContentAssociationDecision; contentBundleId: string | null }> {
  if (input.firstMessageId === input.secondMessageId) {
    throw new WhatsAppContentAssociationError("MESSAGE_SCOPE_MISMATCH");
  }
  const [leftMessageId, rightMessageId] = normalizeWhatsAppAssociationPair(
    input.firstMessageId,
    input.secondMessageId,
  );
  const decided = await db.transaction(async (transaction) => {
    const { leftMessage, rightMessage, selections, scope } =
      await loadAssociationContext(transaction, {
        workspaceId: input.workspaceId,
        leftMessageId,
        rightMessageId,
      });
    const [existing] = await transaction
      .select()
      .from(menaWhatsAppContentAssociations)
      .where(and(
        eq(menaWhatsAppContentAssociations.workspaceId, scope.workspaceId),
        eq(menaWhatsAppContentAssociations.instanceName, scope.instanceName),
        eq(menaWhatsAppContentAssociations.groupId, scope.groupId),
        eq(menaWhatsAppContentAssociations.leftMessageId, leftMessageId),
        eq(menaWhatsAppContentAssociations.rightMessageId, rightMessageId),
      ))
      .limit(1);
    if (existing) {
      if (existing.decision !== input.decision) {
        throw new WhatsAppContentAssociationError(
          "ASSOCIATION_DECISION_CONFLICT",
        );
      }
      // Repair previously parked requests across the confirmed components too.
      // A replay does not invalidate an active worker or create new jobs.
      const affected = await affectedAssociationMessageIds(transaction, scope, [leftMessageId, rightMessageId]);
      await resumeRejectedAssociationRequests(transaction, input.workspaceId, affected, false);
      return {
        decision: existing.decision,
        contentBundleId: existing.contentBundleId,
        // A replayed decision created no new group, so there is nothing to
        // re-read: the extraction that produced the current rows already saw
        // exactly these messages.
        bundleMemberIds: [leftMessageId, rightMessageId],
        replayed: true,
      };
    }

    // The group row is locked above. Check the complete graph under that lock,
    // including rejections: checking the requested pair alone allows a rejected
    // pair to be silently joined through another accepted message.
    const edges = await transaction
      .select({
        leftMessageId: menaWhatsAppContentAssociations.leftMessageId,
        rightMessageId: menaWhatsAppContentAssociations.rightMessageId,
        decision: menaWhatsAppContentAssociations.decision,
        contentBundleId: menaWhatsAppContentAssociations.contentBundleId,
        createdAt: menaWhatsAppContentAssociations.createdAt,
      })
      .from(menaWhatsAppContentAssociations)
      .where(and(
        eq(menaWhatsAppContentAssociations.workspaceId, scope.workspaceId),
        eq(menaWhatsAppContentAssociations.instanceName, scope.instanceName),
        eq(menaWhatsAppContentAssociations.groupId, scope.groupId),
      ));
    // Two messages that already share a confirmed WhatsApp album are already
    // grouped by the provider. Creating a redundant intra-album edge would form
    // a partial sub-album bundle that conflicts with later text-to-album links.
    const sameConfirmedAlbum = Boolean(
      leftMessage.mediaGroupId &&
      leftMessage.mediaGroupId === rightMessage.mediaGroupId &&
      isConfirmedWhatsAppMediaGroupSource(leftMessage.mediaGroupSource) &&
      isConfirmedWhatsAppMediaGroupSource(rightMessage.mediaGroupSource),
    );
    if (input.decision === "accepted" && sameConfirmedAlbum) {
      const albumSiblings = await transaction
        .select({ id: menaWhatsAppMessages.id })
        .from(menaWhatsAppMessages)
        .where(and(
          eq(menaWhatsAppMessages.workspaceId, scope.workspaceId),
          eq(menaWhatsAppMessages.instanceName, scope.instanceName),
          eq(menaWhatsAppMessages.groupId, scope.groupId),
          eq(menaWhatsAppMessages.mediaGroupId, leftMessage.mediaGroupId!),
          inArray(menaWhatsAppMessages.mediaGroupSource, [...WHATSAPP_MEDIA_GROUP_SOURCES]),
        ));
      const albumSiblingIds = new Set(albumSiblings.map((item) => item.id));
      const existingAlbumBundles = [...new Set(
        edges
          .filter((edge) =>
            edge.decision === "accepted" &&
            edge.contentBundleId &&
            (albumSiblingIds.has(edge.leftMessageId) || albumSiblingIds.has(edge.rightMessageId)),
          )
          .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
          .map((edge) => edge.contentBundleId!),
      )];
      if (existingAlbumBundles.length > 1) {
        throw new WhatsAppContentAssociationError("ASSOCIATION_DECISION_CONFLICT");
      }
      const affected = await affectedAssociationMessageIds(transaction, scope, [leftMessageId, rightMessageId]);
      await resumeRejectedAssociationRequests(transaction, input.workspaceId, affected, false);
      return {
        decision: "accepted" as const,
        contentBundleId: existingAlbumBundles[0] ?? null,
      };
    }

    const leftComponent = connectedWhatsAppMessageIds(leftMessageId, edges);
    const rightComponent = connectedWhatsAppMessageIds(rightMessageId, edges);
    const leftSet = new Set(leftComponent);
    const rightSet = new Set(rightComponent);

    // Expand each side across confirmed WhatsApp album siblings (and any
    // accepted bundles already attached to those siblings) so linking a text to
    // one photo of an album unifies with any existing bundle on another photo
    // of the same album instead of creating two conflicting bundle ids.
    const expandComponentWithConfirmedAlbums = async (
      componentIds: readonly string[],
    ): Promise<Set<string>> => {
      const expanded = new Set(componentIds);
      const componentRows = await transaction
        .select({
          id: menaWhatsAppMessages.id,
          mediaGroupId: menaWhatsAppMessages.mediaGroupId,
          mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
        })
        .from(menaWhatsAppMessages)
        .where(and(
          eq(menaWhatsAppMessages.workspaceId, scope.workspaceId),
          eq(menaWhatsAppMessages.instanceName, scope.instanceName),
          eq(menaWhatsAppMessages.groupId, scope.groupId),
          inArray(menaWhatsAppMessages.id, [...componentIds]),
        ));
      const confirmedAlbumIds = [...new Set(componentRows.flatMap((row) =>
        row.mediaGroupId && isConfirmedWhatsAppMediaGroupSource(row.mediaGroupSource)
          ? [row.mediaGroupId]
          : [],
      ))];
      if (confirmedAlbumIds.length === 0) return expanded;
      const albumSiblings = await transaction
        .select({ id: menaWhatsAppMessages.id })
        .from(menaWhatsAppMessages)
        .where(and(
          eq(menaWhatsAppMessages.workspaceId, scope.workspaceId),
          eq(menaWhatsAppMessages.instanceName, scope.instanceName),
          eq(menaWhatsAppMessages.groupId, scope.groupId),
          inArray(menaWhatsAppMessages.mediaGroupId, confirmedAlbumIds),
          inArray(menaWhatsAppMessages.mediaGroupSource, [...WHATSAPP_MEDIA_GROUP_SOURCES]),
        ));
      for (const sibling of albumSiblings) {
        const rejectedAgainstComponent = edges.some((edge) =>
          edge.decision === "rejected" &&
          ((edge.leftMessageId === sibling.id && expanded.has(edge.rightMessageId)) ||
            (edge.rightMessageId === sibling.id && expanded.has(edge.leftMessageId))),
        );
        if (rejectedAgainstComponent) continue;
        expanded.add(sibling.id);
        for (const connectedId of connectedWhatsAppMessageIds(sibling.id, edges)) {
          expanded.add(connectedId);
        }
      }
      return expanded;
    };

    const leftExpandedSet = input.decision === "accepted"
      ? await expandComponentWithConfirmedAlbums(leftComponent)
      : leftSet;
    const rightExpandedSet = input.decision === "accepted"
      ? await expandComponentWithConfirmedAlbums(rightComponent)
      : rightSet;

    const alreadyConnected = leftSet.has(rightMessageId);
    const rejectedAcrossComponents = edges.some((edge) =>
      edge.decision === "rejected" &&
      ((leftExpandedSet.has(edge.leftMessageId) && rightExpandedSet.has(edge.rightMessageId)) ||
        (leftExpandedSet.has(edge.rightMessageId) && rightExpandedSet.has(edge.leftMessageId))),
    );
    if ((input.decision === "accepted" && rejectedAcrossComponents) ||
        (input.decision === "rejected" && alreadyConnected)) {
      throw new WhatsAppContentAssociationError("ASSOCIATION_DECISION_CONFLICT");
    }

    let contentBundleId: string | null = null;
    // The messages the acceptance put into one group, reported to the caller so
    // extraction can be re-armed for the whole group rather than for the pair.
    let bundleMemberIds: string[] = [];
    if (input.decision === "accepted") {
      const combinedIds = new Set([...leftComponent, ...rightComponent]);
      if (combinedIds.size > GROUP_REOPEN_MEMBER_LIMIT) {
        throw new WhatsAppContentAssociationError("ASSOCIATION_BUNDLE_TOO_LARGE");
      }
      const combinedExpandedIds = new Set([...leftExpandedSet, ...rightExpandedSet]);
      const existingBundles = edges
        .filter((edge) =>
          edge.decision === "accepted" &&
          combinedExpandedIds.has(edge.leftMessageId) &&
          combinedExpandedIds.has(edge.rightMessageId) &&
          edge.contentBundleId,
        )
        .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
        .map((edge) => edge.contentBundleId!);
      contentBundleId = existingBundles[0] ??
        whatsappProductBundleId(scope, [...combinedIds]);
      bundleMemberIds = [...combinedIds];
      const bundleIdsToMerge = [...new Set(existingBundles)];
      if (bundleIdsToMerge.length > 0) {
        await transaction
          .update(menaWhatsAppContentAssociations)
          .set({ contentBundleId, updatedAt: new Date() })
          .where(and(
            eq(menaWhatsAppContentAssociations.workspaceId, scope.workspaceId),
            eq(menaWhatsAppContentAssociations.instanceName, scope.instanceName),
            eq(menaWhatsAppContentAssociations.groupId, scope.groupId),
            inArray(
              menaWhatsAppContentAssociations.contentBundleId,
              bundleIdsToMerge,
            ),
          ));
      }
    }

    await transaction
      .insert(menaWhatsAppContentAssociations)
      .values({
        id: randomUUID(),
        ownerId: leftMessage.ownerId,
        workspaceId: scope.workspaceId,
        instanceName: scope.instanceName,
        groupId: scope.groupId,
        leftMessageId,
        rightMessageId,
        decision: input.decision,
        contentBundleId,
        decidedBy: input.decidedBy,
      });
    const affected = await affectedAssociationMessageIds(transaction, scope, [leftMessageId, rightMessageId]);
    // Reopen and sibling wakeups must acquire every existing job in the same
    // order as group reopens, before updating either subset.
    await transaction.select({ id: whatsappProductExtractionJobs.id })
      .from(whatsappProductExtractionJobs).where(and(
        eq(whatsappProductExtractionJobs.workspaceId, input.workspaceId),
        inArray(whatsappProductExtractionJobs.messageId, affected),
      )).orderBy(asc(whatsappProductExtractionJobs.id)).for("update");
    if (input.decision === "rejected") {
      await resumeRejectedAssociationRequests(transaction, input.workspaceId, affected, true);
    }
    if (input.decision === "accepted" && bundleMemberIds.length > 1) {
      // A link on never-extracted messages is not an extraction request in
      // manual mode. Resume any request already in flight — and if any member
      // of the newly formed bundle was ALREADY extracted earlier (e.g. a text
      // offer extracted before its photo album was linked), reopen the group so
      // the merged text + photos are re-read together instead of leaving a
      // photo-less draft beside orphaned album cards.
      const [activeJob] = await transaction.select({ id: whatsappProductExtractionJobs.id })
        .from(whatsappProductExtractionJobs)
        .where(and(
          eq(whatsappProductExtractionJobs.workspaceId, input.workspaceId),
          inArray(whatsappProductExtractionJobs.messageId, affected),
          inArray(whatsappProductExtractionJobs.status, ["pending", "processing", "waiting_media", "waiting_association"]),
        ))
        .limit(1);
      const [priorExtraction] = activeJob
        ? [undefined]
        : await transaction.select({ suggestionId: productExtractionSources.suggestionId })
            .from(productExtractionSources)
            .where(and(
              eq(productExtractionSources.workspaceId, input.workspaceId),
              inArray(productExtractionSources.messageId, affected),
            ))
            .limit(1);
      if (selections.some((selection) => selection.productAutoExtract) || activeJob || priorExtraction) {
        await reopenWhatsAppProductExtractionGroup({
          workspaceId: input.workspaceId,
          messageIds: bundleMemberIds,
          reason: "association_accepted",
        }, transaction);
      }
      // Album siblings may carry the only existing request and are not always
      // explicit graph members. Do not create jobs for them; resume/invalidate
      // just the existing ones. The worker will re-resolve the new component.
      const explicit = new Set(bundleMemberIds);
      await resumeRejectedAssociationRequests(transaction, input.workspaceId, affected.filter((id) => !explicit.has(id)), true, true);
    }
    return { decision: input.decision, contentBundleId };
  });
  return {
    decision: decided.decision,
    contentBundleId: decided.contentBundleId,
  };
}

/**
 * Undo one saved acceptance without deleting its row. The pair becomes an
 * explicit rejection (so automatic matching cannot silently restore it), and
 * accepted edges are re-bundled if removing this edge splits the graph.
 */
export async function undoWhatsAppContentAssociation(input: {
  decidedBy: string;
  workspaceId: string;
  firstMessageId: string;
  secondMessageId: string;
}): Promise<{ undone: boolean; groupMembershipChanged: boolean }> {
  if (input.firstMessageId === input.secondMessageId) {
    throw new WhatsAppContentAssociationError("MESSAGE_SCOPE_MISMATCH");
  }
  const [leftMessageId, rightMessageId] = normalizeWhatsAppAssociationPair(
    input.firstMessageId,
    input.secondMessageId,
  );
  return db.transaction(async (transaction) => {
    const { scope, selections } = await loadAssociationContext(transaction, {
      workspaceId: input.workspaceId,
      leftMessageId,
      rightMessageId,
    }, true);
    const [existing] = await transaction
      .select()
      .from(menaWhatsAppContentAssociations)
      .where(and(
        eq(menaWhatsAppContentAssociations.workspaceId, scope.workspaceId),
        eq(menaWhatsAppContentAssociations.instanceName, scope.instanceName),
        eq(menaWhatsAppContentAssociations.groupId, scope.groupId),
        eq(menaWhatsAppContentAssociations.leftMessageId, leftMessageId),
        eq(menaWhatsAppContentAssociations.rightMessageId, rightMessageId),
      ))
      .limit(1)
      .for("update");
    if (!existing) {
      throw new WhatsAppContentAssociationError("ASSOCIATION_DECISION_NOT_FOUND");
    }
    if (existing.decision === "rejected") {
      return { undone: false, groupMembershipChanged: false };
    }

    const edges = await transaction
      .select({
        leftMessageId: menaWhatsAppContentAssociations.leftMessageId,
        rightMessageId: menaWhatsAppContentAssociations.rightMessageId,
        decision: menaWhatsAppContentAssociations.decision,
        contentBundleId: menaWhatsAppContentAssociations.contentBundleId,
        createdAt: menaWhatsAppContentAssociations.createdAt,
      })
      .from(menaWhatsAppContentAssociations)
      .where(and(
        eq(menaWhatsAppContentAssociations.workspaceId, scope.workspaceId),
        eq(menaWhatsAppContentAssociations.instanceName, scope.instanceName),
        eq(menaWhatsAppContentAssociations.groupId, scope.groupId),
      ));
    const originalComponent = connectedWhatsAppMessageIds(leftMessageId, edges);
    if (!originalComponent.includes(rightMessageId)) {
      throw new WhatsAppContentAssociationError("ASSOCIATION_DECISION_CONFLICT");
    }
    const affectedBefore = await affectedAssociationMessageIds(
      transaction,
      scope,
      [leftMessageId, rightMessageId],
    );
    if (
      originalComponent.length > GROUP_REOPEN_MEMBER_LIMIT ||
      affectedBefore.length > GROUP_REOPEN_MEMBER_LIMIT
    ) {
      throw new WhatsAppContentAssociationError("ASSOCIATION_BUNDLE_TOO_LARGE");
    }

    const now = new Date();
    const transitioned = await transaction
      .update(menaWhatsAppContentAssociations)
      .set({
        decision: "rejected",
        contentBundleId: null,
        decidedBy: input.decidedBy,
        updatedAt: now,
      })
      .where(and(
        eq(menaWhatsAppContentAssociations.workspaceId, scope.workspaceId),
        eq(menaWhatsAppContentAssociations.instanceName, scope.instanceName),
        eq(menaWhatsAppContentAssociations.groupId, scope.groupId),
        eq(menaWhatsAppContentAssociations.leftMessageId, leftMessageId),
        eq(menaWhatsAppContentAssociations.rightMessageId, rightMessageId),
        eq(menaWhatsAppContentAssociations.decision, "accepted"),
      ))
      .returning({ id: menaWhatsAppContentAssociations.id });
    if (transitioned.length === 0) {
      throw new WhatsAppContentAssociationError("ASSOCIATION_DECISION_CONFLICT");
    }

    const remainingEdges = edges.map((edge) =>
      edge.leftMessageId === leftMessageId &&
      edge.rightMessageId === rightMessageId
        ? { ...edge, decision: "rejected" as const, contentBundleId: null }
        : edge,
    );
    const components = whatsAppContentAssociationComponents(
      originalComponent,
      remainingEdges,
    );
    const groupMembershipChanged = components.length > 1;

    // A previous merge may have copied one bundle id onto all its edges. If the
    // graph now splits, give each remaining component its own deterministic id;
    // otherwise two separated cards would still render as one bundle.
    if (groupMembershipChanged) {
      for (const component of components) {
        if (component.length < 2) continue;
        const contentBundleId = whatsappProductBundleId(scope, component);
        await transaction
          .update(menaWhatsAppContentAssociations)
          .set({ contentBundleId, updatedAt: now })
          .where(and(
            eq(menaWhatsAppContentAssociations.workspaceId, scope.workspaceId),
            eq(menaWhatsAppContentAssociations.instanceName, scope.instanceName),
            eq(menaWhatsAppContentAssociations.groupId, scope.groupId),
            eq(menaWhatsAppContentAssociations.decision, "accepted"),
            inArray(menaWhatsAppContentAssociations.leftMessageId, component),
            inArray(menaWhatsAppContentAssociations.rightMessageId, component),
          ));
      }
    }

    const affectedAfter = await affectedAssociationMessageIds(
      transaction,
      scope,
      [leftMessageId, rightMessageId],
    );
    if (affectedAfter.length > GROUP_REOPEN_MEMBER_LIMIT) {
      throw new WhatsAppContentAssociationError("ASSOCIATION_BUNDLE_TOO_LARGE");
    }
    const [activeJob] = await transaction
      .select({ id: whatsappProductExtractionJobs.id })
      .from(whatsappProductExtractionJobs)
      .where(and(
        eq(whatsappProductExtractionJobs.workspaceId, input.workspaceId),
        inArray(whatsappProductExtractionJobs.messageId, affectedAfter),
        inArray(whatsappProductExtractionJobs.status, [
          "pending",
          "processing",
          "waiting_media",
          "waiting_association",
        ]),
      ))
      .limit(1);
    const [priorExtraction] = activeJob
      ? [undefined]
      : await transaction
          .select({ suggestionId: productExtractionSources.suggestionId })
          .from(productExtractionSources)
          .where(and(
            eq(productExtractionSources.workspaceId, input.workspaceId),
            inArray(productExtractionSources.messageId, affectedAfter),
          ))
          .limit(1);
    const shouldReopen = groupMembershipChanged && (
      selections.some((selection) => selection.productAutoExtract) ||
      Boolean(activeJob) ||
      Boolean(priorExtraction)
    );

    if (shouldReopen) {
      for (const component of components) {
        await reopenWhatsAppProductExtractionGroup({
          workspaceId: input.workspaceId,
          messageIds: component,
          reason: "association_reverted",
        }, transaction);
      }
    }

    // The explicit graph members were reopened above when necessary. Confirmed
    // album siblings can have their own jobs; wake those separately without
    // creating work for unrelated messages or invalidating a second time.
    if (shouldReopen) {
      const explicitMembers = new Set(originalComponent);
      const remainingAffected = affectedAfter.filter((id) => !explicitMembers.has(id));
      if (remainingAffected.length > 0) {
        await resumeRejectedAssociationRequests(
          transaction,
          input.workspaceId,
          remainingAffected,
          true,
          groupMembershipChanged,
        );
      }
    } else {
      await resumeRejectedAssociationRequests(
        transaction,
        input.workspaceId,
        affectedAfter,
        true,
        groupMembershipChanged,
      );
    }

    return { undone: true, groupMembershipChanged };
  });
}

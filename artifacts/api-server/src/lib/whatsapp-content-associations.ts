import { allowsAutomaticGrouping } from "./whatsapp-vision-grouping-policy.ts";
import type { LinkConflict } from "./whatsapp-association-suggestions.ts";
import { storedPhotoEvidence, bundleConflict } from "./whatsapp-bundle-quality.ts";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import {
  db,
  menaWhatsAppContentAssociations,
  menaWhatsAppGroupSelections,
  menaWhatsAppGroups,
  menaWhatsAppMessages,
  productExtractionSources,
  whatsappProductExtractionJobs,
} from "@workspace/db";
import { isWhatsAppPairWindowSettled } from "./whatsapp-product-bundle-settle.ts";
import {
  findWhatsAppProductBundleSuggestions,
  selectAutoAcceptableProductBundleSuggestions,
  type WhatsAppSuggestionMessage,
  type WhatsAppLinkEvidence,
} from "./whatsapp-association-suggestions.ts";
import {
  areWhatsAppMessagesInSameContentScope as messagesShareContentScope,
  connectedWhatsAppMessageIds,
  groupWhatsAppContentAssociations,
  isOptionalWhatsAppTableUnavailable,
  normalizeWhatsAppAssociationPair,
  whatsAppContentAssociationComponents,
  whatsappAssociationPairKey,
  whatsappProductBundleId,
  type WhatsAppContentAssociationDecision,
} from "./whatsapp-content-association-logic.ts";
import { GROUP_REOPEN_MEMBER_LIMIT, reopenWhatsAppProductExtractionGroup } from "./whatsapp-product-group-reopen.ts";
import { WHATSAPP_MEDIA_GROUP_SOURCES, isConfirmedWhatsAppMediaGroupSource } from "./whatsapp-album-relations.ts";
import {
  resolveWhatsAppSenderWithAliases,
  sameWhatsAppSender,
} from "./whatsapp-message-sender.ts";
import {
  getWhatsAppSenderAliasMap,
  getWhatsAppSenderPolicies,
  senderPolicyBlocksAutoLink,
  type SenderPolicy,
} from "./whatsapp-sender-registry.ts";
import {
  isWhatsAppLinkCandidateTableAvailable,
  persistWhatsAppLinkCandidates,
  syncWhatsAppLinkCandidatesForDecision,
} from "./whatsapp-link-candidates.ts";
import { menaProductExtractionEvents, menaWhatsAppBundleMemberOverrides as overrides } from "@workspace/db/schema";
import { logger } from "./logger.ts";
import { whatsappAssociationEvidenceColumns } from "./whatsapp-content-association-logic.ts";

export {
  areWhatsAppMessagesInSameContentScope,
  connectedWhatsAppMessageIds,
  normalizeWhatsAppAssociationPair,
  whatsappAssociationPairKey,
  whatsappAssociationEvidenceColumns,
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
  // Only the components these endpoints actually touch, walked outward, instead
  // of every edge in the group. The old full-group read made each decision pay
  // for the group's entire history — the O(E) cost M12 described — and the walk
  // below only ever needed the seeds' own components.
  const edges = await walkAcceptedComponent(transaction, scope, endpoints);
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
      deadLetterAt: null, claimToken: null, nextRunAt: now, updatedAt: now,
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
  decidedBy: string;
  leftMessageId: string;
  rightMessageId: string;
  decision: WhatsAppContentAssociationDecision;
  contentBundleId: string | null;
  createdAt: Date;
};

export type WhatsAppContentAssociationErrorCode =
  | "MESSAGE_SCOPE_MISMATCH"
  | "GROUP_NOT_SELECTED"
  | "MESSAGE_NOT_AVAILABLE"
  | "ASSOCIATION_DECISION_CONFLICT"
  | "ASSOCIATION_DECISION_NOT_FOUND"
  | "ASSOCIATION_BUNDLE_TOO_LARGE"
  | "CROSS_SENDER_AUTO_LINK_FORBIDDEN";

export class WhatsAppContentAssociationError extends Error {
  readonly code: WhatsAppContentAssociationErrorCode;

  readonly reviewReason?: LinkConflict;

  constructor(code: WhatsAppContentAssociationErrorCode, reviewReason?: LinkConflict) {
    super(code);
    this.code = code;
    this.reviewReason = reviewReason;
  }
}

/** System actors must never write cross-sender edges; humans may override. */
function isSystemAssociationActor(decidedBy: string): boolean {
  return decidedBy.startsWith("whatsapp-");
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
  const messageProjection = {
    id: menaWhatsAppMessages.id,
    ownerId: menaWhatsAppMessages.ownerId,
    workspaceId: menaWhatsAppMessages.workspaceId,
    instanceName: menaWhatsAppMessages.instanceName,
    groupId: menaWhatsAppMessages.groupId,
    groupJid: menaWhatsAppMessages.groupJid,
    senderId: menaWhatsAppMessages.senderId,
    messageStatus: menaWhatsAppMessages.messageStatus,
    mediaGroupId: menaWhatsAppMessages.mediaGroupId,
    mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
  };
  const [leftMessage] = await transaction
    .select(messageProjection)
    .from(menaWhatsAppMessages)
    .where(and(
      eq(menaWhatsAppMessages.id, input.leftMessageId),
      eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
    ))
    .limit(1);
  const [rightMessage] = await transaction
    .select(messageProjection)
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
  // Serialize every mutation of this group's association graph (auto-accept,
  // vision, human decide, undo/reset, batch) before any row/job lock is taken.
  // Transaction-scoped, so rollback or commit always releases it.
  await transaction.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(json_build_array(${input.workspaceId}::text, ${leftMessage.instanceName}::text, ${leftMessage.groupId}::text)::text, 41771))`,
  );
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
      linkAutomation: menaWhatsAppGroupSelections.linkAutomation,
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
    decidedBy: menaWhatsAppContentAssociations.decidedBy,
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

/**
 * Hard ceiling on how many edges one component walk may pull.
 *
 * The walks below used to read *every* accepted edge in the group and then look
 * for the one component containing a message — O(E) reads per interaction, and E
 * grows with the group's lifetime because nothing archives decisions. That is
 * invisible on a small group and quadratic in wall-clock on a busy one: opening a
 * page of messages, or refreshing one bundle, paid for the whole group's history.
 *
 * Walking outward from the requested message instead costs O(edges in its own
 * component), which is what the caller actually asked about. The cap keeps a
 * pathological group from turning one request into an unbounded scan; a component
 * larger than this is already refused by `GROUP_REOPEN_MEMBER_LIMIT` elsewhere,
 * so hitting it means the data is outside the shape the rest of the system
 * asserts, not that a legitimate bundle was truncated.
 */
const WHATSAPP_BUNDLE_WALK_EDGE_LIMIT = 512;

/**
 * Breadth-first walk of accepted edges starting from `seedIds`, fetching each
 * frontier's neighbours in one query instead of loading the group.
 */
async function walkAcceptedComponent(
  transaction: { select: typeof db.select } | typeof db,
  scope: AssociationScope,
  seedIds: readonly string[],
): Promise<AssociationEdge[]> {
  const seenEdges = new Set<string>();
  const collected: AssociationEdge[] = [];
  let frontier = [...new Set(seedIds)];
  const visited = new Set(frontier);
  while (frontier.length > 0) {
    const rows = await transaction
      .select({
        leftMessageId: menaWhatsAppContentAssociations.leftMessageId,
        rightMessageId: menaWhatsAppContentAssociations.rightMessageId,
        decision: menaWhatsAppContentAssociations.decision,
        contentBundleId: menaWhatsAppContentAssociations.contentBundleId,
        decidedBy: menaWhatsAppContentAssociations.decidedBy,
        createdAt: menaWhatsAppContentAssociations.createdAt,
      })
      .from(menaWhatsAppContentAssociations)
      .where(and(
        eq(menaWhatsAppContentAssociations.workspaceId, scope.workspaceId),
        eq(menaWhatsAppContentAssociations.instanceName, scope.instanceName),
        eq(menaWhatsAppContentAssociations.groupId, scope.groupId),
        eq(menaWhatsAppContentAssociations.decision, "accepted"),
        or(
          inArray(menaWhatsAppContentAssociations.leftMessageId, frontier),
          inArray(menaWhatsAppContentAssociations.rightMessageId, frontier),
        ),
      ))
      .limit(WHATSAPP_BUNDLE_WALK_EDGE_LIMIT);
    const next: string[] = [];
    for (const row of rows) {
      const key = `${row.leftMessageId}\u0000${row.rightMessageId}`;
      if (seenEdges.has(key)) continue;
      seenEdges.add(key);
      collected.push(row);
      for (const id of [row.leftMessageId, row.rightMessageId]) {
        if (!visited.has(id)) {
          visited.add(id);
          next.push(id);
        }
      }
    }
    frontier = next;
  }
  return collected;
}

export async function getWhatsAppContentBundle(
  scope: AssociationScope,
  messageId: string,
): Promise<{ id: string; messageIds: string[] } | null> {
  // Only the component this message belongs to, not the whole group.
  const rows = await walkAcceptedComponent(db, scope, [messageId]);
  return groupWhatsAppContentAssociations([messageId], rows).get(messageId) ?? null;
}

/** Persists the unambiguous suggestions so content is linked without a click. */
export const WHATSAPP_AUTO_ASSOCIATION_DECIDED_BY = "whatsapp-auto-association";

export async function autoAcceptWhatsAppSuggestions(input: {
  workspaceId: string;
  instanceName: string;
  groupId: string;
  messages: WhatsAppSuggestionMessage[];
  decidedBy?: string;
  linkAutomation?: "auto" | "suggest" | "manual";
  reviewOnlyIds?: ReadonlySet<string>;
  visualEvidence?: ReadonlyMap<string, Partial<WhatsAppLinkEvidence>>;
  contextOnlyIds?: ReadonlySet<string>;
  /** Optional preloaded group state from the worker pass to avoid duplicate DB queries. */
  decisions?: Map<string, WhatsAppContentAssociationDecision>;
  senderAliases?: ReadonlyMap<string, string>;
  senderPolicies?: ReadonlyMap<string, SenderPolicy>;
}): Promise<{ acceptedCount: number; messageIds: string[] }> {
  const scope = {
    workspaceId: input.workspaceId,
    instanceName: input.instanceName,
    groupId: input.groupId,
  };
  const mode = input.linkAutomation === "manual" ? "manual" :
    input.linkAutomation === "suggest" || !allowsAutomaticGrouping(scope) ? "suggest" : "auto";
  if (mode === "manual") return { acceptedCount: 0, messageIds: [] };
  const suggestions = findWhatsAppProductBundleSuggestions(input.messages, undefined, input.reviewOnlyIds, input.visualEvidence);
  const context = input.contextOnlyIds;
  if (context?.size) {
    // Older neighbours explain a recent message, not a bulk historical relink.
    for (const [id, items] of suggestions) {
      if (context.has(id)) suggestions.set(id, items.filter((item) => !context.has(item.candidateMessageId)));
    }
  }
  const autoAcceptable = selectAutoAcceptableProductBundleSuggestions(suggestions);
  const decisions = input.decisions ?? await getWhatsAppContentAssociationDecisions(scope);
  const messagesById = new Map(input.messages.map((message) => [message.id, message]));
  const decidedPairs = new Set<string>();
  const persistReviewCandidates = async () => {
    await persistWhatsAppLinkCandidates({
      ...scope,
      suggestionsByMessage: suggestions,
      messagesById,
      decisions,
      decidedPairs,
      policies: input.senderPolicies,
    });
  };
  if (mode === "suggest" || autoAcceptable.length === 0) {
    await persistReviewCandidates();
    return { acceptedCount: 0, messageIds: [] };
  }
  const edges = [...decisions].map(([pair, decision]) => {
    const [leftMessageId, rightMessageId] = pair.split("\u0000");
    return { leftMessageId, rightMessageId, decision };
  });
  const acceptedMessageIds = new Set<string>();
  let acceptedCount = 0;
  for (const suggestion of autoAcceptable) {
    const sourceMessage = messagesById.get(suggestion.sourceMessageId);
    const candidateMessage = messagesById.get(suggestion.candidateMessageId);
    if (
      !sourceMessage ||
      !candidateMessage ||
      !sameWhatsAppSender(sourceMessage.senderId, candidateMessage.senderId)
    ) continue;
    // B5 — `window_settled` (approved decision #3): a settled pair is never
    // auto-linked. It stays a review card for the merchant — «بطاقة مراجعة
    // أبدًا لا ربط آلي». The clock runs from the pair's oldest side.
    if (
      isWhatsAppPairWindowSettled({
        sourceArrivedAt: sourceMessage.messageTimestamp,
        candidateArrivedAt: candidateMessage.messageTimestamp,
      })
    )
      continue;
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
    if (decisions.has(pairKey)) {
      decidedPairs.add(pairKey);
      continue;
    }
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
    if (candidateComponent.some((id) => sourceSet.has(id))) {
      decidedPairs.add(pairKey);
      continue;
    }
    // Never auto-accept an unambiguous album link onto an album/photo that is
    // already attached to an existing accepted bundle (could be a different ad).
    if (suggestion.reason === "WHATSAPP_UNAMBIGUOUS_PRODUCT_ALBUM") {
      const albumMemberSet = new Set(candidateAlbumMembers);
      if (candidateComponent.some((id) => !albumMemberSet.has(id))) {
        continue;
      }
    }
    // A merchant's earlier "reject" is a decision, not an absent suggestion.
    if ([...sourceSet].some((id) =>
      candidateComponent.some((candidateId) =>
        decisions.get(whatsappAssociationPairKey(id, candidateId)) === "rejected",
      ),
    )) {
      decidedPairs.add(pairKey);
      continue;
    }
    try {
      await decideWhatsAppContentAssociation({
        decidedBy: input.decidedBy ?? WHATSAPP_AUTO_ASSOCIATION_DECIDED_BY,
        workspaceId: input.workspaceId,
        acceptedEvidence: suggestion.evidence,
        firstMessageId: suggestion.sourceMessageId,
        secondMessageId: suggestion.candidateMessageId,
        decision: "accepted",
        senderAliases: input.senderAliases,
        senderPolicies: input.senderPolicies,
      });
      const [leftId, rightId] = normalizeWhatsAppAssociationPair(
        suggestion.sourceMessageId,
        suggestion.candidateMessageId,
      );
      edges.push({ leftMessageId: leftId, rightMessageId: rightId, decision: "accepted" });
      decisions.set(pairKey, "accepted");
    } catch (error) {
      if (error instanceof WhatsAppContentAssociationError && error.reviewReason && suggestion.evidence) {
        suggestion.evidence = { ...suggestion.evidence, autoAcceptable: false, confidence: 0.35, note: error.reviewReason };
      }
      // Another request may have decided the pair between the read and write.
      if (
        error instanceof WhatsAppContentAssociationError &&
        (error.code === "ASSOCIATION_DECISION_CONFLICT" ||
          error.code === "ASSOCIATION_BUNDLE_TOO_LARGE" ||
          error.code === "CROSS_SENDER_AUTO_LINK_FORBIDDEN")
      ) continue;
      throw error;
    }
    acceptedCount += 1;
    decidedPairs.add(pairKey);
    acceptedMessageIds.add(suggestion.sourceMessageId);
    acceptedMessageIds.add(suggestion.candidateMessageId);
  }
  await persistReviewCandidates();
  return { acceptedCount, messageIds: [...acceptedMessageIds] };
}

async function loadGroupAssociationEdges(
  transaction: AssociationTransaction,
  scope: AssociationScope,
): Promise<AssociationEdge[]> {
  return transaction
    .select({
      leftMessageId: menaWhatsAppContentAssociations.leftMessageId,
      rightMessageId: menaWhatsAppContentAssociations.rightMessageId,
      decision: menaWhatsAppContentAssociations.decision,
      contentBundleId: menaWhatsAppContentAssociations.contentBundleId,
      decidedBy: menaWhatsAppContentAssociations.decidedBy,
      createdAt: menaWhatsAppContentAssociations.createdAt,
    })
    .from(menaWhatsAppContentAssociations)
    .where(and(
      eq(menaWhatsAppContentAssociations.workspaceId, scope.workspaceId),
      eq(menaWhatsAppContentAssociations.instanceName, scope.instanceName),
      eq(menaWhatsAppContentAssociations.groupId, scope.groupId),
    ));
}

export async function decideWhatsAppContentAssociation(input: {
  decidedBy: string;
  workspaceId: string;
  firstMessageId: string;
  secondMessageId: string;
  decision: WhatsAppContentAssociationDecision;
  acceptedEvidence?: WhatsAppLinkEvidence;
  /** Optional preloaded group state from a worker batch pass. */
  senderAliases?: ReadonlyMap<string, string>;
  senderPolicies?: ReadonlyMap<string, SenderPolicy>;
}): Promise<{
  decision: WhatsAppContentAssociationDecision;
  contentBundleId: string | null;
  /**
   * How many *other* bundles this decision absorbed into the surviving one, when
   * it accepted an edge joining two already-accepted components. Zero for every
   * other decision.
   *
   * An accepted edge is supposed to merge — that is what «these belong together»
   * means. The problem was silence: two product cards became one and the caller
   * was told only the surviving id, so an accidental pairing (two offers ten
   * seconds apart from the same sender) re-pointed both and nothing said so. The
   * count is what lets the surface write «دُمجت حزمتان» instead of quietly
   * dropping one. Absent on the paths that return before reaching the merge
   * logic; treat a missing value as zero.
   */
  mergedBundleCount?: number;
}> {
  if (input.firstMessageId === input.secondMessageId) {
    throw new WhatsAppContentAssociationError("MESSAGE_SCOPE_MISMATCH");
  }
  const [leftMessageId, rightMessageId] = normalizeWhatsAppAssociationPair(
    input.firstMessageId,
    input.secondMessageId,
  );
  const systemActor = isSystemAssociationActor(input.decidedBy);
  const candidateTableAvailable = await isWhatsAppLinkCandidateTableAvailable();
  // Why this decision was made, written with it: the candidate row that carried
  // the evidence is consumed by this decision, so without this an automatic link
  // keeps «accepted» and loses the reason. Only the machine's evidence is
  // recorded — a human click needs no reconstruction, and `decidedBy` names it.
  // The columns are in REQUIRED_SCHEMA_COLUMNS, so /api/readyz and the worker
  // gate stop a deploy that arrives before the migration.
  const evidenceValues = whatsappAssociationEvidenceColumns(
    input.decision,
    systemActor ? input.acceptedEvidence : undefined,
  );
  // Counts bundles absorbed into the survivor by an accepted edge. It is written
  // inside the transaction and read after it commits, so it is declared outside:
  // a value scoped to the callback would be gone by the time the merge is
  // logged and returned.
  let mergedBundleCount = 0;
  const decided = await db.transaction(async (transaction) => {
    const { leftMessage, rightMessage, selections, scope } =
      await loadAssociationContext(transaction, {
        workspaceId: input.workspaceId,
        leftMessageId,
        rightMessageId,
      });
    // The merchant may have opted out while a vision call was in flight.
    if (systemActor && input.decision === "accepted" && (!allowsAutomaticGrouping(scope) ||
      selections.some(row => row.linkAutomation === "manual" || row.linkAutomation === "suggest"))) {
      throw new WhatsAppContentAssociationError("ASSOCIATION_DECISION_CONFLICT");
    }
    const [senderAliases, senderPolicies] = input.decision === "accepted" && systemActor
      ? await Promise.all([
          input.senderAliases !== undefined
            ? Promise.resolve(input.senderAliases)
            : getWhatsAppSenderAliasMap(scope.workspaceId, scope.instanceName, scope.groupId),
          input.senderPolicies !== undefined
            ? Promise.resolve(input.senderPolicies)
            : getWhatsAppSenderPolicies(scope.workspaceId, scope.instanceName, scope.groupId),
        ])
      : [undefined, undefined];
    if (input.decision === "accepted" && systemActor) {
      const leftSender = resolveWhatsAppSenderWithAliases(leftMessage.senderId, senderAliases);
      const rightSender = resolveWhatsAppSenderWithAliases(rightMessage.senderId, senderAliases);
      if (
        !sameWhatsAppSender(leftSender, rightSender, senderAliases) ||
        senderPolicyBlocksAutoLink(leftSender, senderPolicies) ||
        senderPolicyBlocksAutoLink(rightSender, senderPolicies)
      ) {
        throw new WhatsAppContentAssociationError("CROSS_SENDER_AUTO_LINK_FORBIDDEN");
      }
    }

    const pairFilter = and(
      eq(menaWhatsAppContentAssociations.workspaceId, scope.workspaceId),
      eq(menaWhatsAppContentAssociations.instanceName, scope.instanceName),
      eq(menaWhatsAppContentAssociations.groupId, scope.groupId),
      eq(menaWhatsAppContentAssociations.leftMessageId, leftMessageId),
      eq(menaWhatsAppContentAssociations.rightMessageId, rightMessageId),
    );
    const [existing] = await transaction
      .select()
      .from(menaWhatsAppContentAssociations)
      .where(pairFilter)
      .limit(1)
      .for("update");

    if (existing && (systemActor || existing.decision === input.decision)) {
      if (existing.decision !== input.decision) {
        throw new WhatsAppContentAssociationError("ASSOCIATION_DECISION_CONFLICT");
      }
      // Repair previously parked requests across the confirmed components too.
      // A replay does not invalidate an active worker or create new jobs.
      const affected = await affectedAssociationMessageIds(transaction, scope, [leftMessageId, rightMessageId]);
      await resumeRejectedAssociationRequests(transaction, input.workspaceId, affected, false);
      return {
        decision: existing.decision,
        contentBundleId: existing.contentBundleId,
      };
    }

    // A human retracting an existing acceptance (to rejected or dismissed)
    // splits/re-keys the remaining component exactly like undo.
    if (existing?.decision === "accepted" && input.decision !== "accepted") {
      await retractAcceptedAssociationEdge(transaction, {
        workspaceId: input.workspaceId,
        scope,
        selections,
        leftMessageId,
        rightMessageId,
        decidedBy: input.decidedBy,
        nextDecision: input.decision,
        allowMissing: false,
        existing,
        candidateTableAvailable,
      });
      return { decision: input.decision, contentBundleId: null };
    }

    // Check the complete graph under the group advisory lock. Only a hard
    // `rejected` edge blocks inferred propagation; `dismissed` only hides that
    // pair from suggestions and never poisons otherwise valid components.
    const edges = await loadGroupAssociationEdges(transaction, scope);
    const sameConfirmedAlbum = Boolean(
      leftMessage.mediaGroupId &&
      leftMessage.mediaGroupId === rightMessage.mediaGroupId &&
      isConfirmedWhatsAppMediaGroupSource(leftMessage.mediaGroupSource) &&
      isConfirmedWhatsAppMediaGroupSource(rightMessage.mediaGroupSource),
    );
    if (input.decision === "accepted" && sameConfirmedAlbum && !existing) {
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
      authorSenderId: string | null,
    ): Promise<Set<string>> => {
      const expanded = new Set(componentIds);
      const componentRows = await transaction
        .select({
          id: menaWhatsAppMessages.id,
          senderId: menaWhatsAppMessages.senderId,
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
        .select({ id: menaWhatsAppMessages.id, senderId: menaWhatsAppMessages.senderId })
        .from(menaWhatsAppMessages)
        .where(and(
          eq(menaWhatsAppMessages.workspaceId, scope.workspaceId),
          eq(menaWhatsAppMessages.instanceName, scope.instanceName),
          eq(menaWhatsAppMessages.groupId, scope.groupId),
          inArray(menaWhatsAppMessages.mediaGroupId, confirmedAlbumIds),
          inArray(menaWhatsAppMessages.mediaGroupSource, [...WHATSAPP_MEDIA_GROUP_SOURCES]),
        ));
      for (const sibling of albumSiblings) {
        if (systemActor && !sameWhatsAppSender(sibling.senderId, authorSenderId, senderAliases)) continue;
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
      ? await expandComponentWithConfirmedAlbums(leftComponent, leftMessage.senderId)
      : leftSet;
    const rightExpandedSet = input.decision === "accepted"
      ? await expandComponentWithConfirmedAlbums(rightComponent, rightMessage.senderId)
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
    let bundleMemberIds: string[] = [];
    if (input.decision === "accepted") {
      // Symmetric 50-member cap: check the ALBUM-EXPANDED union, the exact same
      // membership `affectedAssociationMessageIds` and undo see (A5).
      const combinedIds = new Set([...leftComponent, ...rightComponent]);
      const combinedExpandedIds = new Set([...leftExpandedSet, ...rightExpandedSet]);
      if (
        combinedIds.size > GROUP_REOPEN_MEMBER_LIMIT ||
        combinedExpandedIds.size > GROUP_REOPEN_MEMBER_LIMIT
      ) {
        throw new WhatsAppContentAssociationError("ASSOCIATION_BUNDLE_TOO_LARGE");
      }
      if (systemActor) {
        // A system link may never bridge two senders transitively either.
        const memberSenders = await transaction
          .select({ senderId: menaWhatsAppMessages.senderId, id: menaWhatsAppMessages.id,
            mediaGroupId: menaWhatsAppMessages.mediaGroupId,
            textBody: menaWhatsAppMessages.textBody, caption: menaWhatsAppMessages.caption,
            messageTimestamp: menaWhatsAppMessages.messageTimestamp, createdAt: menaWhatsAppMessages.createdAt })
          .from(menaWhatsAppMessages)
          .where(and(
            eq(menaWhatsAppMessages.workspaceId, scope.workspaceId),
            inArray(menaWhatsAppMessages.id, [...combinedExpandedIds]),
          ));
        if (memberSenders.some((row) =>
          !sameWhatsAppSender(row.senderId, leftMessage.senderId, senderAliases) ||
          senderPolicyBlocksAutoLink(row.senderId, senderPolicies)
        )) {
          throw new WhatsAppContentAssociationError("CROSS_SENDER_AUTO_LINK_FORBIDDEN");
        }
        const categories = await storedPhotoEvidence(transaction, scope.workspaceId, [...combinedExpandedIds]);
        const issue = bundleConflict(memberSenders, categories, true);
        if (issue) {
          throw new WhatsAppContentAssociationError("ASSOCIATION_DECISION_CONFLICT", issue);
        }
      }
      const existingBundles = edges
        .filter((edge) =>
          edge.decision === "accepted" &&
          combinedExpandedIds.has(edge.leftMessageId) &&
          combinedExpandedIds.has(edge.rightMessageId) &&
          edge.contentBundleId,
        )
        .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
        .map((edge) => edge.contentBundleId!);
      // Never let an automatic edge absorb a detached photo, or re-key a
      // manually curated component during a merge. Transfers must be undone
      // explicitly before either component changes identity.
      if (overrides) {
        const [protectedMember] = await transaction.select({id:overrides.id}).from(overrides).where(and(
          eq(overrides.workspaceId,scope.workspaceId),
          sql`(not ${overrides.included} or ${overrides.primaryAd} or ${overrides.coverMediaId} is not null)`,
          or(
            and(inArray(overrides.messageId,[...combinedExpandedIds]),eq(overrides.included,false)),
            existingBundles.length ? inArray(overrides.movedToBundleId,existingBundles) : undefined,
            (systemActor || new Set(existingBundles).size>1) && existingBundles.length ? inArray(overrides.bundleId,existingBundles) : undefined,
          ),
        )).limit(1);
        if(protectedMember) throw new WhatsAppContentAssociationError("ASSOCIATION_DECISION_CONFLICT");
      }
      if (systemActor && new Set(existingBundles).size > 1) {
        throw new WhatsAppContentAssociationError("ASSOCIATION_DECISION_CONFLICT", "separate_offers");
      }
      contentBundleId = existingBundles[0] ??
        whatsappProductBundleId(scope, [...combinedIds]);
      bundleMemberIds = [...combinedIds];
      const bundleIdsToMerge = [...new Set(existingBundles)];
      if (bundleIdsToMerge.length > 0) {
        // Only a genuine fold counts: one bundle keeping its own id is not a
        // merge, and reporting it as one would cry wolf on every extension.
        // The number reported is how many *other* bundles were absorbed.
        mergedBundleCount = bundleIdsToMerge.length > 1 ? bundleIdsToMerge.length - 1 : 0;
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

    if (existing) {
      // Explicit human override of a previous `rejected`/`dismissed` decision.
      await transaction
        .update(menaWhatsAppContentAssociations)
        .set({
          decision: input.decision,
          contentBundleId,
          decidedBy: input.decidedBy,
          updatedAt: new Date(),
          ...evidenceValues,
        })
        .where(pairFilter);
    } else {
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
          ...evidenceValues,
        });
    }
    const affected = await affectedAssociationMessageIds(transaction, scope, [leftMessageId, rightMessageId]);
    if (input.decision === "accepted" && affected.length > GROUP_REOPEN_MEMBER_LIMIT) {
      // Throws inside the transaction so the edge/merge above rolls back too.
      throw new WhatsAppContentAssociationError("ASSOCIATION_BUNDLE_TOO_LARGE");
    }
    // Reopen and sibling wakeups must acquire every existing job in the same
    // order as group reopens, before updating either subset.
    await transaction.select({ id: whatsappProductExtractionJobs.id })
      .from(whatsappProductExtractionJobs).where(and(
        eq(whatsappProductExtractionJobs.workspaceId, input.workspaceId),
        inArray(whatsappProductExtractionJobs.messageId, affected),
      )).orderBy(asc(whatsappProductExtractionJobs.id)).for("update");
    if (input.decision === "rejected" || input.decision === "dismissed") {
      await resumeRejectedAssociationRequests(transaction, input.workspaceId, affected, true);
    }
    if (input.decision === "accepted" && bundleMemberIds.length > 1) {
      if (await shouldReopenAssociationGroup(transaction, input.workspaceId, selections, affected)) {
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
    await syncWhatsAppLinkCandidatesForDecision({
      workspaceId: scope.workspaceId,
      instanceName: scope.instanceName,
      groupId: scope.groupId,
      firstMessageId: leftMessageId,
      secondMessageId: rightMessageId,
      decision: input.decision,
      acceptedEvidence: systemActor ? input.acceptedEvidence : undefined,
      transaction,
      tableAvailable: candidateTableAvailable,
    });
    return { decision: input.decision, contentBundleId, mergedBundleCount };
  });
  if ((decided.mergedBundleCount ?? 0) > 0) {
    // Log before returning: a merge is not an error, but it is the one decision
    // whose blast radius is another card, so it should be findable afterwards
    // without a database query.
    logger.info(
      {
        workspaceId: input.workspaceId,
        firstMessageId: input.firstMessageId,
        secondMessageId: input.secondMessageId,
        contentBundleId: decided.contentBundleId,
        mergedBundleCount: decided.mergedBundleCount,
        decidedBy: input.decidedBy,
      },
      "WHATSAPP_CONTENT_ASSOCIATION_BUNDLES_MERGED",
    );
  }
  return {
    decision: decided.decision,
    contentBundleId: decided.contentBundleId,
    // Normalised here: the transaction infers `undefined` for the early returns,
    // and every caller reasons about a number.
    mergedBundleCount: decided.mergedBundleCount ?? 0,
  };
}

type SelectionContext = { productAutoExtract: boolean; linkAutomation?: string | null };

/**
 * Retract one saved edge — accepted, rejected, or dismissed — under the group
 * advisory lock already held by `loadAssociationContext`.
 *
 * `nextDecision`:
 * - `"rejected"` / `"dismissed"`: transition an accepted edge to that state.
 * - `null`: delete the row completely, returning the pair to undecided.
 *
 * Retraction ONLY ever shrinks or splits bundles, so it is never blocked by the
 * 50-member reopen cap (A5): any split component still above the cap skips
 * group reopen and only invalidates in-flight workers instead of trapping the
 * merchant in an un-undoable bundle.
 */
async function shouldReopenAssociationGroup(
  transaction: AssociationTransaction,
  workspaceId: string,
  selections: readonly SelectionContext[],
  affectedMessageIds: readonly string[],
): Promise<boolean> {
  if (selections.some((selection) => selection.productAutoExtract)) return true;
  const [activeJob] = await transaction
    .select({ id: whatsappProductExtractionJobs.id })
    .from(whatsappProductExtractionJobs)
    .where(and(
      eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
      inArray(whatsappProductExtractionJobs.messageId, [...affectedMessageIds]),
      inArray(whatsappProductExtractionJobs.status, [
        "pending",
        "processing",
        "waiting_media",
        "waiting_association",
      ]),
    ))
    .limit(1);
  if (activeJob) return true;
  const [priorExtraction] = await transaction
    .select({ suggestionId: productExtractionSources.suggestionId })
    .from(productExtractionSources)
    .where(and(
      eq(productExtractionSources.workspaceId, workspaceId),
      inArray(productExtractionSources.messageId, [...affectedMessageIds]),
    ))
    .limit(1);
  return Boolean(priorExtraction);
}

async function retractAcceptedAssociationEdge(
  transaction: AssociationTransaction,
  input: {
    workspaceId: string;
    scope: AssociationScope;
    selections: readonly SelectionContext[];
    leftMessageId: string;
    rightMessageId: string;
    decidedBy: string;
    nextDecision: "rejected" | "dismissed" | null;
    allowMissing: boolean;
    onlyAutomatic?: boolean;
    /** Row already locked `FOR UPDATE` by the caller in the same transaction. */
    existing?: typeof menaWhatsAppContentAssociations.$inferSelect;
    candidateTableAvailable?: boolean;
  },
): Promise<{
  changed: boolean;
  groupMembershipChanged: boolean;
  autoLinkUndoneWithin24h?: {
    ageMs: number;
    originalActor: string;
    /**
     * The grounds the machine recorded when it made the link, replayed onto the
     * undo KPI: `rule`/`confidence` say which rule keeps producing links a human
     * overturns, and `cause` says which condition was already complaining. Without
     * them the KPI can only count undos, never explain them.
     */
    rule?: string | null;
    confidence?: number | null;
    cause?: string | null;
  };
}> {
  const { scope, leftMessageId, rightMessageId } = input;
  const pairFilter = and(
    eq(menaWhatsAppContentAssociations.workspaceId, scope.workspaceId),
    eq(menaWhatsAppContentAssociations.instanceName, scope.instanceName),
    eq(menaWhatsAppContentAssociations.groupId, scope.groupId),
    eq(menaWhatsAppContentAssociations.leftMessageId, leftMessageId),
    eq(menaWhatsAppContentAssociations.rightMessageId, rightMessageId),
  );
  const existing =
    input.existing ??
    (await transaction
      .select()
      .from(menaWhatsAppContentAssociations)
      .where(pairFilter)
      .limit(1)
      .for("update"))[0];
  if (!existing) {
    if (input.allowMissing && input.nextDecision === null) {
      return { changed: false, groupMembershipChanged: false };
    }
    throw new WhatsAppContentAssociationError("ASSOCIATION_DECISION_NOT_FOUND");
  }
  // Verify ownership under the graph lock and FOR UPDATE, not from a worker snapshot.
  // Only fresh machine links can be reopened as delayed readings arrive.
  // Historical discrepancies are shown on the card for manual correction.
  if (input.onlyAutomatic && (existing.decision !== "accepted" ||
      existing.createdAt.getTime() < Date.now() - 24 * 60 * 60_000 ||
      !["whatsapp-auto-association", "whatsapp-vision-match"].includes(existing.decidedBy) ||
      !allowsAutomaticGrouping(scope) ||
      input.selections.some(row => row.linkAutomation === "manual" || row.linkAutomation === "suggest"))) {
    return { changed: false, groupMembershipChanged: false };
  }
  if (overrides && existing.decision === "accepted" && existing.contentBundleId) {
    const [choice] = await transaction.select({id:overrides.id}).from(overrides).where(and(
      eq(overrides.workspaceId,scope.workspaceId),or(
        eq(overrides.movedToBundleId,existing.contentBundleId),
        and(eq(overrides.bundleId,existing.contentBundleId),input.onlyAutomatic ?
          sql`(not ${overrides.included} or ${overrides.primaryAd} or ${overrides.coverMediaId} is not null)` : sql`${overrides.movedToBundleId} is not null`),
      ),
    )).limit(1);
    if(choice){
      if(input.onlyAutomatic) return {changed:false,groupMembershipChanged:false};
      throw new WhatsAppContentAssociationError("ASSOCIATION_DECISION_CONFLICT");
    }
  }
  const now = new Date();
  const syncCandidates = () => syncWhatsAppLinkCandidatesForDecision({
    ...scope,
    firstMessageId: leftMessageId,
    secondMessageId: rightMessageId,
    decision: input.nextDecision ?? "reset",
    transaction,
    tableAvailable: input.candidateTableAvailable ?? false,
  });
  const autoLinkUndoneWithin24h =
    existing.decision === "accepted" &&
    isSystemAssociationActor(existing.decidedBy) &&
    !isSystemAssociationActor(input.decidedBy) &&
    now.getTime() - existing.createdAt.getTime() <= 24 * 60 * 60 * 1000
      ? {
          ageMs: Math.max(0, now.getTime() - existing.createdAt.getTime()),
          originalActor: existing.decidedBy,
          rule: existing.rule,
          confidence: existing.confidence,
          cause: typeof existing.evidence?.cause === "string" ? existing.evidence.cause : null,
        }
      : undefined;
  if (existing.decision !== "accepted") {
    if (input.nextDecision === null) {
      await transaction.delete(menaWhatsAppContentAssociations).where(pairFilter);
      const affected = await affectedAssociationMessageIds(transaction, scope, [leftMessageId, rightMessageId]);
      await resumeRejectedAssociationRequests(transaction, input.workspaceId, affected, true);
      await syncCandidates();
      return { changed: true, groupMembershipChanged: false };
    }
    if (existing.decision !== input.nextDecision) {
      await transaction
        .update(menaWhatsAppContentAssociations)
        .set({ decision: input.nextDecision, decidedBy: input.decidedBy, updatedAt: now })
        .where(pairFilter);
      await syncCandidates();
      return { changed: true, groupMembershipChanged: false };
    }
    return { changed: false, groupMembershipChanged: false };
  }

  const edges = await loadGroupAssociationEdges(transaction, scope);
  const originalComponent = connectedWhatsAppMessageIds(leftMessageId, edges);
  if (!originalComponent.includes(rightMessageId)) {
    throw new WhatsAppContentAssociationError("ASSOCIATION_DECISION_CONFLICT");
  }

  if (input.nextDecision === null) {
    await transaction.delete(menaWhatsAppContentAssociations).where(pairFilter);
  } else {
    await transaction
      .update(menaWhatsAppContentAssociations)
      .set({
        decision: input.nextDecision,
        contentBundleId: null,
        decidedBy: input.decidedBy,
        updatedAt: now,
      })
      .where(pairFilter);
  }

  const remainingEdges = edges.filter((edge) =>
    !(edge.leftMessageId === leftMessageId && edge.rightMessageId === rightMessageId),
  );
  const components = whatsAppContentAssociationComponents(originalComponent, remainingEdges);
  const groupMembershipChanged = components.length > 1;

  // Re-key split components so separated cards never share a stale bundle id.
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
  const shouldReopen =
    groupMembershipChanged &&
    await shouldReopenAssociationGroup(
      transaction,
      input.workspaceId,
      input.selections,
      affectedAfter,
    );

  if (shouldReopen) {
    for (const component of components) {
      if (component.length > GROUP_REOPEN_MEMBER_LIMIT) {
        logger.warn(
          { ...scope, members: component.length },
          "WHATSAPP_ASSOCIATION_SPLIT_COMPONENT_EXCEEDS_REOPEN_LIMIT",
        );
        await resumeRejectedAssociationRequests(transaction, input.workspaceId, component, true, true);
        continue;
      }
      await reopenWhatsAppProductExtractionGroup({
        workspaceId: input.workspaceId,
        messageIds: component,
        reason: "association_reverted",
      }, transaction);
    }
    const explicitMembers = new Set(originalComponent);
    const remainingAffected = affectedAfter.filter((id) => !explicitMembers.has(id));
    if (remainingAffected.length > 0) {
      await resumeRejectedAssociationRequests(
        transaction,
        input.workspaceId,
        remainingAffected,
        true,
        true,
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

  await syncCandidates();
  return { changed: true, groupMembershipChanged, autoLinkUndoneWithin24h };
}

/** KPI `auto_links_undone_within_24h`, recorded post-commit (best-effort). */
async function recordAutoLinkUndoKpi(
  workspaceId: string,
  result: {
    changed: boolean;
    autoLinkUndoneWithin24h?: {
      ageMs: number;
      originalActor: string;
      rule?: string | null;
      confidence?: number | null;
      cause?: string | null;
    };
  },
  pair: { leftMessageId: string; rightMessageId: string; groupId: string },
): Promise<void> {
  if (!result.changed || !result.autoLinkUndoneWithin24h) return;
  if (typeof (db as { insert?: unknown }).insert !== "function") return;
  try {
    await db.insert(menaProductExtractionEvents).values({
      id: randomUUID(),
      workspaceId,
      event: "whatsapp_auto_link_undone_within_24h",
      context: {
        leftMessageId: pair.leftMessageId,
        rightMessageId: pair.rightMessageId,
        groupId: pair.groupId,
        ageMs: result.autoLinkUndoneWithin24h.ageMs,
        originalActor: result.autoLinkUndoneWithin24h.originalActor,
        // Null on links made before evidence was stored — absent, not unknown.
        rule: result.autoLinkUndoneWithin24h.rule ?? null,
        confidence: result.autoLinkUndoneWithin24h.confidence ?? null,
        cause: result.autoLinkUndoneWithin24h.cause ?? null,
      },
    });
  } catch (error) {
    if (!isOptionalWhatsAppTableUnavailable(error)) {
      logger.warn({ error, workspaceId }, "WHATSAPP_AUTO_LINK_UNDO_KPI_FAILED");
    }
  }
}

/**
 * Undo one saved acceptance.
 *
 * - Human-created edge → deleted (back to undecided): a true undo of the click,
 *   leaving no poison behind. Non-auto suggestions are not re-created by the
 *   background auto-acceptor.
 * - System-created edge (`whatsapp-auto-association`, `whatsapp-vision-match`)
 *   → `dismissed` unless `mode: "reset"`: the background pass will not silently
 *   re-link it next tick, yet `dismissed` does not block other valid merges.
 * - `mode: "reset"` → always delete back to undecided.
 */
export async function undoWhatsAppContentAssociation(input: {
  decidedBy: string;
  workspaceId: string;
  firstMessageId: string;
  secondMessageId: string;
  mode?: "auto" | "reset";
}): Promise<{ undone: boolean; groupMembershipChanged: boolean }> {
  if (input.firstMessageId === input.secondMessageId) {
    throw new WhatsAppContentAssociationError("MESSAGE_SCOPE_MISMATCH");
  }
  const [leftMessageId, rightMessageId] = normalizeWhatsAppAssociationPair(
    input.firstMessageId,
    input.secondMessageId,
  );
  const candidateTableAvailable = await isWhatsAppLinkCandidateTableAvailable();
  const committed = await db.transaction(async (transaction) => {
    const { scope, selections } = await loadAssociationContext(transaction, {
      workspaceId: input.workspaceId,
      leftMessageId,
      rightMessageId,
    }, true);
    let nextDecision: "dismissed" | null = null;
    let preloadedExisting: typeof menaWhatsAppContentAssociations.$inferSelect | undefined;
    if (input.mode !== "reset") {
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
      preloadedExisting = existing;
      if (existing.decision === "accepted" && isSystemAssociationActor(existing.decidedBy)) {
        nextDecision = "dismissed";
      }
    }
    const result = await retractAcceptedAssociationEdge(transaction, {
      workspaceId: input.workspaceId,
      scope,
      selections,
      leftMessageId,
      rightMessageId,
      decidedBy: input.decidedBy,
      nextDecision,
      allowMissing: false,
      existing: preloadedExisting,
      candidateTableAvailable,
    });
    return { result, groupId: scope.groupId };
  });
  await recordAutoLinkUndoKpi(input.workspaceId, committed.result, {
    leftMessageId, rightMessageId, groupId: committed.groupId,
  });
  return {
    undone: committed.result.changed,
    groupMembershipChanged: committed.result.groupMembershipChanged,
  };
}

/**
 * Clear ANY saved decision on a pair (accepted, rejected, or dismissed) back to
 * undecided. Idempotent: resetting an already-undecided pair succeeds quietly.
 */
export async function resetWhatsAppContentAssociation(input: {
  decidedBy: string;
  onlyAutomatic?: boolean;
  workspaceId: string;
  firstMessageId: string;
  secondMessageId: string;
}): Promise<{ reset: boolean; groupMembershipChanged: boolean }> {
  if (input.firstMessageId === input.secondMessageId) {
    throw new WhatsAppContentAssociationError("MESSAGE_SCOPE_MISMATCH");
  }
  const [leftMessageId, rightMessageId] = normalizeWhatsAppAssociationPair(
    input.firstMessageId,
    input.secondMessageId,
  );
  const candidateTableAvailable = await isWhatsAppLinkCandidateTableAvailable();
  const committed = await db.transaction(async (transaction) => {
    const { scope, selections } = await loadAssociationContext(transaction, {
      workspaceId: input.workspaceId,
      leftMessageId,
      rightMessageId,
    }, true);
    const result = await retractAcceptedAssociationEdge(transaction, {
      workspaceId: input.workspaceId,
      scope,
      selections,
      leftMessageId,
      rightMessageId,
      decidedBy: input.decidedBy,
      nextDecision: null,
      allowMissing: true,
      onlyAutomatic: input.onlyAutomatic,
      candidateTableAvailable,
    });
    return { result, groupId: scope.groupId };
  });
  await recordAutoLinkUndoKpi(input.workspaceId, committed.result, {
    leftMessageId, rightMessageId, groupId: committed.groupId,
  });
  return {
    reset: committed.result.changed,
    groupMembershipChanged: committed.result.groupMembershipChanged,
  };
}

export const WHATSAPP_ASSOCIATION_BATCH_LIMIT = 25;

export type WhatsAppAssociationBatchItem = {
  firstMessageId: string;
  secondMessageId: string;
  decision: WhatsAppContentAssociationDecision | "reset";
};

export type WhatsAppAssociationBatchItemResult =
  | {
      ok: true;
      decision: WhatsAppContentAssociationDecision | "undecided";
      contentBundleId: string | null;
      /** Bundles folded into this one by an accepted edge, 0 when none were. */
      mergedBundleCount?: number;
    }
  | { ok: false; code: WhatsAppContentAssociationErrorCode | "INVALID_REQUEST" };

/**
 * Apply up to 25 review decisions. Each item commits in its own transaction
 * under the group advisory lock, so one conflicting pair never rolls back the
 * other valid decisions in the same batch.
 */
export async function decideWhatsAppContentAssociationsBatch(input: {
  decidedBy: string;
  workspaceId: string;
  decisions: readonly WhatsAppAssociationBatchItem[];
}): Promise<WhatsAppAssociationBatchItemResult[]> {
  if (input.decisions.length > WHATSAPP_ASSOCIATION_BATCH_LIMIT) {
    throw new WhatsAppContentAssociationError("ASSOCIATION_BUNDLE_TOO_LARGE");
  }
  const results: WhatsAppAssociationBatchItemResult[] = [];
  for (const item of input.decisions) {
    if (!item.firstMessageId || !item.secondMessageId || item.firstMessageId === item.secondMessageId) {
      results.push({ ok: false, code: "INVALID_REQUEST" });
      continue;
    }
    try {
      if (item.decision === "reset") {
        await resetWhatsAppContentAssociation({
          decidedBy: input.decidedBy,
          workspaceId: input.workspaceId,
          firstMessageId: item.firstMessageId,
          secondMessageId: item.secondMessageId,
        });
        results.push({ ok: true, decision: "undecided", contentBundleId: null });
      } else {
        const saved = await decideWhatsAppContentAssociation({
          decidedBy: input.decidedBy,
          workspaceId: input.workspaceId,
          firstMessageId: item.firstMessageId,
          secondMessageId: item.secondMessageId,
          decision: item.decision,
        });
        results.push({
          ok: true,
          decision: saved.decision,
          contentBundleId: saved.contentBundleId,
          mergedBundleCount: saved.mergedBundleCount,
        });
      }
    } catch (error) {
      if (error instanceof WhatsAppContentAssociationError) {
        results.push({ ok: false, code: error.code });
        continue;
      }
      throw error;
    }
  }
  return results;
}

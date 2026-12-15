import { reviewHistoricalBatch } from "./whatsapp-association-backfill.ts";
import { allowsAutomaticGrouping } from "./whatsapp-vision-grouping-policy.ts";
/**
 * whatsapp-association-auto-accept.ts
 *
 * Links a merchant's caption to its photos without waiting for the app to open.
 *
 * The rule that decides which text belongs with which picture is
 * `autoAcceptWhatsAppSuggestions`, and until now the only thing that ever ran it
 * was the WhatsApp messages screen: a page load. Two consequences measured in the
 * live workspace: an album of three photos became three separate review cards
 * because nothing had linked them yet, and a text linked at 23:13 was never read
 * together with its photos, because the linking happened hours after the last
 * extraction and nothing ran again. A read path must not be the trigger for a
 * write; the queue is.
 *
 * So this runs on the auto-queue pass, for the groups the merchant selected.
 * The working set is the recent-messages window plus the explicit reply peers
 * of that window — any peer an explicit reply names, however old — so a reply
 * to an offer posted more than sixty messages ago is still seen. Accepting a
 * pair re-arms the group for extraction inside `decideWhatsAppContentAssociation`,
 * so a link is followed by a re-read of the whole group rather than by a card
 * that stays half-written.
 */

import { and, asc, desc, eq, gt, inArray, or, sql } from "drizzle-orm";
import {
  db,
  menaWhatsAppGroupSelections,
  menaWhatsAppGroups,
  menaWhatsAppMessages,
} from "@workspace/db";
import { autoAcceptWhatsAppSuggestions } from "./whatsapp-content-associations.ts";
import {
  SUGGESTION_CONTEXT_PROJECTION,
  loadExplicitReplyPeerRows,
  summarizeWhatsAppMediaByMessage,
  toWhatsAppSuggestionMessage,
} from "./whatsapp-association-context.ts";
import { EMPTY_WHATSAPP_ASSOCIATION_MEDIA_SUMMARY } from "./whatsapp-association-media-summary.ts";
import {
  expandWhatsAppSenderIds,
  resolveWhatsAppSenderWithAliases,
} from "./whatsapp-message-sender.ts";
import { visionGroupingMode } from "./whatsapp-image-fingerprint.ts";
import { logger } from "./logger.ts";
import { createLogThrottle } from "./log-throttle.ts";
import {
  getWhatsAppSenderAliasMap,
  getWhatsAppSenderPolicies,
} from "./whatsapp-sender-registry.ts";

/**
 * Messages per group per pass. The same recency window the review screen shows;
 * older offers are already extracted, and re-reading history on a timer would
 * spend AI quota that the merchant did not ask for.
 */
export const WHATSAPP_ASSOCIATION_AUTO_ACCEPT_WINDOW = 60;

/** Groups per workspace per pass, so one busy workspace cannot starve others. */
export const WHATSAPP_ASSOCIATION_AUTO_ACCEPT_GROUP_LIMIT = 20;

// A process-local cursor keeps passes bounded while rotating through a workspace.
// It is deliberately bounded; after eviction or restart the rotation starts over.
const groupCursors = new Map<string, string>();
const GROUP_CURSOR_WORKSPACE_LIMIT = 10_000;
// The SQL page cursor rotates groups, but a page of <=20 always used to
// spend the AI budget on its first few groups. Resume at the first denied
// group next time this page is visited (even for multi-page workspaces).
const visionResume = new Map<string, string>();
// In fast mode four scans share the old minute's allowance. This is only a
// local pacing guard; billing and UTC day limits remain transactional.
const fastWindows = new Map<
  string,
  { expires: number; budget: { remainingCalls: number } }
>();
/** A group that fails on every pass is reported, not re-reported per pass. */
const groupFailureThrottle = createLogThrottle(5 * 60_000);

export type WhatsAppAssociationAutoAcceptResult = {
  groups: number;
  accepted: number;
  linked: string[];
};

/**
 * Runs the unambiguous product-pair rule over a workspace's selected groups.
 *
 * It does not touch the content-job queue on purpose: ingestion already enqueues
 * every message it persists (`whatsapp-sync.ts`), so an accepted pair has its
 * content job whether or not this pass runs — and importing that module here
 * would drag the marketing worker into the extraction worker's dependency
 * graph for a call that would do nothing.
 *
 * Returns the counts rather than throwing: a link that cannot be written (a pair
 * the merchant already rejected, a group that lost its selection) is not a
 * reason to stop the queue pass that follows it.
 */
export async function autoAcceptWhatsAppAssociationsForWorkspace(
  workspaceId: string,
  options?: { skipVisionModelCalls?: boolean },
): Promise<WhatsAppAssociationAutoAcceptResult> {
  const rolloutGroups = new Set(
    (process.env.WHATSAPP_ASSOCIATION_QUEUE_GROUPS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
  const cursor = groupCursors.get(workspaceId);
  // Page actual groups, not selections: a selected community may include an
  // announcement child. DISTINCT prevents a child selected both directly and
  // through its parent from being visited twice in the same pass. The cursor is
  // an actual group id, so large communities remain bounded and rotate fairly.
  const readPage = (after?: string) =>
    db
      .selectDistinct({
        id: menaWhatsAppGroups.id,
        instanceName: menaWhatsAppGroups.instanceName,
        groupId: menaWhatsAppGroups.id,
        linkAutomation: menaWhatsAppGroupSelections.linkAutomation,
      })
      .from(menaWhatsAppGroups)
      .innerJoin(
        menaWhatsAppGroupSelections,
        and(
          eq(
            menaWhatsAppGroupSelections.workspaceId,
            menaWhatsAppGroups.workspaceId,
          ),
          eq(
            menaWhatsAppGroupSelections.instanceName,
            menaWhatsAppGroups.instanceName,
          ),
          eq(menaWhatsAppGroupSelections.selected, true),
          or(
            eq(menaWhatsAppGroupSelections.groupId, menaWhatsAppGroups.id),
            eq(
              menaWhatsAppGroupSelections.groupId,
              menaWhatsAppGroups.parentGroupId,
            ),
          ),
        ),
      )
      .where(
        and(
          eq(menaWhatsAppGroups.workspaceId, workspaceId),
          ...(after ? [gt(menaWhatsAppGroups.id, after)] : []),
        ),
      )
      .orderBy(asc(menaWhatsAppGroups.id))
      .limit(WHATSAPP_ASSOCIATION_AUTO_ACCEPT_GROUP_LIMIT);
  let selectionRows = await readPage(cursor);
  if (cursor && selectionRows.length === 0) selectionRows = await readPage();
  groupCursors.delete(workspaceId);
  if (selectionRows.length > 0) {
    if (groupCursors.size >= GROUP_CURSOR_WORKSPACE_LIMIT) {
      const oldest = groupCursors.keys().next().value;
      if (oldest !== undefined) groupCursors.delete(oldest);
    }
    groupCursors.set(workspaceId, selectionRows[selectionRows.length - 1].id);
  }
  // Collapse direct + parent community selections to one entry per group,
  // keeping the most conservative link-automation mode (manual > suggest > auto).
  const modeRank = (mode: string | null | undefined) =>
    mode === "manual" ? 2 : mode === "suggest" ? 1 : 0;
  const selectionByGroup = new Map<string, (typeof selectionRows)[number]>();
  for (const row of selectionRows) {
    const prior = selectionByGroup.get(row.groupId);
    if (
      !prior ||
      modeRank(row.linkAutomation) > modeRank(prior.linkAutomation)
    ) {
      selectionByGroup.set(row.groupId, row);
    }
  }
  const selections = [...selectionByGroup.values()];

  const result: WhatsAppAssociationAutoAcceptResult = {
    groups: 0,
    accepted: 0,
    linked: [],
  };
  // Content first, then time. What a photo says about itself outranks what
  // the clock says about it, and a link written here is already a fact when
  // the proximity rules look at the same messages. On by default; the budget
  // is for the whole workspace pass, not for one group.
  const visionMode = visionGroupingMode();
  let visionBudget = { remainingCalls: 0 };
  let visionBudgetInitialized = Boolean(options?.skipVisionModelCalls);
  const pageKey = `${workspaceId}\0${selections[0]?.id}`;
  const resume = visionResume.get(pageKey);
  const index = selections.findIndex((row) => row.id === resume);
  if (index > 0) selections.push(...selections.splice(0, index));
  if (
    visionMode !== "off" &&
    !options?.skipVisionModelCalls &&
    selections.length > 1
  ) {
    // Prioritize fresh uploads after the reserved rotation slot, never
    // changing selection or author scope, or scanning historical messages.
    const fresh = await db
      .select({ groupId: menaWhatsAppMessages.groupId })
      .from(menaWhatsAppMessages)
      .where(
        and(
          eq(menaWhatsAppMessages.workspaceId, workspaceId),
          inArray(
            menaWhatsAppMessages.groupId,
            selections.map((row) => row.id),
          ),
          eq(menaWhatsAppMessages.messageStatus, "received"),
          eq(menaWhatsAppMessages.mediaAvailable, true),
          gt(menaWhatsAppMessages.createdAt, new Date(Date.now() - 600_000)),
        ),
      )
      .orderBy(desc(menaWhatsAppMessages.createdAt))
      .limit(120);
    const priority = new Set(fresh.map((row) => row.groupId));
    selections.sort(
      (a, b) =>
        Number(b.id === resume) - Number(a.id === resume) ||
        Number(priority.has(b.id)) - Number(priority.has(a.id)),
    );
    visionResume.delete(pageKey);
  }
  for (const selection of selections) {
    const groupId = selection.groupId;
    if (!groupId) continue;
    // Most conservative selected parent/child setting wins.
    const linkAutomation: "auto" | "suggest" | "manual" =
      selection.linkAutomation === "manual"
        ? "manual"
        : selection.linkAutomation === "suggest" ||
            !allowsAutomaticGrouping({
              workspaceId,
              instanceName: selection.instanceName,
              groupId,
            })
          ? "suggest"
          : "auto";
    if (linkAutomation === "manual") continue;
    const token =
      process.env.WHATSAPP_ASSOCIATION_QUEUE === "true" &&
      (!rolloutGroups.size || rolloutGroups.has(groupId)) &&
      visionMode !== "shadow"
        ? crypto.randomUUID()
        : null;
    try {
      const claimed = token
        ? (
            await db.execute<{ id: string }>(sql`
        SELECT id FROM public.claim_whatsapp_associations(
          ${workspaceId}, ${selection.instanceName}, ${groupId}, ${token}::uuid)
      `)
          ).rows.map((row) => row.id)
        : null;
      if (claimed && !claimed.length) continue;
      let pendingIds = new Set<string>();
      const complete = async () => {
        if (!token || !claimed) return;
        const ready = claimed.filter((id) => !pendingIds.has(id));
        if (ready.length)
          await db.execute(sql`
          UPDATE public.mena_whatsapp_association_queue
          SET status='completed', completed_at=now(), updated_at=now(),
              claim_token=NULL, lease_until=NULL, last_error=NULL
          WHERE claim_token=${token}::uuid AND lease_until>now()
            AND message_id IN (${sql.join(
              ready.map((id) => sql`${id}`),
              sql`, `,
            )})`);
        if (pendingIds.size)
          await db.execute(sql`
          SELECT public.defer_whatsapp_associations(${token}::uuid, true)`);
      };
      const recent = await db
        .select(SUGGESTION_CONTEXT_PROJECTION)
        .from(menaWhatsAppMessages)
        .where(
          and(
            claimed ? inArray(menaWhatsAppMessages.id, claimed) : undefined,
            claimed
              ? sql`${menaWhatsAppMessages.source} <> 'archive'`
              : undefined,
            eq(menaWhatsAppMessages.workspaceId, workspaceId),
            eq(menaWhatsAppMessages.instanceName, selection.instanceName),
            eq(menaWhatsAppMessages.groupId, groupId),
            eq(menaWhatsAppMessages.messageStatus, "received"),
          ),
        )
        .orderBy(
          desc(
            sql<Date>`coalesce(${menaWhatsAppMessages.messageTimestamp}, ${menaWhatsAppMessages.createdAt})`,
          ),
          desc(menaWhatsAppMessages.createdAt),
          desc(menaWhatsAppMessages.id),
        )
        .limit(WHATSAPP_ASSOCIATION_AUTO_ACCEPT_WINDOW);
      if (claimed && recent.length !== claimed.length)
        throw new Error("Association scope changed");
      // The recency window picks the working set; an explicit reply to (or from)
      // an older message is still a fact about the conversation, so the reply
      // peers inside the group are read regardless of age — exactly what the
      // extraction gate does for its anchor. Peer rows carry their own
      // status-aware summaries; only the window rows are summarized here.
      const senderAliases = await getWhatsAppSenderAliasMap(
        workspaceId,
        selection.instanceName,
        groupId,
      );
      const rows = [...recent];
      // Look behind a busy group page for this supplier's own turn. Do not
      // pull historical photos into the paid vision queue just to get context.
      const recentIds = new Set(recent.map((row) => row.id));
      const timeOf = (row: (typeof recent)[number]) =>
        (row.messageTimestamp ?? row.createdAt).getTime();
      // Independently bound both sides of each anchor, even on a short last page.
      // Use PostgreSQL timestamps directly to preserve sub-millisecond ties.
      if (claimed) {
        const neighbors = await db.execute<{ id: string }>(sql`
          SELECT DISTINCT n.id FROM public.mena_whatsapp_messages a
          CROSS JOIN LATERAL (
            ${sql.join(
              [true, false].map((before) => {
                const direction = before ? sql`DESC` : sql`ASC`;
                return sql`(SELECT m.id FROM public.mena_whatsapp_messages m
                WHERE m.workspace_id=a.workspace_id AND m.instance_name=a.instance_name
                  AND m.group_id=a.group_id AND m.sender_id=a.sender_id
                  AND m.message_status='received' AND m.source <> 'archive'
                  AND coalesce(m.message_timestamp,m.created_at) BETWEEN
                    coalesce(a.message_timestamp,a.created_at)-interval '2 hours' AND
                    coalesce(a.message_timestamp,a.created_at)+interval '2 hours'
                  AND (coalesce(m.message_timestamp,m.created_at),m.created_at,m.id)
                    ${before ? sql`<` : sql`>`}
                    (coalesce(a.message_timestamp,a.created_at),a.created_at,a.id)
                ORDER BY coalesce(m.message_timestamp,m.created_at) ${direction},
                  m.created_at ${direction},m.id ${direction} LIMIT 8)`;
              }),
              sql` UNION ALL `,
            )}
          ) n WHERE a.workspace_id=${workspaceId} AND a.instance_name=${selection.instanceName}
            AND a.group_id=${groupId} AND a.id IN (${sql.join(
              claimed.map((id) => sql`${id}`),
              sql`, `,
            )})`);
        const extra = neighbors.rows
          .map((row) => row.id)
          .filter((id) => !recentIds.has(id));
        if (extra.length)
          rows.push(
            ...(await db
              .select(SUGGESTION_CONTEXT_PROJECTION)
              .from(menaWhatsAppMessages)
              .where(
                and(
                  eq(menaWhatsAppMessages.workspaceId, workspaceId),
                  eq(menaWhatsAppMessages.instanceName, selection.instanceName),
                  eq(menaWhatsAppMessages.groupId, groupId),
                  eq(menaWhatsAppMessages.messageStatus, "received"),
                  inArray(menaWhatsAppMessages.id, extra),
                ),
              )),
          );
      }
      const senderCutoffs = new Map<string, number>();
      for (const row of recent) {
        const sender = resolveWhatsAppSenderWithAliases(
          row.senderId,
          senderAliases,
        );
        if (sender) senderCutoffs.set(sender, timeOf(row) - 2 * 60 * 60_000);
      }
      if (
        !claimed &&
        recent.length === WHATSAPP_ASSOCIATION_AUTO_ACCEPT_WINDOW &&
        senderCutoffs.size
      ) {
        const ids = [
          ...new Set(
            recent.flatMap((row) =>
              expandWhatsAppSenderIds(row.senderId, senderAliases),
            ),
          ),
        ];
        const sentAt = sql<Date>`coalesce(${menaWhatsAppMessages.messageTimestamp}, ${menaWhatsAppMessages.createdAt})`;
        const context = await db
          .select(SUGGESTION_CONTEXT_PROJECTION)
          .from(menaWhatsAppMessages)
          .where(
            and(
              eq(menaWhatsAppMessages.workspaceId, workspaceId),
              eq(menaWhatsAppMessages.instanceName, selection.instanceName),
              eq(menaWhatsAppMessages.groupId, groupId),
              eq(menaWhatsAppMessages.messageStatus, "received"),
              inArray(menaWhatsAppMessages.senderId, ids),
              gt(sentAt, new Date(Math.min(...senderCutoffs.values()) - 1)),
            ),
          )
          .orderBy(
            desc(sentAt),
            desc(menaWhatsAppMessages.createdAt),
            desc(menaWhatsAppMessages.id),
          )
          .limit(240);
        for (const row of context) {
          const sender = resolveWhatsAppSenderWithAliases(
            row.senderId,
            senderAliases,
          );
          if (
            sender &&
            !recentIds.has(row.id) &&
            timeOf(row) >= (senderCutoffs.get(sender) ?? Infinity)
          )
            rows.push(row);
        }
      }
      // A page boundary is not an album boundary. Include older siblings for
      // coverage and allow them to finish under the same per-pass quota.
      const albumIds = [
        ...new Set(
          recent.flatMap((m) => (m.mediaGroupId ? [m.mediaGroupId] : [])),
        ),
      ];
      if ((claimed || visionMode !== "off") && albumIds.length) {
        const siblings = await db
          .select(SUGGESTION_CONTEXT_PROJECTION)
          .from(menaWhatsAppMessages)
          .where(
            and(
              eq(menaWhatsAppMessages.workspaceId, workspaceId),
              eq(menaWhatsAppMessages.instanceName, selection.instanceName),
              eq(menaWhatsAppMessages.groupId, groupId),
              eq(menaWhatsAppMessages.messageStatus, "received"),
              inArray(menaWhatsAppMessages.mediaGroupId, albumIds),
            ),
          )
          .limit(501);
        if (siblings.length > 500) {
          logger.warn({ workspaceId, groupId }, "WHATSAPP_ALBUM_CONTEXT_LIMIT");
          if (token) throw new Error("WHATSAPP_ALBUM_CONTEXT_LIMIT");
          continue;
        }
        const seen = new Set(rows.map((row) => row.id));
        for (const sibling of siblings)
          if (!seen.has(sibling.id)) rows.push(sibling);
      }
      const contextOnlyIds = new Set(
        rows.slice(recent.length).map((row) => row.id),
      );
      const windowIds = new Set(rows.map((row) => row.id));
      const [windowMediaSummaries, senderPolicies] = await Promise.all([
        summarizeWhatsAppMediaByMessage(
          workspaceId,
          selection.instanceName,
          groupId,
          rows.map((row) => ({
            id: row.id,
            messageTimestamp: row.messageTimestamp,
          })),
        ),
        getWhatsAppSenderPolicies(workspaceId, selection.instanceName, groupId),
      ]);
      const windowMessages = rows
        .filter((row) => row.source !== "archive")
        .map((message) =>
          toWhatsAppSuggestionMessage(
            {
              ...message,
              groupJid: message.groupJid ?? null,
            },
            windowMediaSummaries.get(message.id) ??
              EMPTY_WHATSAPP_ASSOCIATION_MEDIA_SUMMARY,
            senderAliases,
          ),
        );
      if (token) {
        pendingIds = new Set(
          windowMessages
            .filter(
              (m) => recentIds.has(m.id) && (m.pendingMediaCount ?? 0) > 0,
            )
            .map((m) => m.id),
        );
      }
      const peerMessages = (
        await loadExplicitReplyPeerRows(
          { workspaceId, instanceName: selection.instanceName, groupId },
          recent,
          senderAliases,
        )
      ).filter((peer) => !windowIds.has(peer.id));
      const messages = [...windowMessages, ...peerMessages];
      if (messages.length < 2) {
        await complete();
        continue;
      }
      let visualEvidence: Parameters<
        typeof autoAcceptWhatsAppSuggestions
      >[0]["visualEvidence"];
      let reviewOnlyIds: ReadonlySet<string> | undefined;
      let sharedDecisions:
        | Awaited<
            ReturnType<
              typeof import("./whatsapp-vision-grouping.ts").runWhatsAppVisionGroupingForGroup
            >
          >["decisions"]
        | undefined;
      // Review only: no new automatic edges, extraction side effects or vision
      // calls for backfill, including older replies outside the claimed page.
      const historical =
        !!claimed &&
        reviewHistoricalBatch(
          messages,
          process.env.WHATSAPP_ASSOCIATION_LIVE_AFTER,
        );
      if (claimed) {
        for (const peer of peerMessages) contextOnlyIds.add(peer.id);
      }
      if (!historical && visionMode !== "off") {
        try {
          // Loaded on demand: with grouping switched off the vision pass and
          // the storage, model and association modules it pulls in are never
          // part of the worker's graph. In `suggest` mode, vision persists
          // review candidates without auto-accepting edges.
          const {
            runWhatsAppVisionGroupingForGroup,
            WHATSAPP_VISION_GROUPING_MAX_CALLS_PER_PASS,
          } = await import("./whatsapp-vision-grouping.ts");
          if (!visionBudgetInitialized) {
            if (process.env.WHATSAPP_PRODUCT_FAST_QUEUE === "true") {
              const now = Date.now();
              const window = fastWindows.get(workspaceId);
              if (window && window.expires > now) {
                visionBudget = window.budget;
              } else {
                if (fastWindows.size >= GROUP_CURSOR_WORKSPACE_LIMIT) {
                  for (const [id, slot] of fastWindows)
                    if (slot.expires <= now) fastWindows.delete(id);
                }
                if (fastWindows.size < GROUP_CURSOR_WORKSPACE_LIMIT) {
                  visionBudget.remainingCalls =
                    WHATSAPP_VISION_GROUPING_MAX_CALLS_PER_PASS;
                  fastWindows.set(workspaceId, {
                    expires: now + 60_000,
                    budget: visionBudget,
                  });
                }
              }
            } else {
              visionBudget.remainingCalls =
                WHATSAPP_VISION_GROUPING_MAX_CALLS_PER_PASS;
            }
            visionBudgetInitialized = true;
          }
          if (
            !options?.skipVisionModelCalls &&
            visionBudget.remainingCalls === 0 &&
            !visionResume.has(pageKey) &&
            messages.some((m) => m.mediaAvailable && !contextOnlyIds.has(m.id))
          ) {
            if (visionResume.size >= GROUP_CURSOR_WORKSPACE_LIMIT) {
              const oldest = visionResume.keys().next().value;
              if (oldest !== undefined) visionResume.delete(oldest);
            }
            visionResume.set(pageKey, selection.id);
          }
          const visionResult = await runWhatsAppVisionGroupingForGroup({
            workspaceId,
            instanceName: selection.instanceName,
            groupId,
            messages,
            cacheOnlyIds: claimed
              ? new Set(
                  messages.filter((m) => !recentIds.has(m.id)).map((m) => m.id),
                )
              : new Set(
                  rows
                    .filter(
                      (m) =>
                        contextOnlyIds.has(m.id) &&
                        (!m.mediaGroupId || !albumIds.includes(m.mediaGroupId)),
                    )
                    .map((m) => m.id),
                ),
            mode: visionMode,
            linkAutomation,
            budget: visionBudget,
            senderAliases,
            senderPolicies,
          });
          result.accepted += visionResult.linked.length / 2;
          result.linked.push(...visionResult.linked);
          sharedDecisions = visionResult.decisions;
          reviewOnlyIds = visionResult.reviewOnlyIds;
          visualEvidence = visionResult.visualEvidence;
        } catch (error) {
          if (token) throw error;
          if (visionMode === "live")
            reviewOnlyIds = new Set(
              messages.filter((m) => m.mediaGroupId).map((m) => m.id),
            );
          logger.warn(
            { error, workspaceId, groupId },
            "WHATSAPP_VISION_GROUPING_PASS_FAILED",
          );
        }
      }
      // A shadow run must not let the following time-based pass write the
      // very edges that the dry run is intended to compare.
      if (visionMode === "shadow") {
        result.groups++;
        continue;
      }
      const accepted = await autoAcceptWhatsAppSuggestions({
        workspaceId,
        instanceName: selection.instanceName,
        groupId,
        messages,
        linkAutomation: historical ? "suggest" : linkAutomation,
        decisions: sharedDecisions,
        contextOnlyIds,
        reviewOnlyIds,
        visualEvidence,
        senderAliases,
        senderPolicies,
      });
      await complete();
      result.groups += 1;
      if (accepted.acceptedCount === 0) continue;
      result.accepted += accepted.acceptedCount;
      result.linked.push(...accepted.messageIds);
      logger.info(
        {
          workspaceId,
          groupId,
          instanceName: selection.instanceName,
          accepted: accepted.acceptedCount,
          linked: accepted.messageIds.length,
        },
        "WHATSAPP_ASSOCIATION_AUTO_ACCEPT_PASS",
      );
    } catch (error) {
      if (token) {
        try {
          await db.execute(
            sql`SELECT public.defer_whatsapp_associations(${token}::uuid, false)`,
          );
        } catch (retryError) {
          // If the database is down, lease expiry recovers this claim.
          logger.warn(
            { retryError, groupId },
            "WHATSAPP_ASSOCIATION_DEFER_FAILED",
          );
        }
      }
      // The group is still there on the next pass and fails the same way; its
      // stack trace is reported once in a while instead of once per pass.
      if (groupFailureThrottle.shouldLog(`${workspaceId}\u0000${groupId}`)) {
        logger.warn(
          { error, workspaceId, groupId },
          "WHATSAPP_ASSOCIATION_AUTO_ACCEPT_GROUP_FAILED",
        );
      }
    }
  }
  result.linked = [...new Set(result.linked)];
  return result;
}

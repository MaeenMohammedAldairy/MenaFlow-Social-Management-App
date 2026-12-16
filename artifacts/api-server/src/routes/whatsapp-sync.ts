import { and, eq, inArray, ne, or, sql } from "drizzle-orm";

import {
  db,
  menaWhatsAppConnections,
  menaWhatsAppGroups,
  menaWhatsAppGroupJids,
  menaWhatsAppGroupSelections,
  menaWhatsAppMessages,
  menaWhatsAppSyncStates,
  posts,
  productExtractionSources,
} from "@workspace/db";

import { getAuth } from "@clerk/express";
import { Router, type IRouter, type RequestHandler } from "express";
import { isLocalAuthDisabled, requireOwnerId } from "../lib/owner-access";
import { resolveOwnerConsoleAccess } from "../lib/owner-console.ts";
import {
  requireWorkspace,
  requestWorkspaceContext,
  requestWorkspaceId,
} from "../lib/workspace-context";

import {
  EvolutionApiError,
  verifyWhatsAppWebhookSecret,
  whatsappWebhookUrl,
} from "../lib/whatsapp-evolution";
import { resolveWhatsAppGroupSyncTargets } from "../lib/whatsapp-group-identity";
import { buildWhatsAppSyncStatusGroups } from "../lib/whatsapp-sync-status";
import { hasEnabledWhatsAppSyncType } from "../lib/whatsapp-sync-options";
import {
  mapWithConcurrency,
  resolveSyncGroupConcurrency,
  resolveSyncHeartbeatMs,
} from "../lib/sync-run-control";

import {
  ensureSyncState,
  updateSyncState,
  cancelStaleWhatsAppSyncs,
  createWhatsAppHistorySharedScanCache,
  syncGroupHistory,
  touchWhatsAppSyncStatesHeartbeat,
  trackActiveWhatsAppSyncStates,
  WHATSAPP_SYNC_STALE_THRESHOLD_MS,
  DEFAULT_WHATSAPP_HISTORY_IMPORT_LIMIT,
  MAX_WHATSAPP_HISTORY_IMPORT_LIMIT,
} from "../lib/whatsapp-sync";
import {
  describeWhatsAppInboundOutcome,
  logInboundWebhookOutcome,
} from "../lib/inbound-webhook-diagnostics";
import { recordInboundWebhookAttempt } from "../lib/inbound-delivery-log";
import {
  orphanCleanupFromSweep,
  repairWhatsAppInbound,
} from "../lib/whatsapp-webhook-self-heal";
import { sweepOrphanWhatsAppInstances } from "../lib/whatsapp-orphan-instance-sweep";
import { whatsappPhoneDigits } from "../lib/whatsapp-orphan-instance-policy";
import type { WhatsAppInboundProbe } from "../lib/whatsapp-webhook-self-heal-policy";
import { enqueueWhatsAppWebhookDelivery } from "../lib/whatsapp-webhook-inbox.ts";
import { logger } from "../lib/logger.ts";

const router: IRouter = Router();

const requireWorkspaceOwner: RequestHandler = (req, res, next) => {
  const context = requestWorkspaceContext(req);
  if (!context) {
    next(new Error("WORKSPACE_CONTEXT_MISSING"));
    return;
  }
  if (context.role !== "owner") {
    res.status(403).json({
      error: "يقتصر تعديل مزامنة واتساب على مالك مساحة العمل.",
      code: "WORKSPACE_MANAGEMENT_REQUIRED",
    });
    return;
  }
  next();
};
const syncSettingKeys = [
  "autoSyncEnabled",
  "syncMessagesEnabled",
  "syncImagesEnabled",
  "syncVideosEnabled",
] as const;

// Keep the run claimed until the worker acknowledges the request. A late
// cancel for a previous run must not stop its replacement.
router.post(
  "/social/whatsapp/sync-cancel",
  requireWorkspace,
  requireWorkspaceOwner,
  async (req, res) => {
  if (!requireOwnerId(req, res)) return;
  const { groupId, startedAt } = req.body ?? {};
  if (typeof groupId !== "string" || !groupId || typeof startedAt !== "string" || !Number.isFinite(Date.parse(startedAt))) {
    res.status(400).json({error: "بيانات المزامنة غير صالحة."});
    return;
  }
  const states = menaWhatsAppSyncStates;
  const [run] = await db.update(states).set({lastError: "CANCEL_REQUESTED"}).where(and(
    eq(states.workspaceId, requestWorkspaceId(req)), eq(states.groupId, groupId),
    eq(states.status, "running"), eq(states.startedAt, new Date(startedAt)),
  )).returning({id: states.id});
  if (!run) res.status(409).json({error: "انتهت هذه المزامنة بالفعل."});
  else res.status(204).end();
});

router.post(
  "/social/whatsapp/sync-now",
  requireWorkspace,
  requireWorkspaceOwner,
  async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;
  const includeHistory = req.body?.includeHistory !== false;
  const historyDays = req.body?.historyDays;
  if (historyDays !== undefined && (!includeHistory || ![1,3,7,30].includes(historyDays) ||
      typeof req.body?.groupJid !== "string" || !req.body.groupJid.trim())) {
    res.status(400).json({error: "حدّد مجموعة واحدة وفترة استيراد صالحة."});
    return;
  }
  const requestedHistoryLimit = req.body?.historyLimit;
  const requestedGroupJid =
    typeof req.body?.groupJid === "string" && req.body.groupJid.trim()
      ? req.body.groupJid.trim()
      : null;
  if (
    includeHistory &&
    requestedHistoryLimit !== undefined &&
    (typeof requestedHistoryLimit !== "number" ||
      !Number.isInteger(requestedHistoryLimit) ||
      requestedHistoryLimit < 1 ||
      requestedHistoryLimit > MAX_WHATSAPP_HISTORY_IMPORT_LIMIT)
  ) {
    res.status(400).json({
      error: `عدد الرسائل السابقة يجب أن يكون بين 1 و${MAX_WHATSAPP_HISTORY_IMPORT_LIMIT}.`,
    });
    return;
  }
  const historyLimit =
    includeHistory && typeof requestedHistoryLimit === "number"
      ? requestedHistoryLimit
      : DEFAULT_WHATSAPP_HISTORY_IMPORT_LIMIT;

  try {
    const [connection] = await db
      .select()
      .from(menaWhatsAppConnections)
      .where(eq(menaWhatsAppConnections.workspaceId, workspaceId))
      .limit(1);
    if (!connection) {
      res.status(404).json({ error: "حساب واتساب غير موجود." });
      return;
    }
    if (connection.status !== "connected") {
      res.status(409).json({
        error: "حساب واتساب غير متصل حالياً. أعد الربط ثم حاول المزامنة مجدداً.",
        code: "WHATSAPP_NOT_CONNECTED",
      });
      return;
    }
    if (!hasEnabledWhatsAppSyncType(connection) || (historyDays && req.body.historyMedia === false && !connection.syncMessagesEnabled)) {
      res.status(200).json({ status: "no_sync_options", groups: [] });
      return;
    }
    await cancelStaleWhatsAppSyncs(workspaceId, connection.instanceName);
    const groups = await db
      .select()
      .from(menaWhatsAppGroupSelections)
      .where(
        and(
          eq(menaWhatsAppGroupSelections.workspaceId, workspaceId),
          eq(menaWhatsAppGroupSelections.instanceName, connection.instanceName),
          eq(menaWhatsAppGroupSelections.selected, true),
        ),
      );

    if (groups.length === 0) {
      res.status(200).json({ status: "no_selected_groups", groups: [] });
      return;
    }
    if (groups.some((group) => !group.groupId)) {
      res.status(409).json({
        error:
          "توجد اختيارات قديمة بلا هوية مجموعة مؤكدة. شغّل تقرير ترحيل الهوية وراجع السجلات قبل المزامنة.",
      });
      return;
    }

    const selectedGroups = await db
      .select({
        id: menaWhatsAppGroups.id,
        kind: menaWhatsAppGroups.kind,
        parentGroupId: menaWhatsAppGroups.parentGroupId,
        name: menaWhatsAppGroupSelections.groupName,
      })
      .from(menaWhatsAppGroupSelections)
      .innerJoin(
        menaWhatsAppGroups,
        and(
          eq(menaWhatsAppGroups.id, menaWhatsAppGroupSelections.groupId),
          eq(menaWhatsAppGroups.workspaceId, workspaceId),
          eq(menaWhatsAppGroups.instanceName, connection.instanceName),
        ),
      )
      .where(
        and(
          eq(menaWhatsAppGroupSelections.workspaceId, workspaceId),
          eq(menaWhatsAppGroupSelections.instanceName, connection.instanceName),
          eq(menaWhatsAppGroupSelections.selected, true),
        ),
      );
    if (selectedGroups.length !== groups.length) {
      res.status(409).json({
        error:
          "تعذر مطابقة كل الاختيارات مع هوية المجموعة ضمن اتصال واتساب الحالي.",
      });
      return;
    }
    const allGroups = await db
      .select({
        id: menaWhatsAppGroups.id,
        kind: menaWhatsAppGroups.kind,
        parentGroupId: menaWhatsAppGroups.parentGroupId,
        name: menaWhatsAppGroups.name,
      })
      .from(menaWhatsAppGroups)
      .where(
        and(
          eq(menaWhatsAppGroups.workspaceId, workspaceId),
          eq(menaWhatsAppGroups.instanceName, connection.instanceName),
        ),
      );
    const syncTargets = resolveWhatsAppGroupSyncTargets(
      selectedGroups,
      allGroups,
    );
    if (syncTargets.length === 0) {
      res.status(200).json({
        status: "no_linked_announcement_groups",
        groups: [],
      });
      return;
    }
    const targetIds = syncTargets.map(({ id }) => id);
    const targetJids = await db
      .select({
        groupId: menaWhatsAppGroupJids.groupId,
        groupJid: menaWhatsAppGroupJids.groupJid,
      })
      .from(menaWhatsAppGroupJids)
      .where(
        and(
          eq(menaWhatsAppGroupJids.workspaceId, workspaceId),
          eq(menaWhatsAppGroupJids.instanceName, connection.instanceName),
          inArray(menaWhatsAppGroupJids.groupId, targetIds),
        ),
      );
    const jidByGroupId = new Map(
      targetJids.map(({ groupId, groupJid }) => [groupId, groupJid]),
    );
    const allSyncGroups = syncTargets.flatMap((group) => {
      const groupJid = jidByGroupId.get(group.id);
      return groupJid ? [{ ...group, groupJid }] : [];
    });
    if (allSyncGroups.length !== syncTargets.length) {
      throw new Error("WHATSAPP_GROUP_IDENTITY_JID_MISSING");
    }
    const requestedGroupIds = requestedGroupJid
      ? new Set([
          ...targetJids
            .filter(({ groupJid }) => groupJid === requestedGroupJid)
            .map(({ groupId }) => groupId),
          ...groups
            .filter(({ groupJid, groupId }) => groupJid === requestedGroupJid && groupId)
            .map(({ groupId }) => groupId!),
        ])
      : null;
    const syncGroups = requestedGroupJid
      ? allSyncGroups.filter(
          (group) =>
            group.groupJid === requestedGroupJid ||
            Boolean(requestedGroupIds?.has(group.id)),
        )
      : allSyncGroups;
    if (requestedGroupJid && syncGroups.length !== 1) {
      res.status(404).json({
        error: "المجموعة المطلوبة غير موجودة ضمن المجموعات المحددة للمزامنة.",
      });
      return;
    }

    const syncStartedAt = new Date();
    // Parallel on purpose: this loop sits in front of the 202 response, and a
    // sequential pass made the trigger's latency proportional to the selected
    // group count (three round trips per group against a shared pool). The
    // groups are disjoint rows, so the upserts do not contend with each other.
    await Promise.all(
      syncGroups.map((group) =>
        ensureSyncState(
          workspaceId,
          connection.instanceName,
          group.groupJid,
          group.id,
          connection,
        ),
      ),
    );
    const claimedStates = await db
      .update(menaWhatsAppSyncStates)
      .set({
        status: "running",
        startedAt: syncStartedAt,
        completedAt: null,
        lastError: null,
        importedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        updatedAt: syncStartedAt,
      })
      .where(
        and(
          eq(menaWhatsAppSyncStates.workspaceId, workspaceId),
          eq(menaWhatsAppSyncStates.instanceName, connection.instanceName),
          ne(menaWhatsAppSyncStates.status, "running"),
          inArray(
            menaWhatsAppSyncStates.groupId,
            syncGroups.map((group) => group.id),
          ),
        ),
      )
      .returning({
        id: menaWhatsAppSyncStates.id,
        groupId: menaWhatsAppSyncStates.groupId,
      });
    const claimedStateIdByGroupId = new Map(
      claimedStates.flatMap(({ id, groupId }) =>
        groupId ? [[groupId, id] as const] : [],
      ),
    );
    const claimedGroups = syncGroups.filter((group) =>
      claimedStateIdByGroupId.has(group.id),
    );
    if (claimedGroups.length === 0) {
      res.status(200).json({
        status: "already_running",
        groups: syncGroups.map((group) => ({
          groupJid: group.groupJid,
          groupName: group.name,
        })),
      });
      return;
    }

    const claimedStateIds = claimedStates.map((state) => state.id);
    const releaseActiveStates = trackActiveWhatsAppSyncStates(claimedStateIds);
    const queuedStateIds = new Set(claimedStateIds);
    const queuedHeartbeatTimer = setInterval(() => {
      const pendingIds = [...queuedStateIds];
      if (pendingIds.length === 0) return;
      void touchWhatsAppSyncStatesHeartbeat(pendingIds).catch((error) => {
        logger.warn(
          { workspaceId, err: error },
          "Failed to refresh queued WhatsApp sync state heartbeat",
        );
      });
    }, resolveSyncHeartbeatMs());
    queuedHeartbeatTimer.unref?.();
    const sharedScanCache = createWhatsAppHistorySharedScanCache();

    // Bounded: forty selected groups used to mean forty parallel history
    // scans against one Evolution instance and one database pool. The limit is
    // configurable and clamped, so a typo cannot reintroduce the flood.
    void mapWithConcurrency(
      claimedGroups,
      resolveSyncGroupConcurrency(),
      async (group) => {
        const stateId = claimedStateIdByGroupId.get(group.id);
        if (stateId) queuedStateIds.delete(stateId);
        try {
          await syncGroupHistory(
            workspaceId,
            connection.instanceName,
            group.groupJid,
            group.name,
            group.id,
            includeHistory,
            false,
            historyLimit,
            {
              sharedScanCache,
              ...(historyDays ? { archive: {
                since: new Date(syncStartedAt.getTime() - historyDays * 86400000),
                until: syncStartedAt,
                media: req.body.historyMedia !== false,
                automation: req.body.historyAutomation === true,
              } } : {}),
            },
          );
        } catch (error) {
          const reason =
            error instanceof Error
              ? error.message.slice(0, 160)
              : "WHATSAPP_HISTORY_SYNC_FAILED";
          logger.error(
            {
              workspaceId,
              instanceName: connection.instanceName,
              groupJid: group.groupJid,
              reason,
            },
            "WhatsApp historical sync failed before processing",
          );
          try {
            await ensureSyncState(
              workspaceId,
              connection.instanceName,
              group.groupJid,
              group.id,
              connection,
            );
            await updateSyncState(
              workspaceId,
              connection.instanceName,
              group.groupJid,
              group.id,
              {
                status: "failed",
                lastError: reason,
                failedCount: 1,
                completedAt: new Date(),
              },
            );
          } catch (stateError) {
            logger.error(
              {
                workspaceId,
                instanceName: connection.instanceName,
                groupJid: group.groupJid,
                reason:
                  stateError instanceof Error
                    ? stateError.message.slice(0, 160)
                    : "SYNC_STATE_UPDATE_FAILED",
              },
              "Could not persist WhatsApp historical sync failure",
            );
          }
        }
      },
    )
      .catch((error: unknown) => {
        logger.error(
          {
            workspaceId,
            reason:
              error instanceof Error
                ? error.message.slice(0, 160)
                : "SYNC_BATCH_FAILED",
          },
          "WhatsApp historical sync task batch failed",
        );
      })
      .finally(() => {
        clearInterval(queuedHeartbeatTimer);
        releaseActiveStates();
      });

    res.status(202).json({
      status: "started",
      includeHistory,
      groups: syncGroups.map((group) => ({
        groupJid: group.groupJid,
        groupName: group.name,
      })),
    });
  } catch (error) {
    logger.error({ error }, "Error starting WhatsApp sync");
    res.status(500).json({ error: "تعذر بدء مزامنة واتساب." });
  }
});

router.get(
  "/social/whatsapp/sync-status",
  requireWorkspace,
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    const workspaceId = requestWorkspaceId(req);
    if (!ownerId) return;

    try {
      const [connection] = await db
        .select()
        .from(menaWhatsAppConnections)
        .where(eq(menaWhatsAppConnections.workspaceId, workspaceId))
        .limit(1);
      if (!connection) {
        res.status(404).json({ error: "حساب واتساب غير موجود." });
        return;
      }

      let [states, selections, allGroups] = await Promise.all([
        db
          .select()
          .from(menaWhatsAppSyncStates)
          .where(
            and(
              eq(menaWhatsAppSyncStates.workspaceId, workspaceId),
              eq(menaWhatsAppSyncStates.instanceName, connection.instanceName),
            ),
          ),
        db
          .select({
            groupId: menaWhatsAppGroupSelections.groupId,
            groupJid: menaWhatsAppGroupSelections.groupJid,
            productAutoExtract: menaWhatsAppGroupSelections.productAutoExtract,
            linkAutomation: menaWhatsAppGroupSelections.linkAutomation,
          })
          .from(menaWhatsAppGroupSelections)
          .where(
            and(
              eq(menaWhatsAppGroupSelections.workspaceId, workspaceId),
              eq(
                menaWhatsAppGroupSelections.instanceName,
                connection.instanceName,
              ),
              eq(menaWhatsAppGroupSelections.selected, true),
            ),
          ),
        db
          .select({
            id: menaWhatsAppGroups.id,
            kind: menaWhatsAppGroups.kind,
            parentGroupId: menaWhatsAppGroups.parentGroupId,
            name: menaWhatsAppGroups.name,
          })
          .from(menaWhatsAppGroups)
          .where(
            and(
              eq(menaWhatsAppGroups.workspaceId, workspaceId),
              eq(menaWhatsAppGroups.instanceName, connection.instanceName),
            ),
          ),
      ]);
      if (
        states.some(
          (state) =>
            state.status === "running" &&
            Date.now() - state.updatedAt.getTime() >=
              WHATSAPP_SYNC_STALE_THRESHOLD_MS,
        )
      ) {
        await cancelStaleWhatsAppSyncs(workspaceId, connection.instanceName);
        states = await db
          .select()
          .from(menaWhatsAppSyncStates)
          .where(
            and(
              eq(menaWhatsAppSyncStates.workspaceId, workspaceId),
              eq(menaWhatsAppSyncStates.instanceName, connection.instanceName),
            ),
          );
      }
      const groupsById = new Map(allGroups.map((group) => [group.id, group]));
      const selectedGroups = resolveWhatsAppGroupSyncTargets(
        selections.flatMap(({ groupId }) => {
          const group = groupId ? groupsById.get(groupId) : undefined;
          return group ? [group] : [];
        }),
        allGroups,
      );
      // Selections carry the primary JID; targets without a selection row
      // (community expansion) fall back to the group directory.
      const groupJidByGroupId = new Map<string, string>();
      for (const selection of selections) {
        if (selection.groupId && !groupJidByGroupId.has(selection.groupId)) {
          groupJidByGroupId.set(selection.groupId, selection.groupJid);
        }
      }
      const missingJidGroupIds = selectedGroups
        .map(({ id }) => id)
        .filter((groupId) => !groupJidByGroupId.has(groupId));
      if (missingJidGroupIds.length > 0) {
        const directoryJids = await db
          .select({
            groupId: menaWhatsAppGroupJids.groupId,
            groupJid: menaWhatsAppGroupJids.groupJid,
          })
          .from(menaWhatsAppGroupJids)
          .where(
            and(
              eq(menaWhatsAppGroupJids.workspaceId, workspaceId),
              eq(
                menaWhatsAppGroupJids.instanceName,
                connection.instanceName,
              ),
              inArray(menaWhatsAppGroupJids.groupId, missingJidGroupIds),
            ),
          );
        for (const row of directoryJids) {
          if (row.groupId && !groupJidByGroupId.has(row.groupId)) {
            groupJidByGroupId.set(row.groupId, row.groupJid);
          }
        }
      }
      // Count stored messages for every selected JID — not only JIDs that
      // already have a sync state — so webhook-only traffic still surfaces.
      const countedGroupJids = [
        ...new Set([
          ...groupJidByGroupId.values(),
          ...states.map((state) => state.groupJid),
        ]),
      ];
      const countedGroupIds = [
        ...new Set([
          ...selectedGroups.map((group) => group.id),
          ...states
            .map((state) => state.groupId)
            .filter((groupId): groupId is string => Boolean(groupId)),
        ]),
      ];
      const groupScopeFilter =
        countedGroupIds.length > 0 && countedGroupJids.length > 0
          ? or(
              inArray(menaWhatsAppMessages.groupId, countedGroupIds),
              inArray(menaWhatsAppMessages.groupJid, countedGroupJids),
            )
          : countedGroupIds.length > 0
            ? inArray(menaWhatsAppMessages.groupId, countedGroupIds)
            : inArray(menaWhatsAppMessages.groupJid, countedGroupJids);
      const savedMessageCounts =
        countedGroupJids.length > 0 || countedGroupIds.length > 0
          ? await db
              .select({
                groupId: menaWhatsAppMessages.groupId,
                groupJid: menaWhatsAppMessages.groupJid,
                count: sql<number>`count(*)::int`,
                actionableCount: sql<number>`count(*) filter (
                  where (
                    ${menaWhatsAppMessages.mediaAvailable} = true
                    or char_length(trim(coalesce(nullif(trim(${menaWhatsAppMessages.textBody}), ''), ${menaWhatsAppMessages.caption}, ''))) >= 15
                  )
                  and not exists (
                    select 1 from ${posts}
                    where ${posts.workspaceId} = ${workspaceId}
                      and ${posts.sourceType} = 'whatsapp'
                      and ${posts.sourceMessageId} = ${menaWhatsAppMessages.id}
                  )
                  and not exists (
                    select 1 from ${productExtractionSources}
                    where ${productExtractionSources.workspaceId} = ${workspaceId}
                      and ${productExtractionSources.messageId} = ${menaWhatsAppMessages.id}
                  )
                )::int`,
              })
              .from(menaWhatsAppMessages)
              .where(
                and(
                  eq(menaWhatsAppMessages.workspaceId, workspaceId),
                  eq(
                    menaWhatsAppMessages.instanceName,
                    connection.instanceName,
                  ),
                  ne(menaWhatsAppMessages.messageStatus, "deleted"),
                  groupScopeFilter,
                ),
              )
              .groupBy(
                menaWhatsAppMessages.groupId,
                menaWhatsAppMessages.groupJid,
              )
          : [];
      const savedMessageCountByGroupJid = new Map<string, number>();
      const actionableMessageCountByGroupJid = new Map<string, number>();
      for (const row of savedMessageCounts) {
        const canonicalJid =
          (row.groupId ? groupJidByGroupId.get(row.groupId) : undefined) ??
          row.groupJid;
        savedMessageCountByGroupJid.set(
          canonicalJid,
          (savedMessageCountByGroupJid.get(canonicalJid) ?? 0) + row.count,
        );
        actionableMessageCountByGroupJid.set(
          canonicalJid,
          (actionableMessageCountByGroupJid.get(canonicalJid) ?? 0) +
            row.actionableCount,
        );
      }

      const productAutoExtractByGroupId = new Map<string, boolean>();
      for (const selection of selections) {
        if (selection.groupId) {
          productAutoExtractByGroupId.set(
            selection.groupId,
            Boolean(selection.productAutoExtract),
          );
        }
      }
      const linkAutomationByGroupId = new Map<string, "auto" | "suggest" | "manual">();
      for (const selection of selections) {
        if (selection.groupId && selection.linkAutomation) {
          linkAutomationByGroupId.set(selection.groupId, selection.linkAutomation);
        }
      }
      // For communities expanded to child announcement groups, inherit the
      // parent selection's productAutoExtract and linkAutomation preferences.
      for (const target of selectedGroups) {
        if (
          !productAutoExtractByGroupId.has(target.id) &&
          target.parentGroupId &&
          productAutoExtractByGroupId.has(target.parentGroupId)
        ) {
          productAutoExtractByGroupId.set(
            target.id,
            Boolean(productAutoExtractByGroupId.get(target.parentGroupId)),
          );
        }
        if (
          !linkAutomationByGroupId.has(target.id) &&
          target.parentGroupId &&
          linkAutomationByGroupId.has(target.parentGroupId)
        ) {
          linkAutomationByGroupId.set(
            target.id,
            linkAutomationByGroupId.get(target.parentGroupId)!,
          );
        }
      }

      res.json({
        autoSyncEnabled: connection.autoSyncEnabled,
        syncMessagesEnabled: connection.syncMessagesEnabled,
        syncImagesEnabled: connection.syncImagesEnabled,
        syncVideosEnabled: connection.syncVideosEnabled,
        // Selected groups are listed even before their first sync run
        // (status "idle"); otherwise the client disables "sync now" forever
        // on a fresh workspace because sync states only exist post-sync.
        groups: buildWhatsAppSyncStatusGroups({
          targets: selectedGroups,
          states,
          groupJidByGroupId,
          savedMessageCountByGroupJid,
          actionableMessageCountByGroupJid,
          productAutoExtractByGroupId,
          linkAutomationByGroupId,
        }),
      });
    } catch (error) {
      logger.error({ error }, "Error fetching WhatsApp sync status");
      res.status(500).json({ error: "تعذر جلب حالة المزامنة." });
    }
  },
);

router.put(
  "/social/whatsapp/sync-settings",
  requireWorkspace,
  requireWorkspaceOwner,
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    const workspaceId = requestWorkspaceId(req);
    if (!ownerId) return;

    if (
      typeof req.body !== "object" ||
      req.body === null ||
      Array.isArray(req.body)
    ) {
      res.status(400).json({ error: "إعدادات مزامنة واتساب غير صالحة." });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const allowedSettings = new Set<string>(syncSettingKeys);
    const hasUnknownSetting = Object.keys(body).some(
      (key) => !allowedSettings.has(key),
    );
    if (hasUnknownSetting || Object.keys(body).length === 0) {
      res.status(400).json({ error: "إعدادات مزامنة واتساب غير صالحة." });
      return;
    }
    const settings: Partial<Record<(typeof syncSettingKeys)[number], boolean>> =
      {};
    for (const key of syncSettingKeys) {
      if (!Object.prototype.hasOwnProperty.call(body, key)) continue;
      const value = body[key];
      if (typeof value !== "boolean") {
        res.status(400).json({ error: "إعدادات مزامنة واتساب غير صالحة." });
        return;
      }
      settings[key] = value;
    }

    try {
      const updated = await db
        .update(menaWhatsAppConnections)
        .set(settings)
        .where(eq(menaWhatsAppConnections.workspaceId, workspaceId))
        .returning({
          autoSyncEnabled: menaWhatsAppConnections.autoSyncEnabled,
          syncMessagesEnabled: menaWhatsAppConnections.syncMessagesEnabled,
          syncImagesEnabled: menaWhatsAppConnections.syncImagesEnabled,
          syncVideosEnabled: menaWhatsAppConnections.syncVideosEnabled,
        });
      const [connection] = updated;
      if (!connection) {
        res.status(404).json({ error: "حساب واتساب غير موجود." });
        return;
      }

      res.json(connection);
    } catch (error) {
      logger.error({ error }, "Error updating WhatsApp sync settings");
      res.status(500).json({ error: "تعذر حفظ إعداد المزامنة التلقائية." });
    }
  },
);

/**
 * Re-registers the Evolution webhook for this workspace's instance.
 *
 * Pairing and reconnect-confirm both configure it, but the two things that break
 * it later — a rotated `WHATSAPP_EVOLUTION_WEBHOOK_SECRET`, or an API domain that
 * moved — happen without any pairing, and the only symptom is that inbound events
 * stop arriving. The scheduled self-heal worker handles both automatically;
 * this route remains a support-only escape hatch and answers with the exact URL
 * that was registered.
 */
router.post(
  "/social/whatsapp/reconfigure-webhook",
  requireWorkspace,
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    if (!ownerId) return;
    const operatorAccess = resolveOwnerConsoleAccess({
      userId: isLocalAuthDisabled() ? null : (getAuth(req).userId ?? null),
      authorization: undefined,
    });
    if (!operatorAccess.allowed) {
      res.status(403).json({
        error: "يقتصر هذا الإجراء على مشغّل المنصة.",
        code: "OPERATOR_ACCESS_REQUIRED",
      });
      return;
    }
    const workspaceId = requestWorkspaceId(req);
    const [connection] = await db
      .select({
        instanceName: menaWhatsAppConnections.instanceName,
        phoneNumber: menaWhatsAppConnections.phoneNumber,
      })
      .from(menaWhatsAppConnections)
      .where(eq(menaWhatsAppConnections.workspaceId, workspaceId))
      .limit(1);
    if (!connection) {
      res.status(404).json({
        error: "لا يوجد حساب واتساب مربوط بهذه المساحة.",
        code: "WHATSAPP_NOT_CONNECTED",
      });
      return;
    }
    try {
      // Support-only escape hatch. Scope the orphan sweep to this workspace's
      // phone number and active instance (never a global scheduled sweep), then
      // run an explicit webhook reconfigure and fail honestly if it did not
      // succeed. This endpoint has no merchant UI after verification.
      const sweep = await sweepOrphanWhatsAppInstances({
        workspaceId,
        keepInstanceName: connection.instanceName,
        phoneNumber: connection.phoneNumber ?? null,
        trigger: "webhook_reconfigure",
      });
      const probe: WhatsAppInboundProbe = {
        windowMs: 0,
        unknownInstanceNames: [],
        rejectedSecretCount: 0,
        lastRejectedAt: null,
        lastAcceptedAt: null,
        activeConnections: [
          {
            workspaceId,
            instanceName: connection.instanceName,
            phoneNumber: connection.phoneNumber ?? null,
          },
        ],
      };
      const repair = await repairWhatsAppInbound({
        trigger: "support",
        plan: {
          action: "reconfigure",
          reasons: [],
          needsSweep: false,
          needsReconfigure: false,
        },
        probe,
        forceReconfigure: true,
      });
      const connectionPhoneDigits = whatsappPhoneDigits(connection.phoneNumber);
      const rawCleanup = orphanCleanupFromSweep(sweep);
      const orphanCleanup = {
        ...rawCleanup,
        instances: rawCleanup.instances.filter(
          (entry) =>
            entry.instanceName === connection.instanceName ||
            entry.action === "deleted" ||
            entry.action === "delete_failed" ||
            (connectionPhoneDigits !== null &&
              entry.phoneNumber === connectionPhoneDigits),
        ),
      };
      if (!repair.reconfiguredInstanceNames.includes(connection.instanceName)) {
        const failure = repair.reconfigureFailures.find(
          (item) => item.instanceName === connection.instanceName,
        );
        throw new EvolutionApiError(
          failure?.statusCode ?? 502,
          failure?.code ?? "EVOLUTION_WEBHOOK_SET_FAILED",
        );
      }
      res.json({
        ok: true,
        instanceName: connection.instanceName,
        webhookUrl: whatsappWebhookUrl(),
        reconfiguredAt: new Date().toISOString(),
        orphanCleanup,
      });
    } catch (error) {
      const code =
        error instanceof EvolutionApiError
          ? error.message
          : error instanceof Error
            ? error.message
            : "WHATSAPP_WEBHOOK_RECONFIGURE_FAILED";
      logger.error(
        { workspaceId, instanceName: connection.instanceName, code },
        "WhatsApp webhook reconfiguration failed",
      );
      const message =
        code === "WHATSAPP_WEBHOOK_SECRET_REQUIRED"
          ? "اضبط WHATSAPP_EVOLUTION_WEBHOOK_SECRET في الخادم ثم أعد المحاولة؛ بدونه ترفض Evolution إرسال الأحداث."
          : code === "WHATSAPP_WEBHOOK_URL_REQUIRED"
            ? "اضبط WHATSAPP_EVOLUTION_WEBHOOK_URL أو DOMAIN في الخادم ليعرف Evolution عنوان هذا الخادم العام."
            : code === "WHATSAPP_WEBHOOK_URL_INVALID"
              ? "قيمة WHATSAPP_EVOLUTION_WEBHOOK_URL أو DOMAIN غير صالحة كرابط. صححها ثم أعد المحاولة."
              : "تعذر إعادة تسجيل ويب هوك واتساب لدى Evolution. تحقق من WHATSAPP_EVOLUTION_BASE_URL وWHATSAPP_EVOLUTION_API_KEY ثم أعد المحاولة.";
      const status =
        error instanceof EvolutionApiError && error.statusCode >= 400 && error.statusCode < 600
          ? error.statusCode
          : 502;
      res.status(status).json({ error: message, code });
    }
  },
);

router.post("/social/whatsapp/webhook", async (req, res) => {
  if (!verifyWhatsAppWebhookSecret(req.headers["x-evolution-api-key"])) {
    // Proves Evolution reached us with the wrong key — the alternative reading
    // of "no automatic replies" is that it never called us at all.
    const rejected = describeWhatsAppInboundOutcome("REJECTED_SECRET");
    logInboundWebhookOutcome(logger, rejected, {
      path: "/social/whatsapp/webhook",
    });
    // The refusal happens before any instance lookup, so the row carries no
    // workspace; it is still the evidence that Evolution reached us.
    void recordInboundWebhookAttempt({
      platform: "whatsapp",
      event: rejected.event,
      deliveryConfirmed: rejected.deliveryConfirmed,
      context: { path: "/social/whatsapp/webhook" },
    });
    res.status(401).json({ ok: false });
    return;
  }
  try {
    if (!(await enqueueWhatsAppWebhookDelivery(req.body ?? {}))) {
      const duplicate = describeWhatsAppInboundOutcome("DUPLICATE");
      logInboundWebhookOutcome(logger, duplicate, {
        path: "/social/whatsapp/webhook",
      });
      res.status(200).json({ ok: true, duplicate: true });
      return;
    }
    res.status(200).json({ ok: true });
  } catch (error) {
    logger.error({ err: error }, "Evolution webhook could not be persisted");
    res.status(500).json({ ok: false });
  }
});

export default router;

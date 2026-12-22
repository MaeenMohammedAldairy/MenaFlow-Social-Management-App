import { allocateChannel } from "../lib/channel-allocation.ts";
import { and, eq, inArray, ne, sql } from "drizzle-orm";

import {
  db,
  pool,
  menaMetaConnections,
  menaMetaWebhookSubscriptions,
  menaWhatsAppConnections,
  menaWhatsAppGroups,
  menaWhatsAppGroupJids,
  menaWhatsAppGroupSelections,
  menaInboundWebhookEvents,
  menaWhatsAppLinkCandidates,
  menaWhatsAppMessageMedia,
  menaWhatsAppMessages,
  productExtractionSuggestions,
  whatsappProductExtractionJobs,
  workspaceMembers,
} from "@workspace/db";
import { Router, type IRouter, type RequestHandler } from "express";
import { requestOwnerId, requireOwnerId } from "../lib/owner-access";
import {
  requireWorkspace,
  requestWorkspaceContext,
  requestWorkspaceId,
} from "../lib/workspace-context";
import { metaAuthorizationStatus } from "../lib/meta-oauth";
import {
  filterHistoryRecordsForGroup,
  extractRemoteJidFromEnvelope,
} from "../lib/whatsapp-message-scope";

import {
  configureWhatsAppWebhook,
  EvolutionApiError,
  clearConnectionStateCache,
  evolutionConnectionState,
  evolutionRequest,
  mapEvolutionConnectionState,
} from "../lib/whatsapp-evolution";
import { sweepOrphanWhatsAppInstances } from "../lib/whatsapp-orphan-instance-sweep";

import {
  whatsappInstanceNameForPhone,
} from "../lib/whatsapp-instance";
import { mayReactivateWhatsAppConnection } from "../lib/whatsapp-connection-reactivation.ts";
import { stampSupersededWhatsAppConnectionUnlinks } from "../lib/whatsapp-connection-unlinked.ts";
import {
  computeWhatsAppSilenceReauth,
  DEFAULT_SELF_HEAL_SILENCE_MS,
  WHATSAPP_WEBHOOK_PROCESSED_EVENT,
} from "../lib/whatsapp-webhook-self-heal-policy.ts";
import { subscriptionDenial } from "../lib/subscription-denial.ts";

import { connectedWhatsAppForWorkspace } from "./whatsapp-groups";
import { evolutionErrorResponse } from "./whatsapp-route-errors";
import { asRecord, queryString } from "../lib/value-utils.ts";

import { pairingCodeFrom, pairingQrBase64From } from "../lib/whatsapp-pairing";
import {
  canConnectChannel,
  notifyQuotaApproaching,
} from "../lib/subscriptions";
import {
  ACTIVE_WHATSAPP_CONNECTION_STATUSES,
  canJoinSharedWhatsAppInstance,
  decideWhatsAppPhoneOwnership,
  isActiveWhatsAppConnectionStatus,
  normalizeWhatsAppPhoneDigits,
  whatsappPhoneLockKey,
} from "../lib/whatsapp-phone-ownership.ts";
import { logger } from "../lib/logger.ts";
import { saveWhatsAppGroupSelections } from "../lib/whatsapp-group-selection-save.ts";

const router: IRouter = Router();
const MAX_WHATSAPP_GROUP_SELECTIONS = 500;

const requireWorkspaceOwner: RequestHandler = (req, res, next) => {
  const context = requestWorkspaceContext(req);
  if (!context) {
    next(new Error("WORKSPACE_CONTEXT_MISSING"));
    return;
  }
  if (context.role !== "owner") {
    res.status(403).json({
      error: "يقتصر تعديل اتصالات واتساب على مالك مساحة العمل.",
      code: "WORKSPACE_MANAGEMENT_REQUIRED",
    });
    return;
  }
  next();
};

/**
 * Reads every connection row that holds one normalized phone number.
 * The expression matches the generated `phone_digits` column introduced later,
 * so this works before and after that migration without a second code path.
 *
 * Active rows own the number. So does an unmarked `disconnected` row whose
 * session is in fact alive: the provider only reported a brief `close`, and
 * ignoring it would let another account take over or delete a live session.
 */
async function findWhatsAppPhoneOwners(digits: string, workspaceId: string) {
  const rows = await db
    .select({
      workspaceId: menaWhatsAppConnections.workspaceId,
      status: menaWhatsAppConnections.status,
      instanceName: menaWhatsAppConnections.instanceName,
      unlinkedAt: menaWhatsAppConnections.unlinkedAt,
    })
    .from(menaWhatsAppConnections)
    .where(
      sql`regexp_replace(regexp_replace(translate(coalesce(${menaWhatsAppConnections.phoneNumber}, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '[^0-9]', '', 'g'), '^00(?=[1-9])', '', 'g') = ${digits}`,
    );
  const owners: Array<{
    workspaceId: string;
    status: string;
    instanceName: string;
  }> = [];
  for (const row of rows) {
    if (isActiveWhatsAppConnectionStatus(row.status)) {
      owners.push(row);
    } else if (
      row.workspaceId !== workspaceId &&
      row.status === "disconnected" &&
      !row.unlinkedAt
    ) {
      const state = await evolutionConnectionState(row.instanceName).catch(
        () => null,
      );
      if (state === "open") owners.push({ ...row, status: "connected" });
      if (state === "connecting") owners.push({ ...row, status: "connecting" });
    }
  }
  return owners;
}

/**
 * True when the provider confirms no phone ever completed pairing on this
 * instance. Entering a number proves nothing, so such an attempt must not keep
 * the number's real owner out. Any doubt answers false and keeps the refusal.
 */
async function whatsappPairingNeverCompleted(
  instanceName: string,
): Promise<boolean> {
  let payload: unknown;
  try {
    payload = await evolutionRequest(
      `instance/fetchInstances?instanceName=${encodeURIComponent(instanceName)}`,
    );
  } catch (err) {
    return err instanceof EvolutionApiError && err.statusCode === 404;
  }
  if (!Array.isArray(payload)) return false;
  const instance = payload
    .map(asRecord)
    .find((item) => item?.name === instanceName);
  return (
    Boolean(instance) &&
    instance?.connectionStatus !== "open" &&
    // Evolution fills this in when a phone links and keeps it across drops.
    instance?.ownerJid === null
  );
}

/** One session-owned client: advisory locks must be taken and freed on it. */
async function withWhatsAppPhoneLock<T>(
  digits: string,
  run: () => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  const key = whatsappPhoneLockKey(digits);
  try {
    await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
      key,
    ]);
    try {
      return await run();
    } finally {
      // A failed unlock must not mask the result of `run()` (e.g. a successful
      // status confirmation); the advisory lock dies with the session anyway.
      try {
        await client.query(
          "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
          [key],
        );
      } catch (unlockError) {
        logger.error(
          { unlockError },
          "Failed to release WhatsApp phone pairing lock",
        );
      }
    }
  } finally {
    client.release();
  }
}

/**
 * Fixed lock ordering across WhatsApp connect, disconnect, and status checks:
 * phone lock first (when known), workspace lock second; release in reverse on
 * the same session-owned pool client.
 */
async function withWhatsAppPhoneAndWorkspaceLocks<T>(
  phoneDigits: string | null,
  workspaceId: string,
  run: () => Promise<T>,
): Promise<T> {
  const lockClient = await pool.connect();
  let phoneLockAcquired = false;
  let workspaceLockAcquired = false;
  const phoneLockKey = phoneDigits ? whatsappPhoneLockKey(phoneDigits) : null;
  const workspaceLockKey = `menaflow:whatsapp-pairing:${workspaceId}`;
  try {
    if (phoneLockKey) {
      await lockClient.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
        phoneLockKey,
      ]);
      phoneLockAcquired = true;
    }
    await lockClient.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
      workspaceLockKey,
    ]);
    workspaceLockAcquired = true;
    return await run();
  } finally {
    try {
      if (workspaceLockAcquired) {
        await lockClient.query(
          "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
          [workspaceLockKey],
        );
      }
    } catch (unlockError) {
      logger.error(
        { unlockError },
        "Failed to release WhatsApp workspace pairing lock",
      );
    }
    try {
      if (phoneLockAcquired && phoneLockKey) {
        await lockClient.query(
          "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
          [phoneLockKey],
        );
      }
    } catch (unlockError) {
      logger.error(
        { unlockError },
        "Failed to release WhatsApp phone ownership lock",
      );
    } finally {
      lockClient.release();
    }
  }
}

/** Best-effort cleanup of a legacy workspace-derived instance only after replacement succeeds. */
async function cleanupLegacyWhatsAppInstanceIfUnused(input: {
  workspaceId: string;
  legacyInstanceName: string | null;
  newInstanceName: string;
}): Promise<void> {
  const { workspaceId, legacyInstanceName, newInstanceName } = input;
  if (!legacyInstanceName || legacyInstanceName === newInstanceName) return;
  try {
    const otherActive = await db
      .select({ workspaceId: menaWhatsAppConnections.workspaceId })
      .from(menaWhatsAppConnections)
      .where(
        and(
          eq(menaWhatsAppConnections.instanceName, legacyInstanceName),
          inArray(menaWhatsAppConnections.status, [
            ...ACTIVE_WHATSAPP_CONNECTION_STATUSES,
          ]),
        ),
      );
    if (otherActive.some((row) => row.workspaceId !== workspaceId)) return;
    await evolutionRequest(
      `instance/delete/${encodeURIComponent(legacyInstanceName)}`,
      { method: "DELETE" },
    );
    logger.info(
      { workspaceId, legacyInstanceName, newInstanceName },
      "Deleted legacy WhatsApp instance during shared-instance migration",
    );
  } catch (err) {
    if (err instanceof EvolutionApiError && err.statusCode === 404) {
      // Already gone — expected after Evolution restarts or table cleanup.
    } else {
      logger.warn(
        {
          workspaceId,
          legacyInstanceName,
          error: err instanceof Error ? err.message : "UNKNOWN",
        },
        "Could not delete legacy WhatsApp instance; proceeding with new phone-derived name",
      );
    }
  }
}

type WhatsAppConnectionRow = typeof menaWhatsAppConnections.$inferSelect;

async function readWhatsAppConnection(workspaceId: string) {
  const [connection] = await db
    .select()
    .from(menaWhatsAppConnections)
    .where(eq(menaWhatsAppConnections.workspaceId, workspaceId))
    .limit(1);
  return connection;
}

/**
 * Disconnecting switches group syncing off, so an explicit link after one
 * switches it back on: otherwise the number reads as linked while new group
 * messages are dropped. Automatic replies stay off until the merchant enables
 * them, because they write to customers. In an upsert these columns are the
 * values from before it.
 */
const autoSyncAfterRelink = sql`CASE
  WHEN ${menaWhatsAppConnections.status} = 'disconnected'
    AND ${menaWhatsAppConnections.unlinkedAt} IS NOT NULL THEN true
  ELSE ${menaWhatsAppConnections.autoSyncEnabled} END`;

/**
 * Writes a status the provider reported, only onto the row it was read for: a
 * disconnect or re-pair that landed in between wins over this older reading.
 */
async function saveWhatsAppProviderStatus(
  connection: WhatsAppConnectionRow,
  status: "connected" | "connecting" | "disconnected",
): Promise<void> {
  if (connection.status === status) return;
  await db
    .update(menaWhatsAppConnections)
    .set(
      status === "connected"
        ? { status, connectedAt: new Date(), unlinkedAt: null }
        : { status },
    )
    .where(
      and(
        eq(menaWhatsAppConnections.workspaceId, connection.workspaceId),
        eq(menaWhatsAppConnections.instanceName, connection.instanceName),
        eq(menaWhatsAppConnections.status, connection.status),
      ),
    );
}

/**
 * Brings an inactive row back to life after a brief provider `close`. Runs
 * under the phone lock because another account may be linking this number.
 */
async function reactivateWhatsAppConnection(
  stale: WhatsAppConnectionRow,
  status: "connected" | "connecting",
): Promise<boolean> {
  const run = async () => {
    const connection = await readWhatsAppConnection(stale.workspaceId);
    if (
      !connection ||
      connection.instanceName !== stale.instanceName ||
      !(await mayReactivateWhatsAppConnection(connection))
    )
      return false;
    await saveWhatsAppProviderStatus(connection, status);
    return true;
  };
  return stale.phoneDigits
    ? withWhatsAppPhoneLock(stale.phoneDigits, run)
    : run();
}

export { extractRemoteJidFromEnvelope, filterHistoryRecordsForGroup };

router.get("/social/connections", requireWorkspace, async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;

  const [connection] = await db
    .select()
    .from(menaMetaConnections)
    .where(eq(menaMetaConnections.workspaceId, workspaceId))
    .limit(1);

  const webhookSubscriptions = connection
    ? await db
        .select({
          platform: menaMetaWebhookSubscriptions.platform,
          accountId: menaMetaWebhookSubscriptions.accountId,
          lastErrorCode: menaMetaWebhookSubscriptions.lastErrorCode,
        })
        .from(menaMetaWebhookSubscriptions)
        .where(eq(menaMetaWebhookSubscriptions.workspaceId, workspaceId))
    : [];
  const metaStatus = (
    platform: "facebook" | "instagram",
    accountId: string,
  ) => {
    if (!connection) return null;
    const tokenInvalid = webhookSubscriptions.some(
      (subscription) =>
        subscription.platform === platform &&
        subscription.accountId === accountId &&
        subscription.lastErrorCode === "token_invalid",
    );
    return metaAuthorizationStatus({ ...connection, tokenInvalid }, platform);
  };

  const waConnection = await readWhatsAppConnection(workspaceId);

  let whatsappState:
    | "connected"
    | "connecting"
    | "disconnected"
    | "failed"
    | "missing"
    | "unavailable"
    | null = null;
  if (
    waConnection?.unlinkedAt &&
    !isActiveWhatsAppConnectionStatus(waConnection.status)
  ) {
    // Unlinked on purpose. The provider is not asked: whatever session exists
    // under this phone-derived name now belongs to someone else.
    whatsappState = "disconnected";
  } else if (waConnection) {
    try {
      const providerState = await evolutionConnectionState(
        waConnection.instanceName,
      );
      whatsappState = mapEvolutionConnectionState(
        providerState,
        waConnection.status === "failed",
      );
    } catch (err) {
      if (err instanceof EvolutionApiError && err.statusCode === 404) {
        whatsappState = "missing";
      } else {
        logger.warn(
          {
            workspaceId,
            statusCode:
              err instanceof EvolutionApiError ? err.statusCode : null,
          },
          "Unable to verify WhatsApp connection state",
        );
        whatsappState =
          waConnection.status === "failed" ? "failed" : "unavailable";
      }
    }
    if (whatsappState === "connected" || whatsappState === "connecting") {
      if (isActiveWhatsAppConnectionStatus(waConnection.status)) {
        await saveWhatsAppProviderStatus(waConnection, whatsappState);
      } else if (
        !(await reactivateWhatsAppConnection(waConnection, whatsappState))
      ) {
        whatsappState = "disconnected";
      }
    } else if (whatsappState === "disconnected") {
      await saveWhatsAppProviderStatus(waConnection, "disconnected");
    }
  }

  // Silence verdict for the card: still labelled connected, but no accepted
  // inbound event beyond the worker's silence threshold. Computed read-side
  // from the same evidence the self-heal worker repairs on; a failed read
  // degrades to "not measured" rather than claiming a reauth.
  // The stamp now lives on the connection row itself (main's lifecycle
  // rewrite); a set value means the merchant unlinked and has not relinked.
  const waUnlinkedAt = waConnection?.unlinkedAt ?? null;
  let waNeedsReauth = false;
  let waSilentSince: Date | null = null;
  const waEffectivelyConnected =
    waConnection?.status === "connected" || whatsappState === "connected";
  if (waConnection && waEffectivelyConnected && !waUnlinkedAt) {
    try {
      const [lastProcessed] = await db
        .select({
          lastAt: sql<Date | null>`max(${menaInboundWebhookEvents.createdAt})`,
        })
        .from(menaInboundWebhookEvents)
        .where(
          and(
            eq(menaInboundWebhookEvents.platform, "whatsapp"),
            eq(
              menaInboundWebhookEvents.event,
              WHATSAPP_WEBHOOK_PROCESSED_EVENT,
            ),
            eq(menaInboundWebhookEvents.instanceName, waConnection.instanceName),
          ),
        );
      const envThreshold = Number(process.env.WHATSAPP_SELF_HEAL_SILENCE_MS);
      const verdict = computeWhatsAppSilenceReauth({
        nowMs: Date.now(),
        lastProcessedAtMs: lastProcessed?.lastAt
          ? new Date(lastProcessed.lastAt).getTime()
          : null,
        // The reconcile above may have just re-stamped connected_at in the
        // DB while this object still holds the old value; mirror it.
        connectedAtMs:
          whatsappState === "connected" &&
          waConnection.status !== "connected"
            ? Date.now()
            : waConnection.connectedAt.getTime(),
        rowConnected: true,
        unlinked: false,
        silenceThresholdMs:
          Number.isFinite(envThreshold) && envThreshold > 0
            ? envThreshold
            : DEFAULT_SELF_HEAL_SILENCE_MS,
      });
      waNeedsReauth = verdict.needsReauth;
      waSilentSince = verdict.silentSince;
    } catch {
      // Unmeasured: keep the previous display rather than alarm on a bad read.
    }
  }

  res.json({
    facebook: connection
      ? {
          accountId: connection.pageId,
          accountName: connection.pageName,
          connectedAt: connection.connectedAt.toISOString(),
          ...metaStatus("facebook", connection.pageId),
        }
      : null,
    instagram:
      connection?.instagramUserId && connection.instagramUsername
        ? {
            accountId: connection.instagramUserId,
            accountName: connection.instagramUsername,
            connectedAt: connection.connectedAt.toISOString(),
            ...metaStatus("instagram", connection.instagramUserId),
          }
        : null,
    whatsapp: waConnection
      ? {
          accountId: waConnection.instanceName,
          accountName: waConnection.phoneNumber || waConnection.instanceName,
          connectedAt: waConnection.connectedAt.toISOString(),
          connected: whatsappState === "connected",
          connectionState: whatsappState ?? "unavailable",
          instanceName: waConnection.instanceName,
          phoneNumber: waConnection.phoneNumber || undefined,
          unlinkedAt:
            whatsappState === "connected"
              ? null
              : (waConnection.unlinkedAt?.toISOString() ?? null),
          needsReauth: waNeedsReauth,
          silentSince: waSilentSince?.toISOString() ?? null,
        }
      : null,
  });
});

/**
 * Pipeline funnel counts (strict plan Phase 4): where did everything the
 * merchant's groups produced actually land — messages in, media stored,
 * links awaiting review, product suggestions awaiting review, drafts
 * created. Read-only aggregates over the workspace's own rows; rendered as
 * the stage strip on the sources screen so a stalled stage is visible at a
 * glance instead of discoverable only by opening each tool.
 *
 * Scope: `messagesReceived` counts only messages from SELECTED groups
 * (including sub-groups whose parent is selected — the same rule the live
 * ingestion gate applies), matching the synced-groups total instead of
 * counting dormant traffic stored before selection existed.
 */
router.get(
  "/social/whatsapp/pipeline-summary",
  requireWorkspace,
  async (req, res) => {
    const workspaceId = requestWorkspaceId(req);
    const countWhere = async (
      build: () => Promise<Array<{ value: number | string }>>,
    ) => {
      const [row] = await build();
      return Number(row?.value ?? 0);
    };
    const selectedSelectionRows = await db
      .select({ groupId: menaWhatsAppGroupSelections.groupId })
      .from(menaWhatsAppGroupSelections)
      .where(
        and(
          eq(menaWhatsAppGroupSelections.workspaceId, workspaceId),
          eq(menaWhatsAppGroupSelections.selected, true),
        ),
      );
    const scopedGroupIds = new Set(
      selectedSelectionRows
        .map((row) => row.groupId)
        .filter((groupId): groupId is string => Boolean(groupId)),
    );
    if (scopedGroupIds.size > 0) {
      const childGroupRows = await db
        .select({ id: menaWhatsAppGroups.id })
        .from(menaWhatsAppGroups)
        .where(
          and(
            eq(menaWhatsAppGroups.workspaceId, workspaceId),
            inArray(menaWhatsAppGroups.parentGroupId, [...scopedGroupIds]),
          ),
        );
      for (const row of childGroupRows) scopedGroupIds.add(row.id);
    }
    const [messagesReceived, mediaStored, mediaFailed, pendingLinks, suggestionsReview, draftsCreated, jobsOpen] =
      await Promise.all([
        scopedGroupIds.size === 0
          ? Promise.resolve(0)
          : countWhere(async () =>
              db
                .select({ value: sql<number>`cast(count(*) as int)` })
                .from(menaWhatsAppMessages)
                .where(
                  and(
                    eq(menaWhatsAppMessages.workspaceId, workspaceId),
                    inArray(menaWhatsAppMessages.groupId, [...scopedGroupIds]),
                  ),
                ),
            ),
        countWhere(async () =>
          db
            .select({ value: sql<number>`cast(count(*) as int)` })
            .from(menaWhatsAppMessageMedia)
            .where(
              and(
                eq(menaWhatsAppMessageMedia.workspaceId, workspaceId),
                eq(menaWhatsAppMessageMedia.downloadStatus, "stored"),
              ),
            ),
        ),
        countWhere(async () =>
          db
            .select({ value: sql<number>`cast(count(*) as int)` })
            .from(menaWhatsAppMessageMedia)
            .where(
              and(
                eq(menaWhatsAppMessageMedia.workspaceId, workspaceId),
                eq(menaWhatsAppMessageMedia.downloadStatus, "failed"),
              ),
            ),
        ),
        countWhere(async () =>
          db
            .select({ value: sql<number>`cast(count(*) as int)` })
            .from(menaWhatsAppLinkCandidates)
            .where(
              and(
                eq(menaWhatsAppLinkCandidates.workspaceId, workspaceId),
                eq(menaWhatsAppLinkCandidates.status, "pending"),
              ),
            ),
        ),
        countWhere(async () =>
          db
            .select({ value: sql<number>`cast(count(*) as int)` })
            .from(productExtractionSuggestions)
            .where(
              and(
                eq(productExtractionSuggestions.workspaceId, workspaceId),
                inArray(productExtractionSuggestions.status, [
                  "review",
                  "possible_duplicate",
                ]),
              ),
            ),
        ),
        countWhere(async () =>
          db
            .select({ value: sql<number>`cast(count(*) as int)` })
            .from(productExtractionSuggestions)
            .where(
              and(
                eq(productExtractionSuggestions.workspaceId, workspaceId),
                eq(productExtractionSuggestions.status, "draft_created"),
              ),
            ),
        ),
        countWhere(async () =>
          db
            .select({ value: sql<number>`cast(count(*) as int)` })
            .from(whatsappProductExtractionJobs)
            .where(
              and(
                eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
                inArray(whatsappProductExtractionJobs.status, [
                  "pending",
                  "processing",
                  "waiting_media",
                  "waiting_association",
                ]),
              ),
            ),
        ),
      ]);
    res.json({
      messagesReceived,
      mediaStored,
      mediaFailed,
      pendingLinks,
      suggestionsAwaitingReview: suggestionsReview,
      draftsCreated,
      extractionJobsOpen: jobsOpen,
    });
  },
);

router.post(
  "/social/whatsapp/connect",
  requireWorkspace,
  requireWorkspaceOwner,
  async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;

  const channelAccess = await canConnectChannel(workspaceId, "whatsapp");
  if (!channelAccess.allowed) {
    const denial = subscriptionDenial("channels", channelAccess);
    res.status(denial.status).json(denial.body);
    return;
  }

  const inputPhone =
    typeof req.body?.phoneNumber === "string"
      ? req.body.phoneNumber.trim()
      : "";
  const phoneNumber = inputPhone.replace(/[\s().-]/g, "");
  if (!/^\+?[1-9]\d{7,14}$/.test(phoneNumber)) {
    res.status(400).json({
      error: "أدخل رقم هاتف دولي صحيحاً مع رمز الدولة.",
    });
    return;
  }
  const evolutionPhoneNumber = phoneNumber.replace(/^\+/, "");
  const phoneDigits = normalizeWhatsAppPhoneDigits(phoneNumber);
  if (!phoneDigits) {
    res.status(400).json({
      error: "أدخل رقم هاتف دولي صحيحاً مع رمز الدولة.",
    });
    return;
  }

  const refreshCode = req.body?.refreshCode === true;
  let pairingInstanceName: string | null = null;
  let pairingAttemptPersisted = false;
  try {
    await withWhatsAppPhoneAndWorkspaceLocks(
      phoneDigits,
      workspaceId,
      async () => {
        const existingRows = await db
      .select()
      .from(menaWhatsAppConnections)
      .where(eq(menaWhatsAppConnections.workspaceId, workspaceId))
      .limit(1);
    const existingConnection = existingRows[0];

    // Every decision below may delete or join a session, so none of them may
    // rest on a reading cached before the phone finished linking.
    clearConnectionStateCache();

    // -----------------------------------------------------------------------
    // Shared-instance resolution: find every active connection for this phone
    // across ALL workspaces.  If another workspace already holds the number,
    // we reuse its Evolution instance (one linked device in WhatsApp) instead
    // of creating a conflicting second session.
    // -----------------------------------------------------------------------
    const phoneOwners = await findWhatsAppPhoneOwners(
      phoneDigits,
      workspaceId,
    );
    const ownership = decideWhatsAppPhoneOwnership({
      digits: phoneDigits,
      currentWorkspaceId: workspaceId,
      rows: phoneOwners,
    });

    let abandonedPairingWorkspaceIds: string[] = [];
    if (ownership.status === "shared_elsewhere") {
      const otherActiveWorkspaceIds = phoneOwners
        .filter(
          (row) =>
            isActiveWhatsAppConnectionStatus(row.status) &&
            row.workspaceId !== workspaceId,
        )
        .map((row) => row.workspaceId);
      const callerOwnedMemberships =
        otherActiveWorkspaceIds.length > 0
          ? await db
              .select({ workspaceId: workspaceMembers.workspaceId })
              .from(workspaceMembers)
              .where(
                and(
                  eq(workspaceMembers.userId, ownerId),
                  eq(workspaceMembers.role, "owner"),
                  inArray(workspaceMembers.workspaceId, otherActiveWorkspaceIds),
                ),
              )
          : [];
      const allowedToShare = canJoinSharedWhatsAppInstance({
        currentWorkspaceId: workspaceId,
        existingRows: phoneOwners,
        callerOwnedWorkspaceIds: new Set(
          callerOwnedMemberships.map((row) => row.workspaceId),
        ),
      });
      const unprovenPairing =
        !allowedToShare &&
        phoneOwners.every(
          (row) =>
            row.workspaceId === workspaceId || row.status === "connecting",
        ) &&
        (await whatsappPairingNeverCompleted(ownership.instanceName));
      if (unprovenPairing) {
        abandonedPairingWorkspaceIds = otherActiveWorkspaceIds;
      } else if (!allowedToShare) {
        res.status(409).json({
          error:
            "رقم الواتساب هذا مرتبط بالفعل بمساحة عمل أخرى. استخدم حساب المالك نفسه لمشاركة الاتصال، أو افصله من المساحة الأخرى أولاً.",
          code: "WHATSAPP_PHONE_IN_USE",
        });
        return;
      }
    }

    // The instance we will work with.  In priority order:
    //  1. An instance another workspace already connected for this phone (only
    //     after verifying the caller owns that workspace above).
    //  2. A fresh phone-derived name — always derived from the phone number so
    //     that every workspace connecting the same number resolves to the same
    //     Evolution instance (one linked device in WhatsApp).
    //
    // We deliberately do NOT fall back to existingConnection.instanceName here.
    // Legacy connections created before the shared-instance migration carry a
    // workspace-derived name (menaflow-{sha256(workspaceId)}); reusing it would
    // create a second, conflicting Evolution session on the same phone.  The
    // phone-derived name is the single source of truth.
    const sharedInstanceName =
      ownership.status === "shared_elsewhere" &&
      abandonedPairingWorkspaceIds.length === 0 &&
      ownership.instanceName.trim()
        ? ownership.instanceName.trim()
        : null;
    const instanceName =
      sharedInstanceName ?? whatsappInstanceNameForPhone(phoneDigits);

    // Defer deleting any legacy workspace-derived instance until after the
    // replacement succeeds (quota accepted and either webhook configured on an
    // open shared instance or pairing code issued). Deleting early destroys a
    // working session when channel allocation fails or Evolution errors out.
    const legacyInstanceName =
      existingConnection?.instanceName &&
      existingConnection.instanceName !== instanceName
        ? existingConnection.instanceName
        : null;

    // Refuse replacing an already-connected WhatsApp number without
    // disconnecting first (probed against the existing instance when the
    // requested number differs).
    const existingPhoneDigits = existingConnection
      ? normalizeWhatsAppPhoneDigits(existingConnection.phoneNumber)
      : null;
    const connectsDifferentNumber =
      Boolean(existingConnection) &&
      existingPhoneDigits !== null &&
      existingPhoneDigits !== phoneDigits;
    if (existingConnection?.status === "connected" && connectsDifferentNumber) {
      let existingEvolutionOpen = false;
      try {
        existingEvolutionOpen =
          (await evolutionConnectionState(existingConnection.instanceName)) ===
          "open";
      } catch {
        // If Evolution cannot be probed, do not block re-pairing over a dead
        // session; the same-open check below still guards the open fast path.
      }
      if (existingEvolutionOpen) {
        res.status(409).json({
          error: "يوجد حساب واتساب متصل بالفعل. افصله قبل ربط حساب آخر.",
        });
        return;
      }
    }

    // Check the Evolution state of the resolved instance.
    let evolutionState: string | null = null;
    let existingInstanceMissing = false;
    const continuesPairing =
      !sharedInstanceName &&
      abandonedPairingWorkspaceIds.length === 0 &&
      existingConnection?.status === "connecting" &&
      existingConnection.instanceName === instanceName;
    try {
      evolutionState = await evolutionConnectionState(instanceName);
      if (evolutionState === "close" && continuesPairing) {
        // A phone that just linked restarts its session and reads `close` for
        // a moment. Look again before treating it as dead and deleting it.
        await new Promise((resolve) => {
          setTimeout(resolve, 2_000);
        });
        clearConnectionStateCache();
        evolutionState = await evolutionConnectionState(instanceName);
      }
    } catch (err) {
      if (err instanceof EvolutionApiError && err.statusCode === 404) {
        existingInstanceMissing = true;
      } else {
        // Evolution returned an error other than 404 while probing the
        // instance state — e.g. 500 from a corrupted Baileys session, or
        // 502 when the Evolution service is briefly unreachable.  Do NOT
        // abort pairing: treat the state as unknown and fall through to
        // the resilient cleanup + recreate path, which will try to delete
        // the stale instance and create a fresh one.
        logger.warn(
          {
            workspaceId,
            instanceName,
            statusCode:
              err instanceof EvolutionApiError ? err.statusCode : undefined,
            error: err instanceof Error ? err.message : "UNKNOWN",
          },
          "Evolution connection-state probe failed; proceeding to recreate instance",
        );
      }
    }

    // Fast path: the instance is already open and this workspace has a proven
    // claim to it — its own pairing, or an authorized share. It joins instantly
    // with no pairing code. An open instance nobody can account for is not
    // proof of anything, so that case pairs from scratch below.
    const ownsOpenInstance =
      Boolean(sharedInstanceName) ||
      (abandonedPairingWorkspaceIds.length === 0 &&
        existingConnection?.instanceName === instanceName &&
        (isActiveWhatsAppConnectionStatus(existingConnection.status) ||
          (existingConnection.status === "disconnected" &&
            !existingConnection.unlinkedAt)));
    if (evolutionState === "open" && ownsOpenInstance) {
      if (existingConnection && existingConnection.status === "connected") {
        if (
          existingConnection.phoneNumber?.replace(/\D/g, "") ===
          phoneNumber.replace(/\D/g, "")
        ) {
          // This workspace itself is already connected with the same number.
          res.status(409).json({
            error: "رقم الهاتف هذا مربوط بالفعل بحساب واتساب في مساحة العمل.",
          });
          return;
        }
        // This workspace's own existing connection is open with a *different*
        // number — the merchant must disconnect before linking a new one.
        res.status(409).json({
          error: "يوجد حساب واتساب متصل بالفعل. افصله قبل ربط حساب آخر.",
        });
        return;
      }
      // Before saving, so a failure is never reported over a saved link.
      await configureWhatsAppWebhook(instanceName);
      const allocation = await allocateChannel(workspaceId, { kind: "whatsapp" }, async (tx) => {
        await tx
          .insert(menaWhatsAppConnections)
          .values({
            ownerId: existingConnection?.ownerId ?? ownerId,
            workspaceId,
            instanceName,
            phoneNumber,
            status: "connected",
          })
          .onConflictDoUpdate({
            target: menaWhatsAppConnections.workspaceId,
            setWhere: eq(menaWhatsAppConnections.workspaceId, workspaceId),
            set: {
              instanceName,
              phoneNumber,
              status: "connected",
              connectedAt: new Date(),
              unlinkedAt: null,
              autoSyncEnabled: autoSyncAfterRelink,
            },
          });
      });
      if (!allocation.allowed) {
        await canConnectChannel(workspaceId, "whatsapp");
        const denial = subscriptionDenial("channels", allocation);
        res.status(denial.status).json(denial.body);
        return;
      }
      await stampSupersededWhatsAppConnectionUnlinks({
        phoneDigits,
        exceptWorkspaceId: workspaceId,
      });
      await notifyQuotaApproaching(workspaceId, "channels");
      if (!sharedInstanceName) {
        await cleanupLegacyWhatsAppInstanceIfUnused({
          workspaceId,
          legacyInstanceName,
          newInstanceName: instanceName,
        });
      }
      res.json({
        instanceName,
        phoneNumber,
        pairingCode: null,
        state: "connected",
      });
      return;
    }

    // Decide whether we need to (re)create the Evolution instance.
    // When sharing another workspace's instance we never delete it, and create
    // it only when the provider says it is gone (that workspace's row is stale).
    const samePhone =
      existingConnection?.phoneNumber?.replace(/\D/g, "") ===
      phoneNumber.replace(/\D/g, "");
    const recreateInstance = sharedInstanceName
      ? existingInstanceMissing
      : !existingConnection ||
        existingInstanceMissing ||
        refreshCode ||
        !samePhone ||
        abandonedPairingWorkspaceIds.length > 0 ||
        existingConnection.status !== "connecting" ||
        evolutionState !== "connecting";

    const allocation = await allocateChannel(workspaceId, { kind: "whatsapp" }, async (tx) => {
      await tx
      .insert(menaWhatsAppConnections)
      .values({
        ownerId: existingConnection?.ownerId ?? ownerId,
        workspaceId,
        instanceName,
        phoneNumber,
        status: "connecting",
      })
      .onConflictDoUpdate({
        target: menaWhatsAppConnections.workspaceId,
        setWhere: eq(menaWhatsAppConnections.workspaceId, workspaceId),
        set: {
          instanceName,
          phoneNumber,
          status: "connecting",
          unlinkedAt: null,
          autoSyncEnabled: autoSyncAfterRelink,
        },
      });
      if (abandonedPairingWorkspaceIds.length > 0) {
        await tx
          .update(menaWhatsAppConnections)
          .set({ status: "failed", unlinkedAt: new Date() })
          .where(
            and(
              inArray(
                menaWhatsAppConnections.workspaceId,
                abandonedPairingWorkspaceIds,
              ),
              ne(menaWhatsAppConnections.status, "connected"),
            ),
          );
      }
    });
    if (!allocation.allowed) {
      // Recheck through the ordinary path to enqueue the limit notification.
      await canConnectChannel(workspaceId, "whatsapp");
      const denial = subscriptionDenial("channels", allocation);
      res.status(denial.status).json(denial.body);
      return;
    }
    pairingInstanceName = instanceName;
    pairingAttemptPersisted = true;
    await stampSupersededWhatsAppConnectionUnlinks({
      phoneDigits,
      exceptWorkspaceId: workspaceId,
    });
    await notifyQuotaApproaching(workspaceId, "channels");

    if (recreateInstance) {
      // Clear whatever holds this name first, including a leftover no row
      // claims.  If the instance is shared, another workspace is still using it.
      if (!existingInstanceMissing && !sharedInstanceName) {
        // Best-effort delete: Evolution's DELETE /instance/delete internally
        // calls logout() first, which throws "Connection Closed" when the
        // socket is stalled but the in-memory state reads open/connecting.
        // That makes the delete refuse with a non-404 error and blocks pairing.
        // Try logout first (idempotent), then delete; if either fails with
        // anything other than 404, log and proceed — instance/create with the
        // same name may still succeed if Evolution cleaned up internally.
        for (const op of [
          () => evolutionRequest(`instance/logout/${encodeURIComponent(instanceName)}`, { method: "DELETE" }),
          () => evolutionRequest(`instance/delete/${encodeURIComponent(instanceName)}`, { method: "DELETE" }),
        ]) {
          try {
            await op();
          } catch (err) {
            if (err instanceof EvolutionApiError && err.statusCode === 404) {
              // Already gone — exactly what we want.
            } else {
              logger.warn(
                { workspaceId, instanceName, error: err instanceof Error ? err.message : "UNKNOWN" },
                "Evolution instance cleanup failed during re-pair; proceeding to create",
              );
            }
          }
        }
      }
      // Create the instance.  Evolution answers a delete before it finishes
      // removing the record, and refuses the name with 403 until it has, so
      // wait that out.  If the name stays taken the instance really exists and
      // can be connected.
      for (let attempt = 0; ; attempt += 1) {
        try {
          await evolutionRequest("instance/create", {
            method: "POST",
            body: JSON.stringify({
              instanceName,
              number: evolutionPhoneNumber,
              integration: "WHATSAPP-BAILEYS",
              qrcode: true,
              syncFullHistory: true,
            }),
          });
          break;
        } catch (err) {
          if (
            !(err instanceof EvolutionApiError) ||
            ![400, 403, 409].includes(err.statusCode)
          ) {
            throw err;
          }
          if (err.statusCode === 403 && attempt < 3) {
            await new Promise((resolve) => {
              setTimeout(resolve, 1_000);
            });
            continue;
          }
          logger.info(
            { workspaceId, instanceName, statusCode: err.statusCode },
            "Evolution instance already exists; reusing for pairing",
          );
          break;
        }
      }
      clearConnectionStateCache();
    } else if (evolutionState !== "connecting" && !sharedInstanceName) {
      throw new EvolutionApiError(409, "WHATSAPP_INSTANCE_NOT_READY");
    }

    await configureWhatsAppWebhook(instanceName);
    const pairingPath = `instance/connect/${encodeURIComponent(instanceName)}?number=${encodeURIComponent(evolutionPhoneNumber)}`;
    let pairingResponse: unknown = null;
    let pairingCode: string | null = null;
    let pairingQrBase64: string | null = null;
    // Evolution may return only a QR image when WhatsApp withholds the
    // numeric pairing code. The API contract promises at least one of the
    // two, so accept either instead of failing the whole pairing — and stop
    // retrying as soon as either one arrives, because every extra connect
    // request rotates the code in WhatsApp and invalidates the previous one.
    for (
      let attempt = 0;
      attempt < 3 && !pairingCode && !pairingQrBase64;
      attempt += 1
    ) {
      if (attempt > 0) {
        await new Promise((resolve) => {
          setTimeout(resolve, 1_000);
        });
      }
      try {
        pairingResponse = await evolutionRequest(pairingPath);
      } catch (err) {
        if (attempt < 2) {
          logger.warn(
            {
              workspaceId,
              instanceName,
              attempt,
              statusCode:
                err instanceof EvolutionApiError ? err.statusCode : undefined,
              error: err instanceof Error ? err.message : "UNKNOWN",
            },
            "Evolution pairing-code request failed; retrying",
          );
          continue;
        }
        throw err;
      }
      pairingCode = pairingCodeFrom(pairingResponse);
      pairingQrBase64 = pairingQrBase64From(pairingResponse);
    }
    if (!pairingCode && !pairingQrBase64) {
      const responseBody = asRecord(pairingResponse);
      logger.error(
        {
          responseKeys: Object.keys(responseBody ?? {}),
          hasQrCode: Boolean(pairingQrBase64),
          count:
            typeof responseBody?.count === "number"
              ? responseBody.count
              : undefined,
        },
        "Evolution API did not return a WhatsApp pairing code or QR code",
      );
      throw new EvolutionApiError(
        422,
        "EVOLUTION_API_PAIRING_CODE_UNAVAILABLE",
      );
    }

    if (!sharedInstanceName) {
      await cleanupLegacyWhatsAppInstanceIfUnused({
        workspaceId,
        legacyInstanceName,
        newInstanceName: instanceName,
      });
    }

    // Sweep the leftovers of deleted or migrated-away workspaces before handing
    // over the pairing code. Instance names are phone-derived
    // (`menaflow-` + sha256(phoneDigits)[0:12]), so an instance bound to this
    // phone that no connection row claims can only belong to a workspace that is
    // gone — and while it lives it keeps the webhook traffic that this new
    // session needs. Best effort: pairing must not fail because a cleanup did.
    await sweepOrphanWhatsAppInstances({
      workspaceId,
      keepInstanceName: instanceName,
      phoneNumber,
      trigger: "pairing",
    });

    res.json({
      instanceName,
      phoneNumber,
      pairingCode,
      ...(pairingQrBase64 ? { qrCodeBase64: pairingQrBase64 } : {}),
      state: "connecting",
    });
      },
    );
  } catch (err) {
    if (pairingAttemptPersisted && pairingInstanceName) {
      // Only delete the Evolution instance if no other workspace is still
      // actively using it.  In the shared-instance model a second workspace
      // may have joined the same instance; deleting it would break their
      // session.
      let instanceInUseElsewhere = false;
      try {
        const otherActive = await db
          .select({ workspaceId: menaWhatsAppConnections.workspaceId })
          .from(menaWhatsAppConnections)
          .where(
            and(
              eq(menaWhatsAppConnections.instanceName, pairingInstanceName),
              inArray(menaWhatsAppConnections.status, [
                ...ACTIVE_WHATSAPP_CONNECTION_STATUSES,
              ]),
            ),
          );
        instanceInUseElsewhere = otherActive.some(
          (row) => row.workspaceId !== workspaceId,
        );
      } catch {
        // If we can't tell, err on the side of keeping the instance.
        instanceInUseElsewhere = true;
      }
      if (!instanceInUseElsewhere) {
        // Resilient cleanup: Evolution's DELETE /instance/delete internally
        // calls logout() first, which throws "Connection Closed" when the
        // socket is stalled but the in-memory state reads open/connecting.
        // Try logout first (idempotent), then delete; non-404 failures are
        // warn-logged so a stalled instance does not block the status update.
        const cleanupName = pairingInstanceName;
        for (const op of [
          () =>
            evolutionRequest(
              `instance/logout/${encodeURIComponent(cleanupName)}`,
              { method: "DELETE" },
            ),
          () =>
            evolutionRequest(
              `instance/delete/${encodeURIComponent(cleanupName)}`,
              { method: "DELETE" },
            ),
        ]) {
          try {
            await op();
          } catch (cleanupError) {
            if (
              cleanupError instanceof EvolutionApiError &&
              cleanupError.statusCode === 404
            ) {
              // Already gone — exactly what we want.
            } else {
              logger.warn(
                {
                  workspaceId,
                  instanceName: pairingInstanceName,
                  error:
                    cleanupError instanceof Error
                      ? cleanupError.message
                      : "UNKNOWN_ERROR",
                },
                "Evolution instance cleanup failed after pairing error; proceeding",
              );
            }
          }
        }
      }
      try {
        await db
          .update(menaWhatsAppConnections)
          .set({ status: "failed" })
          .where(
            and(
              eq(menaWhatsAppConnections.workspaceId, workspaceId),
              eq(menaWhatsAppConnections.instanceName, pairingInstanceName),
              eq(menaWhatsAppConnections.status, "connecting"),
            ),
          );
      } catch (statusError) {
        logger.error(
          {
            workspaceId,
            instanceName: pairingInstanceName,
            error: statusError,
          },
          "Unable to mark WhatsApp pairing as failed",
        );
      }
    }
    evolutionErrorResponse(res, err, "Error starting WhatsApp pairing");
  }
});

router.get(
  "/social/whatsapp/connection-status",
  requireWorkspace,
  async (req, res) => {
    const ownerId = requestOwnerId(req);
    const workspaceId = requestWorkspaceId(req);
    const instanceName = queryString(req.query.instanceName);
    if (!ownerId) {
      res.status(401).json({ error: "سجّل الدخول أولاً." });
      return;
    }
    if (!instanceName) {
      res.status(400).json({ error: "اسم نسخة واتساب مطلوب." });
      return;
    }

    let connection: WhatsAppConnectionRow | undefined;
    try {
      connection = await readWhatsAppConnection(workspaceId);
      if (!connection || connection.instanceName !== instanceName) {
        res.status(404).json({ error: "جلسة ربط واتساب غير موجودة." });
        return;
      }

      // The usual poll while the merchant is still typing the code changes no
      // ownership, so it takes no lock: each lock holds a pooled database
      // connection, and enough waiting polls would starve the whole server.
      if (isActiveWhatsAppConnectionStatus(connection.status)) {
        const state = mapEvolutionConnectionState(
          await evolutionConnectionState(instanceName),
        );
        if (state !== "connected") {
          if (state === "connecting" || state === "disconnected") {
            await saveWhatsAppProviderStatus(connection, state);
          }
          res.json({ state });
          return;
        }
      }

      const phoneDigits = normalizeWhatsAppPhoneDigits(connection.phoneNumber);
      const verifyAndAdvance = async () => {
        // Re-read inside the phone lock: a disconnect, a re-pair, or another
        // account linking this number may have finished while we waited.
        connection = await readWhatsAppConnection(workspaceId);
        if (!connection || connection.instanceName !== instanceName) {
          res.status(404).json({ error: "جلسة ربط واتساب غير موجودة." });
          return;
        }
        if (!(await mayReactivateWhatsAppConnection(connection))) {
          res.json({
            state: connection.status === "failed" ? "failed" : "disconnected",
          });
          return;
        }
        const providerState = await evolutionConnectionState(instanceName);
        const state = mapEvolutionConnectionState(
          providerState,
          connection.status === "failed",
        );
        if (state === "connected") {
          try {
            await configureWhatsAppWebhook(instanceName);
          } catch (err) {
            evolutionErrorResponse(
              res,
              err,
              "Error configuring WhatsApp message webhook",
            );
            return;
          }
          await saveWhatsAppProviderStatus(connection, "connected");
          if (phoneDigits) {
            await stampSupersededWhatsAppConnectionUnlinks({
              phoneDigits,
              exceptWorkspaceId: workspaceId,
            });
          }
          res.json({ state: "connected" });
          return;
        }

        if (state === "disconnected") {
          await saveWhatsAppProviderStatus(connection, "disconnected");
        } else if (state === "connecting" && connection.status === "connected") {
          await saveWhatsAppProviderStatus(connection, "connecting");
        }
        res.json({ state });
      };

      if (!phoneDigits) {
        await verifyAndAdvance();
        return;
      }
      await withWhatsAppPhoneLock(phoneDigits, verifyAndAdvance);
    } catch (err) {
      if (connection?.status === "failed") {
        res.json({ state: "failed" });
        return;
      }
      evolutionErrorResponse(res, err, "Error checking WhatsApp connection");
    }
  },
);

router.get(
  "/social/whatsapp/group-selections",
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
        res.status(404).json({ error: "حساب واتساب المرتبط غير موجود." });
        return;
      }

      const selections = await db
        .select({
          groupJid: menaWhatsAppGroupSelections.groupJid,
          groupId: menaWhatsAppGroups.id,
          kind: menaWhatsAppGroups.kind,
          name: menaWhatsAppGroupSelections.groupName,
          selected: menaWhatsAppGroupSelections.selected,
          productAutoExtract: menaWhatsAppGroupSelections.productAutoExtract,
          linkAutomation: menaWhatsAppGroupSelections.linkAutomation,
          verifiedAt: menaWhatsAppGroupSelections.verifiedAt,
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
            eq(
              menaWhatsAppGroupSelections.instanceName,
              connection.instanceName,
            ),
            eq(menaWhatsAppGroupSelections.selected, true),
            eq(menaWhatsAppGroups.kind, "announcement"),
          ),
        );
      res.json({
        groups: selections.map((group) => ({
          groupJid: group.groupJid,
          groupId: group.groupId,
          kind: group.kind,
          name: group.name,
          selected: group.selected,
          productAutoExtract: group.productAutoExtract,
          linkAutomation: group.linkAutomation,
          verifiedAt: group.verifiedAt.toISOString(),
        })),
      });
    } catch (error) {
      logger.error({ error }, "Error fetching saved WhatsApp groups");
      res.status(500).json({ error: "تعذر تحميل المجموعات المحفوظة." });
    }
  },
);

router.put(
  "/social/whatsapp/group-selections",
  requireWorkspace,
  requireWorkspaceOwner,
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    const workspaceId = requestWorkspaceId(req);
    if (!ownerId) return;

    const groupJids: unknown = req.body?.groupJids;
    if (
      !Array.isArray(groupJids) ||
      groupJids.some(
        (groupJid) =>
          typeof groupJid !== "string" ||
          !/^[0-9]+(?:-[0-9]+)?@g\.us$/.test(groupJid),
      ) ||
      new Set(groupJids).size !== groupJids.length
    ) {
      res.status(400).json({ error: "قائمة المجموعات المحددة غير صالحة." });
      return;
    }
    const autoJids: unknown = req.body?.productAutoExtractGroupJids;
    if (
      autoJids !== undefined &&
      (!Array.isArray(autoJids) ||
        autoJids.some(
          (jid) => typeof jid !== "string" || !groupJids.includes(jid),
        ) ||
        new Set(autoJids).size !== autoJids.length)
    ) {
      res.status(400).json({ error: "إعداد التحليل التلقائي غير صالح." });
      return;
    }
    if (groupJids.length > MAX_WHATSAPP_GROUP_SELECTIONS) {
      res.status(400).json({
        error: "الحد الأقصى لاختيار مجموعات واتساب هو 500 مجموعة.",
      });
      return;
    }

    try {
      const connection = await connectedWhatsAppForWorkspace(workspaceId);
      const requestedJids = groupJids as string[];
      const selectedFromDirectory = requestedJids.length
        ? await db
            .select({
              groupId: menaWhatsAppGroups.id,
              groupJid: menaWhatsAppGroupJids.groupJid,
              kind: menaWhatsAppGroups.kind,
              name: menaWhatsAppGroups.name,
            })
            .from(menaWhatsAppGroupJids)
            .innerJoin(
              menaWhatsAppGroups,
              and(
                eq(menaWhatsAppGroups.id, menaWhatsAppGroupJids.groupId),
                eq(menaWhatsAppGroups.workspaceId, workspaceId),
                eq(menaWhatsAppGroups.instanceName, connection.instanceName),
              ),
            )
            .where(
              and(
                eq(menaWhatsAppGroupJids.workspaceId, workspaceId),
                eq(menaWhatsAppGroupJids.instanceName, connection.instanceName),
                inArray(menaWhatsAppGroupJids.groupJid, requestedJids),
                eq(menaWhatsAppGroupJids.kind, "announcement"),
                eq(menaWhatsAppGroups.kind, "announcement"),
              ),
            )
        : [];
      if (selectedFromDirectory.length !== requestedJids.length) {
        res.status(422).json({
          error:
            "تتضمن القائمة مجموعة إعلانات غير معروفة لهذا الحساب. حدّث القائمة ثم حاول مجدداً.",
        });
        return;
      }
      const groupByJid = new Map(
        selectedFromDirectory.map((group) => [group.groupJid, group]),
      );
      const selectedInRequestOrder = requestedJids.map((groupJid) =>
        groupByJid.get(groupJid)!,
      );

      const verifiedAt = new Date();
      const autoByJid = await saveWhatsAppGroupSelections({
        workspaceId,
        instanceName: connection.instanceName,
        ownerId: connection.ownerId,
        groups: selectedInRequestOrder,
        autoJids: Array.isArray(autoJids) ? (autoJids as string[]) : undefined,
        verifiedAt,
      });

      res.json({
        groups: selectedInRequestOrder.map((group) => ({
          groupJid: group.groupJid,
          groupId: group.groupId,
          kind: group.kind,
          name: group.name,
          selected: true,
          productAutoExtract: autoByJid.get(group.groupJid) ?? false,
          verifiedAt: verifiedAt.toISOString(),
        })),
      });
    } catch (error) {
      if (error instanceof EvolutionApiError) {
        evolutionErrorResponse(res, error, "Error saving WhatsApp groups");
        return;
      }
      logger.error({ error }, "Error saving WhatsApp groups");
      res.status(500).json({ error: "تعذر حفظ مجموعات واتساب المحددة." });
    }
  },
);

router.delete(
  "/social/whatsapp",
  requireWorkspace,
  requireWorkspaceOwner,
  async (req, res) => {
  const ownerId = requestOwnerId(req);
  const workspaceId = requestWorkspaceId(req);
  const cancelPairing = queryString(req.query.cancelPairing) === "true";
  if (!ownerId) {
    res.status(401).json({ error: "سجّل الدخول أولاً." });
    return;
  }
  try {
    const [initialConnection] = await db
      .select({
        phoneNumber: menaWhatsAppConnections.phoneNumber,
      })
      .from(menaWhatsAppConnections)
      .where(eq(menaWhatsAppConnections.workspaceId, workspaceId))
      .limit(1);
    if (!initialConnection) {
      res.json({
        disconnected: true,
        alreadyDisconnected: true,
        evolutionInstanceDeleted: false,
      });
      return;
    }
    const lockPhoneDigits = normalizeWhatsAppPhoneDigits(
      initialConnection.phoneNumber,
    );

    // Acquire the same phone -> workspace advisory locks as POST /connect so a
    // concurrent shared-instance join cannot race with checking
    // `otherActiveConnections` and deleting the Evolution instance.
    await withWhatsAppPhoneAndWorkspaceLocks(
      lockPhoneDigits,
      workspaceId,
      async () => {
        const [connection] = await db
          .select()
          .from(menaWhatsAppConnections)
          .where(eq(menaWhatsAppConnections.workspaceId, workspaceId))
          .limit(1);
        if (!connection) {
          res.json({
            disconnected: true,
            alreadyDisconnected: true,
            evolutionInstanceDeleted: false,
          });
          return;
        }
        if (
          normalizeWhatsAppPhoneDigits(connection.phoneNumber) !==
          lockPhoneDigits
        ) {
          res.status(409).json({
            error: "تغير اتصال واتساب أثناء الفصل. حدّث الصفحة للتحقق من حالته.",
          });
          return;
        }
        if (cancelPairing && connection.status !== "connecting") {
          res.json({ disconnected: false, evolutionInstanceDeleted: false });
          return;
        }
        if (
          connection.unlinkedAt &&
          !isActiveWhatsAppConnectionStatus(connection.status)
        ) {
          // Already unlinked: an instance under this name is no longer ours.
          res.json({
            disconnected: true,
            alreadyDisconnected: true,
            evolutionInstanceDeleted: false,
          });
          return;
        }

        // Shared-instance model: before deleting the Evolution instance, check
        // whether any *other* workspace still holds an active claim on it.  If so,
        // we only disconnect this workspace's row and leave the instance alive.
        const otherActiveConnections = await db
          .select({ workspaceId: menaWhatsAppConnections.workspaceId })
          .from(menaWhatsAppConnections)
          .where(
            and(
              eq(menaWhatsAppConnections.instanceName, connection.instanceName),
              inArray(menaWhatsAppConnections.status, [
                ...ACTIVE_WHATSAPP_CONNECTION_STATUSES,
              ]),
            ),
          );
        const instanceSharedWithOthers = otherActiveConnections.some(
          (row) => row.workspaceId !== workspaceId,
        );

        if (cancelPairing) {
          let providerState: string | null = null;
          clearConnectionStateCache();
          try {
            providerState = await evolutionConnectionState(
              connection.instanceName,
            );
          } catch (error) {
            // Unknown state: the merchant asked to stop, so stop. A session
            // that did link is removed with the instance below or later.
            if (!(error instanceof EvolutionApiError)) throw error;
          }
          if (providerState === "open") {
            await db
              .update(menaWhatsAppConnections)
              .set({ status: "connected", unlinkedAt: null })
              .where(
                and(
                  eq(menaWhatsAppConnections.workspaceId, workspaceId),
                  eq(
                    menaWhatsAppConnections.instanceName,
                    connection.instanceName,
                  ),
                ),
              );
            res.json({ disconnected: false, evolutionInstanceDeleted: false });
            return;
          }
        }

        // The merchant's decision does not wait for the provider: this workspace
        // stops using the number now, and `finishPendingWhatsAppUnlinks` removes
        // a session the provider could not delete.
        let evolutionInstanceDeleted = false;
        let providerUnlinkPending = false;
        if (!instanceSharedWithOthers) {
          // This is the last active workspace on the instance — safe to delete it
          // from Evolution, which unlinks the WhatsApp session.
          try {
            await evolutionRequest(
              `instance/delete/${encodeURIComponent(connection.instanceName)}`,
              { method: "DELETE" },
            );
            evolutionInstanceDeleted = true;
          } catch (err) {
            if (!(err instanceof EvolutionApiError)) throw err;
            if (err.statusCode !== 404) {
              providerUnlinkPending = true;
              logger.warn(
                {
                  workspaceId,
                  instanceName: connection.instanceName,
                  statusCode: err.statusCode,
                  code: err.message,
                },
                "Evolution did not delete the WhatsApp instance; unlinking locally",
              );
            }
          }
        }
        clearConnectionStateCache();

        if (cancelPairing) {
          const [cancelled] = await db
            .update(menaWhatsAppConnections)
            .set({ status: "failed", unlinkedAt: new Date() })
            .where(
              and(
                eq(menaWhatsAppConnections.workspaceId, workspaceId),
                eq(
                  menaWhatsAppConnections.instanceName,
                  connection.instanceName,
                ),
                eq(menaWhatsAppConnections.status, "connecting"),
              ),
            )
            .returning({ instanceName: menaWhatsAppConnections.instanceName });
          if (!cancelled) {
            res.status(409).json({
              error: "تغيرت حالة الربط أثناء الإلغاء. حدّث الصفحة للتحقق منها.",
            });
            return;
          }
          res.json({
            disconnected: true,
            evolutionInstanceDeleted,
            providerUnlinkPending,
          });
          return;
        }

        const [disconnected] = await db
          .update(menaWhatsAppConnections)
          .set({
            status: "disconnected",
            // Written with the status: this mark is what stops a later read
            // from reviving the row while the number is linked elsewhere.
            unlinkedAt: new Date(),
            autoSyncEnabled: false,
            autoReplyEnabled: false,
          })
          .where(
            and(
              eq(menaWhatsAppConnections.workspaceId, workspaceId),
              eq(menaWhatsAppConnections.instanceName, connection.instanceName),
            ),
          )
          .returning({ instanceName: menaWhatsAppConnections.instanceName });
        if (!disconnected) {
          const [latest] = await db
            .select({ instanceName: menaWhatsAppConnections.instanceName })
            .from(menaWhatsAppConnections)
            .where(eq(menaWhatsAppConnections.workspaceId, workspaceId))
            .limit(1);
          if (!latest) {
            res.json({
              disconnected: true,
              alreadyDisconnected: true,
              evolutionInstanceDeleted,
            });
            return;
          }
          res.status(409).json({
            error: "تغير اتصال واتساب أثناء الفصل. حدّث الصفحة للتحقق من حالته.",
          });
          return;
        }

        res.json({
          disconnected: true,
          evolutionInstanceDeleted,
          providerUnlinkPending,
        });
      },
    );
  } catch (err) {
    evolutionErrorResponse(res, err, "Error disconnecting WhatsApp");
  }
});

export default router;

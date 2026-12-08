import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import {
  db,
  menaMetaConnections,
  menaMetaInboxItems,
  menaOrderDeliveryEvents,
  menaOrderEvents,
  menaOrders,
  menaWhatsAppDirectMessages,
} from "@workspace/db";
import {
  BUYER_NOTIFY_MAX_ATTEMPTS,
  formatBuyerOrderProgressMessage,
  shouldNotifyBuyerForDeliveryEvent,
  shouldNotifyBuyerForOrderEvent,
  type BuyerProgressKind,
} from "./order-buyer-notifications-policy.ts";
import { orderConfirmationRetryDelayMs } from "./order-confirmation-policy.ts";
import { logger } from "./logger.ts";
import {
  metaPageAccessToken,
  sendMetaInboxReply,
} from "./meta-inbox-graph.ts";
import { sendWhatsAppAutoReply } from "./whatsapp-auto-reply.ts";
import {
  decryptWhatsAppDirectMessageValue,
  outboundWhatsAppDirectMessageValues,
} from "./whatsapp-direct-messages.ts";
import {
  isWhatsAppCustomerOptedOut,
  withWhatsAppAutomationConsent,
} from "./whatsapp-opt-out.ts";
import { whatsAppOptOutLock, whatsAppOptOutStore } from "./whatsapp-opt-out-store.ts";

type PendingNotification = {
  table: "order" | "delivery";
  eventId: string;
  workspaceId: string;
  orderId: string;
  kind: BuyerProgressKind;
  attempts: number;
};

const META_WINDOW_MS = 24 * 60 * 60 * 1000;
const NOTIFY_LEASE_MS = 90_000;

async function recoverStaleNotifications(): Promise<void> {
  const now = new Date();
  for (const table of [menaOrderEvents, menaOrderDeliveryEvents]) {
    // During a rolling deploy the old worker marks buyerNotifiedAt without
    // updating the new status. Treat those claims as ambiguous, never resend.
    await db.update(table).set({ buyerNotifyStatus: "unknown" })
      .where(and(eq(table.buyerNotifyStatus, "pending"), isNotNull(table.buyerNotifiedAt)));
    // A crash before sending can be retried. Once sending began, delivery is
    // ambiguous and must be reconciled manually rather than duplicated.
    await db.update(table).set({
      buyerNotifyStatus: "unknown", buyerNotifyLeaseExpiresAt: null,
    }).where(and(eq(table.buyerNotifyStatus, "sending"), lt(table.buyerNotifyLeaseExpiresAt, now)));
    await db.update(table).set({
      buyerNotifyStatus: "failed", buyerNotifyLeaseExpiresAt: null,
    }).where(and(eq(table.buyerNotifyStatus, "processing"), lt(table.buyerNotifyLeaseExpiresAt, now),
      sql`${table.buyerNotifyAttempts} >= ${BUYER_NOTIFY_MAX_ATTEMPTS}`));
    await db.update(table).set({
      buyerNotifyStatus: "pending", buyerNotifyLeaseExpiresAt: null, buyerNotifiedAt: null,
    }).where(and(eq(table.buyerNotifyStatus, "processing"), lt(table.buyerNotifyLeaseExpiresAt, now),
      sql`${table.buyerNotifyAttempts} < ${BUYER_NOTIFY_MAX_ATTEMPTS}`));
  }
}

async function beginNotificationSend(item: PendingNotification): Promise<boolean> {
  const table = item.table === "order" ? menaOrderEvents : menaOrderDeliveryEvents;
  const [row] = await db.update(table).set({
    buyerNotifyStatus: "sending",
    buyerNotifyLeaseExpiresAt: new Date(Date.now() + NOTIFY_LEASE_MS),
  }).where(and(
    eq(table.id, item.eventId), eq(table.workspaceId, item.workspaceId),
    eq(table.buyerNotifyStatus, "processing"), eq(table.buyerNotifyAttempts, item.attempts),
    gt(table.buyerNotifyLeaseExpiresAt, new Date()),
  )).returning({ id: table.id });
  return Boolean(row);
}

async function settleNotification(item: PendingNotification, outcome: "sent" | "skip" | "unknown" | "retry"): Promise<void> {
  const table = item.table === "order" ? menaOrderEvents : menaOrderDeliveryEvents;
  const retry = outcome === "retry" && item.attempts < BUYER_NOTIFY_MAX_ATTEMPTS;
  await db.update(table).set({
    buyerNotifyStatus: retry ? "pending" : outcome === "retry" ? "failed" : outcome === "skip" ? "skipped" : outcome,
    buyerNotifyLeaseExpiresAt: null,
    // Keep the legacy claim marker for terminal outcomes so an older worker
    // cannot send the same event during a rolling deployment.
    ...(outcome === "sent" ? { buyerNotifiedAt: new Date() } : retry ? { buyerNotifiedAt: null } : {}),
    buyerNotifyNextAttemptAt: retry ? new Date(Date.now() + orderConfirmationRetryDelayMs(item.attempts)) : null,
  }).where(and(eq(table.id, item.eventId), eq(table.workspaceId, item.workspaceId),
    eq(table.buyerNotifyAttempts, item.attempts),
    gt(table.buyerNotifyLeaseExpiresAt, new Date()),
    inArray(table.buyerNotifyStatus, ["processing", "sending"])));
}

async function claimPendingNotifications(limit = 10): Promise<PendingNotification[]> {
  await recoverStaleNotifications();
  const orderCandidates = await db
    .select({
      id: menaOrderEvents.id,
      workspaceId: menaOrderEvents.workspaceId,
      orderId: menaOrderEvents.orderId,
      attempts: menaOrderEvents.buyerNotifyAttempts,
    })
    .from(menaOrderEvents)
    .where(
      and(
        eq(menaOrderEvents.toStatus, "shipped"),
        eq(menaOrderEvents.buyerNotifyStatus, "pending"),
        isNull(menaOrderEvents.buyerNotifiedAt),
        lt(menaOrderEvents.buyerNotifyAttempts, BUYER_NOTIFY_MAX_ATTEMPTS),
        sql`coalesce(${menaOrderEvents.buyerNotifyNextAttemptAt}, ${menaOrderEvents.createdAt}) <= now()`,
      ),
    )
    .orderBy(asc(sql`coalesce(${menaOrderEvents.buyerNotifyNextAttemptAt}, ${menaOrderEvents.createdAt})`))
    .limit(limit);

  const deliveryCandidates = await db
    .select({
      id: menaOrderDeliveryEvents.id,
      workspaceId: menaOrderDeliveryEvents.workspaceId,
      orderId: menaOrderDeliveryEvents.orderId,
      toStatus: menaOrderDeliveryEvents.toStatus,
      attempts: menaOrderDeliveryEvents.buyerNotifyAttempts,
    })
    .from(menaOrderDeliveryEvents)
    .where(
      and(
        inArray(menaOrderDeliveryEvents.toStatus, ["delivered", "returned"]),
        eq(menaOrderDeliveryEvents.buyerNotifyStatus, "pending"),
        isNull(menaOrderDeliveryEvents.buyerNotifiedAt),
        lt(menaOrderDeliveryEvents.buyerNotifyAttempts, BUYER_NOTIFY_MAX_ATTEMPTS),
        sql`coalesce(${menaOrderDeliveryEvents.buyerNotifyNextAttemptAt}, ${menaOrderDeliveryEvents.createdAt}) <= now()`,
      ),
    )
    .orderBy(asc(sql`coalesce(${menaOrderDeliveryEvents.buyerNotifyNextAttemptAt}, ${menaOrderDeliveryEvents.createdAt})`))
    .limit(limit);

  const merged: PendingNotification[] = [
    ...orderCandidates.map((row) => ({
      table: "order" as const,
      eventId: row.id,
      workspaceId: row.workspaceId,
      orderId: row.orderId,
      kind: "shipped" as const,
      attempts: row.attempts,
    })),
    ...deliveryCandidates
      .filter((row) => shouldNotifyBuyerForDeliveryEvent(row.toStatus))
      .map((row) => ({
        table: "delivery" as const,
        eventId: row.id,
        workspaceId: row.workspaceId,
        orderId: row.orderId,
        kind: row.toStatus as "delivered" | "returned",
        attempts: row.attempts,
      })),
  ].slice(0, limit);

  const claimed: PendingNotification[] = [];
  for (const item of merged) {
    // Atomic compare-and-set: replicas cannot both claim the same attempt.
    if (item.table === "order") {
      const [row] = await db
        .update(menaOrderEvents)
        .set({
          buyerNotifyStatus: "processing",
          // The old worker uses buyerNotifiedAt as its claim lock. Both old
          // and new workers atomically compare-and-set this same marker.
          buyerNotifiedAt: new Date(),
          buyerNotifyLeaseExpiresAt: new Date(Date.now() + NOTIFY_LEASE_MS),
          buyerNotifyNextAttemptAt: null,
          buyerNotifyAttempts: sql`${menaOrderEvents.buyerNotifyAttempts} + 1`,
        })
        .where(
          and(
            eq(menaOrderEvents.id, item.eventId),
            eq(menaOrderEvents.buyerNotifyStatus, "pending"),
            isNull(menaOrderEvents.buyerNotifiedAt),
            eq(menaOrderEvents.buyerNotifyAttempts, item.attempts),
          ),
        )
        .returning({ attempts: menaOrderEvents.buyerNotifyAttempts });
      if (row) claimed.push({ ...item, attempts: row.attempts });
    } else {
      const [row] = await db
        .update(menaOrderDeliveryEvents)
        .set({
          buyerNotifyStatus: "processing",
          // The old worker uses buyerNotifiedAt as its claim lock. Both old
          // and new workers atomically compare-and-set this same marker.
          buyerNotifiedAt: new Date(),
          buyerNotifyLeaseExpiresAt: new Date(Date.now() + NOTIFY_LEASE_MS),
          buyerNotifyNextAttemptAt: null,
          buyerNotifyAttempts: sql`${menaOrderDeliveryEvents.buyerNotifyAttempts} + 1`,
        })
        .where(
          and(
            eq(menaOrderDeliveryEvents.id, item.eventId),
            eq(menaOrderDeliveryEvents.buyerNotifyStatus, "pending"),
            isNull(menaOrderDeliveryEvents.buyerNotifiedAt),
            eq(menaOrderDeliveryEvents.buyerNotifyAttempts, item.attempts),
          ),
        )
        .returning({ attempts: menaOrderDeliveryEvents.buyerNotifyAttempts });
      if (row) claimed.push({ ...item, attempts: row.attempts });
    }
  }
  return claimed;
}

type ProgressOrder = typeof menaOrders.$inferSelect;

async function sendWhatsAppProgress(
  order: ProgressOrder,
  text: string,
  item: PendingNotification,
): Promise<"sent" | "skip" | "unknown" | "retry"> {
  if (!order.sourceWhatsAppInstanceName || !order.sourceConversationId) {
    return "skip";
  }
  const instanceName = order.sourceWhatsAppInstanceName;
  const customerId = order.sourceConversationId;
  let outcome: "sent" | "skip" | "unknown" | "retry" = "skip";
  await withWhatsAppAutomationConsent({
    store: whatsAppOptOutStore,
    lock: whatsAppOptOutLock,
    workspaceId: order.workspaceId,
    customerId,
    run: async () => {
      if (
        await isWhatsAppCustomerOptedOut({
          store: whatsAppOptOutStore,
          workspaceId: order.workspaceId,
          customerId,
        })
      ) {
        outcome = "skip";
        return;
      }
      const [sourceMessage] = await db
        .select({
          encryptedRemoteJid: menaWhatsAppDirectMessages.encryptedRemoteJid,
        })
        .from(menaWhatsAppDirectMessages)
        .where(
          and(
            eq(menaWhatsAppDirectMessages.workspaceId, order.workspaceId),
            eq(menaWhatsAppDirectMessages.instanceName, instanceName),
            eq(menaWhatsAppDirectMessages.remoteJidHash, customerId),
            gt(menaWhatsAppDirectMessages.expiresAt, new Date()),
          ),
        )
        .orderBy(desc(menaWhatsAppDirectMessages.messageTimestamp))
        .limit(1);
      if (!sourceMessage) {
        outcome = "skip";
        return;
      }
      const remoteJid = decryptWhatsAppDirectMessageValue(
        sourceMessage.encryptedRemoteJid,
      );
      if (!(await beginNotificationSend(item))) return;
      try {
        const replyMessageId = await sendWhatsAppAutoReply(
          instanceName,
          remoteJid,
          text,
        );
        await db
          .insert(menaWhatsAppDirectMessages)
          .values(
            outboundWhatsAppDirectMessageValues({
              ownerId: order.ownerId,
              workspaceId: order.workspaceId,
              instanceName,
              remoteJid,
              text,
              status: "sent",
              messageTimestamp: new Date(),
              providerMessageId: replyMessageId,
            }),
          )
          .onConflictDoNothing();
        outcome = "sent";
      } catch (error) {
        logger.warn({ err: error, eventId: item.eventId }, "WhatsApp buyer notification outcome unknown");
        outcome = "unknown";
      }
    },
  });
  return outcome;
}

async function sendMetaProgress(
  order: ProgressOrder,
  text: string,
  item: PendingNotification,
): Promise<"sent" | "skip" | "unknown" | "retry"> {
  if (
    (order.sourcePlatform !== "facebook" && order.sourcePlatform !== "instagram") ||
    !order.sourceMetaInboxItemId ||
    !order.sourceConversationId
  ) {
    return "skip";
  }
  const [[connection], [source], [latestInbound]] = await Promise.all([
    db
      .select()
      .from(menaMetaConnections)
      .where(eq(menaMetaConnections.workspaceId, order.workspaceId))
      .limit(1),
    db
      .select()
      .from(menaMetaInboxItems)
      .where(
        and(
          eq(menaMetaInboxItems.id, order.sourceMetaInboxItemId),
          eq(menaMetaInboxItems.workspaceId, order.workspaceId),
        ),
      )
      .limit(1),
    db
      .select({ occurredAt: menaMetaInboxItems.occurredAt })
      .from(menaMetaInboxItems)
      .where(
        and(
          eq(menaMetaInboxItems.workspaceId, order.workspaceId),
          eq(menaMetaInboxItems.platform, order.sourcePlatform),
          eq(menaMetaInboxItems.conversationId, order.sourceConversationId),
          eq(menaMetaInboxItems.kind, "message"),
        ),
      )
      .orderBy(desc(menaMetaInboxItems.occurredAt))
      .limit(1),
  ]);
  // Outside Meta's 24-hour messaging window a shipping/delivery update cannot
  // be delivered as a standard message; skip permanently rather than spin.
  const windowAnchor =
    latestInbound?.occurredAt ?? source?.occurredAt ?? null;
  if (!windowAnchor || Date.now() - windowAnchor.getTime() > META_WINDOW_MS) {
    return "skip";
  }
  const requiredPermission =
    order.sourcePlatform === "facebook"
      ? "pages_messaging"
      : "instagram_manage_messages";
  if (
    !source ||
    !connection?.authorizationVerifiedAt ||
    !connection.grantedPermissions.includes(requiredPermission) ||
    (connection.accessTokenExpiresAt !== null &&
      connection.accessTokenExpiresAt <= new Date())
  ) {
    return "skip";
  }
  try {
    const token = await metaPageAccessToken(connection.encryptedPageAccessToken);
    if (token.rotatedCiphertext) {
      await db
        .update(menaMetaConnections)
        .set({ encryptedPageAccessToken: token.rotatedCiphertext })
        .where(
          and(
            eq(menaMetaConnections.workspaceId, order.workspaceId),
            eq(
              menaMetaConnections.encryptedPageAccessToken,
              connection.encryptedPageAccessToken,
            ),
          ),
        );
    }
    if (!(await beginNotificationSend(item))) return "skip";
    await sendMetaInboxReply({
      platform: order.sourcePlatform,
      kind: "message",
      pageId: connection.pageId,
      instagramUserId: connection.instagramUserId,
      recipientId: source.conversationId,
      externalId: source.externalId,
      accessToken: token.accessToken,
      text,
    });
    return "sent";
  } catch (error) {
    // If the provider was called, delivery may have succeeded despite timeout.
    // Pre-send faults are retried by the caller, but a sending row is unknown.
    const [state] = await db.select({ status: (item.table === "order" ? menaOrderEvents : menaOrderDeliveryEvents).buyerNotifyStatus })
      .from(item.table === "order" ? menaOrderEvents : menaOrderDeliveryEvents)
      .where(eq((item.table === "order" ? menaOrderEvents : menaOrderDeliveryEvents).id, item.eventId)).limit(1);
    logger.warn({ err: error, eventId: item.eventId }, "Meta buyer notification failed");
    return state?.status === "sending" ? "unknown" : "retry";
  }
}

/**
 * Sends buyer updates for shipped / delivered / returned orders out of the
 * order event log. Manual orders (no platform source) and opted-out buyers are
 * marked skipped without sending. Pre-send failures may retry under a lease;
 * ambiguous sends remain unknown to avoid duplicate customer messages.
 */
export async function processOrderBuyerNotifications(): Promise<number> {
  const pending = await claimPendingNotifications();
  let sent = 0;
  for (const item of pending) {
    const [order] = await db
      .select()
      .from(menaOrders)
      .where(
        and(
          eq(menaOrders.id, item.orderId),
          eq(menaOrders.workspaceId, item.workspaceId),
        ),
      )
      .limit(1);
    if (!order || !order.sourcePlatform) {
      await settleNotification(item, "skip");
      continue;
    }

    // A shipped notification is meaningless if the order was already cancelled
    // or returned before the worker got to it.
    if (item.kind === "shipped" && order.status === "cancelled") {
      await settleNotification(item, "skip");
      continue;
    }

    const text = formatBuyerOrderProgressMessage({
      kind: item.kind,
      orderNumber: order.orderNumber,
      trackingNumber: order.trackingNumber,
      deliveryProvider: order.deliveryProvider,
    });
    try {
      const outcome = order.sourcePlatform === "whatsapp"
        ? await sendWhatsAppProgress(order, text, item)
        : await sendMetaProgress(order, text, item);
      await settleNotification(item, outcome);
      if (outcome === "sent") sent += 1;
    } catch (error) {
      // Unhandled pre-send errors leave processing under its lease; the next
      // recovery sweep retries it. A sending lease is instead marked unknown.
      logger.error({ err: error, eventId: item.eventId }, "Buyer notification interrupted");
    }
  }
  if (sent > 0) {
    logger.info({ sent, claimed: pending.length }, "Order buyer progress notifications sent");
  }
  return sent;
}

export { shouldNotifyBuyerForOrderEvent };

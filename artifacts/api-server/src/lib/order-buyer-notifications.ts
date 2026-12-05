import { and, asc, desc, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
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
import {
  isMetaPermissionSendError,
  isTransientMetaSendError,
  isTransientWhatsAppSendError,
  orderConfirmationRetryDelayMs,
} from "./order-confirmation-policy.ts";
import { logger } from "./logger.ts";
import {
  MetaInboxGraphError,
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

async function claimPendingNotifications(limit = 10): Promise<PendingNotification[]> {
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
    // Single-statement atomic claim: replicas racing on the same event cannot
    // both win because `buyer_notified_at IS NULL` is checked in the UPDATE.
    if (item.table === "order") {
      const [row] = await db
        .update(menaOrderEvents)
        .set({
          buyerNotifiedAt: new Date(),
          buyerNotifyNextAttemptAt: null,
          buyerNotifyAttempts: sql`${menaOrderEvents.buyerNotifyAttempts} + 1`,
        })
        .where(
          and(
            eq(menaOrderEvents.id, item.eventId),
            isNull(menaOrderEvents.buyerNotifiedAt),
          ),
        )
        .returning({ attempts: menaOrderEvents.buyerNotifyAttempts });
      if (row) claimed.push({ ...item, attempts: row.attempts });
    } else {
      const [row] = await db
        .update(menaOrderDeliveryEvents)
        .set({
          buyerNotifiedAt: new Date(),
          buyerNotifyNextAttemptAt: null,
          buyerNotifyAttempts: sql`${menaOrderDeliveryEvents.buyerNotifyAttempts} + 1`,
        })
        .where(
          and(
            eq(menaOrderDeliveryEvents.id, item.eventId),
            isNull(menaOrderDeliveryEvents.buyerNotifiedAt),
          ),
        )
        .returning({ attempts: menaOrderDeliveryEvents.buyerNotifyAttempts });
      if (row) claimed.push({ ...item, attempts: row.attempts });
    }
  }
  return claimed;
}

async function releaseClaimForRetry(item: PendingNotification): Promise<void> {
  if (item.attempts >= BUYER_NOTIFY_MAX_ATTEMPTS) return;
  const nextDue = new Date(Date.now() + orderConfirmationRetryDelayMs(item.attempts));
  if (item.table === "order") {
    await db
      .update(menaOrderEvents)
      .set({ buyerNotifiedAt: null, buyerNotifyNextAttemptAt: nextDue })
      .where(eq(menaOrderEvents.id, item.eventId));
  } else {
    await db
      .update(menaOrderDeliveryEvents)
      .set({ buyerNotifiedAt: null, buyerNotifyNextAttemptAt: nextDue })
      .where(eq(menaOrderDeliveryEvents.id, item.eventId));
  }
}

type ProgressOrder = typeof menaOrders.$inferSelect;

async function sendWhatsAppProgress(
  order: ProgressOrder,
  text: string,
): Promise<"sent" | "skip" | "retry"> {
  if (!order.sourceWhatsAppInstanceName || !order.sourceConversationId) {
    return "skip";
  }
  const instanceName = order.sourceWhatsAppInstanceName;
  const customerId = order.sourceConversationId;
  let outcome: "sent" | "skip" | "retry" = "skip";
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
        outcome = isTransientWhatsAppSendError(error) ? "retry" : "skip";
      }
    },
  });
  return outcome;
}

async function sendMetaProgress(
  order: ProgressOrder,
  text: string,
): Promise<"sent" | "skip" | "retry"> {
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
    if (
      error instanceof MetaInboxGraphError &&
      !isMetaPermissionSendError(error) &&
      isTransientMetaSendError(error)
    ) {
      return "retry";
    }
    return "skip";
  }
}

/**
 * Sends buyer updates for shipped / delivered / returned orders out of the
 * order event log. Manual orders (no platform source) and opted-out buyers are
 * marked done without sending; transient provider failures requeue with backoff.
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
    if (!order || !order.sourcePlatform) continue;

    // A shipped notification is meaningless if the order was already cancelled
    // or returned before the worker got to it.
    if (item.kind === "shipped" && order.status === "cancelled") continue;

    const text = formatBuyerOrderProgressMessage({
      kind: item.kind,
      orderNumber: order.orderNumber,
      trackingNumber: order.trackingNumber,
      deliveryProvider: order.deliveryProvider,
    });
    const outcome =
      order.sourcePlatform === "whatsapp"
        ? await sendWhatsAppProgress(order, text)
        : await sendMetaProgress(order, text);
    if (outcome === "retry") {
      await releaseClaimForRetry(item);
      continue;
    }
    if (outcome === "sent") sent += 1;
  }
  if (sent > 0) {
    logger.info({ sent, claimed: pending.length }, "Order buyer progress notifications sent");
  }
  return sent;
}

export { shouldNotifyBuyerForOrderEvent };

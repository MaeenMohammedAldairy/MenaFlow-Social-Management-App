import { asc, desc, eq } from "drizzle-orm";
import { runWithConcurrency } from "./concurrency.ts";
import {
  db,
  menaContentSettings,
  menaMetaConnections,
  menaMetaInboxItems,
  menaMetaOrderIntakes,
  menaOrderDeliveryEvents,
  menaOrderEvents,
  menaOrderItems,
  menaOrders,
  menaPostActivityEvents,
  menaPostMetricSnapshots,
  menaPostPublications,
  menaWhatsAppConnections,
  menaWhatsAppDirectMessages,
  menaWhatsAppGroups,
  menaWhatsAppMessageMedia,
  menaWhatsAppMessages,
  menaWhatsAppOrderIntakes,
  posts,
  productPosts,
  products,
  workspaceDeletionRequests,
  workspaceMembers,
  workspaceSubscriptionUsage,
  workspaceSubscriptions,
  workspaces,
} from "@workspace/db";

/**
 * Builds the merchant's data export (§3.4: `GET /workspaces/current/export`).
 *
 * Content tables are exported whole; anything credential-bearing or purely
 * internal is either masked or left out on purpose:
 * - Meta connections export identity metadata only — the encrypted page
 *   access token never leaves the database.
 * - OAuth states, webhook subscription bookkeeping, push outbox, sync
 *   cursors and auto-reply event logs are internal machinery, not merchant
 *   data, and are omitted.
 *
 * The shape is intentionally loose in the contract (`WorkspaceExport`) so
 * sections can grow without regenerating typed clients.
 */
export const WORKSPACE_EXPORT_QUERY_CONCURRENCY = 4;

export async function buildWorkspaceExport(
  workspaceId: string,
  concurrency: number = WORKSPACE_EXPORT_QUERY_CONCURRENCY,
) {
  const [workspace] = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      businessType: workspaces.businessType,
      country: workspaces.country,
      timezone: workspaces.timezone,
      createdAt: workspaces.createdAt,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!workspace) return null;

  const [
    members,
    subscription,
    subscriptionUsage,
    contentSettings,
    workspacePosts,
    postActivityEvents,
    postPublications,
    postMetricSnapshots,
    workspaceProducts,
    workspaceProductPosts,
    orders,
    orderItems,
    orderEvents,
    orderDeliveryEvents,
    metaOrderIntakes,
    whatsappOrderIntakes,
    metaInboxItems,
    metaConnections,
    whatsappConnections,
    whatsappGroups,
    whatsappMessages,
    whatsappMessageMedia,
    whatsappDirectMessages,
    deletionRequests,
  ] = await runWithConcurrency(
    [
      () =>
        db
          .select({
            userId: workspaceMembers.userId,
            role: workspaceMembers.role,
            createdAt: workspaceMembers.createdAt,
          })
          .from(workspaceMembers)
          .where(eq(workspaceMembers.workspaceId, workspaceId)),
      () =>
        db
          .select()
          .from(workspaceSubscriptions)
          .where(eq(workspaceSubscriptions.workspaceId, workspaceId))
          .limit(1),
      () =>
        db
          .select()
          .from(workspaceSubscriptionUsage)
          .where(eq(workspaceSubscriptionUsage.workspaceId, workspaceId))
          .orderBy(desc(workspaceSubscriptionUsage.periodKey)),
      () =>
        db
          .select()
          .from(menaContentSettings)
          .where(eq(menaContentSettings.workspaceId, workspaceId))
          .limit(1),
      () =>
        db
          .select()
          .from(posts)
          .where(eq(posts.workspaceId, workspaceId))
          .orderBy(asc(posts.createdAt)),
      () =>
        db
          .select()
          .from(menaPostActivityEvents)
          .where(eq(menaPostActivityEvents.workspaceId, workspaceId))
          .orderBy(asc(menaPostActivityEvents.occurredAt)),
      () =>
        db
          .select()
          .from(menaPostPublications)
          .where(eq(menaPostPublications.workspaceId, workspaceId)),
      () =>
        db
          .select()
          .from(menaPostMetricSnapshots)
          .where(eq(menaPostMetricSnapshots.workspaceId, workspaceId))
          .orderBy(asc(menaPostMetricSnapshots.collectedAt)),
      () =>
        db.select().from(products).where(eq(products.workspaceId, workspaceId)),
      () =>
        db
          .select()
          .from(productPosts)
          .where(eq(productPosts.workspaceId, workspaceId)),
      () =>
        db
          .select()
          .from(menaOrders)
          .where(eq(menaOrders.workspaceId, workspaceId)),
      () =>
        db
          .select()
          .from(menaOrderItems)
          .where(eq(menaOrderItems.workspaceId, workspaceId)),
      () =>
        db
          .select()
          .from(menaOrderEvents)
          .where(eq(menaOrderEvents.workspaceId, workspaceId)),
      () =>
        db
          .select()
          .from(menaOrderDeliveryEvents)
          .where(eq(menaOrderDeliveryEvents.workspaceId, workspaceId)),
      () =>
        db
          .select()
          .from(menaMetaOrderIntakes)
          .where(eq(menaMetaOrderIntakes.workspaceId, workspaceId)),
      // Masked: omit encryptedCustomerData ciphertext from the export payload.
      () =>
        db
          .select({
            id: menaWhatsAppOrderIntakes.id,
            status: menaWhatsAppOrderIntakes.status,
            awaitingField: menaWhatsAppOrderIntakes.awaitingField,
            productId: menaWhatsAppOrderIntakes.productId,
            quantity: menaWhatsAppOrderIntakes.quantity,
            draftOrderId: menaWhatsAppOrderIntakes.draftOrderId,
            createdAt: menaWhatsAppOrderIntakes.createdAt,
            updatedAt: menaWhatsAppOrderIntakes.updatedAt,
          })
          .from(menaWhatsAppOrderIntakes)
          .where(eq(menaWhatsAppOrderIntakes.workspaceId, workspaceId)),
      () =>
        db
          .select()
          .from(menaMetaInboxItems)
          .where(eq(menaMetaInboxItems.workspaceId, workspaceId)),
      // Masked: identity metadata only, never the encrypted token.
      () =>
        db
          .select({
            pageId: menaMetaConnections.pageId,
            pageName: menaMetaConnections.pageName,
            instagramUserId: menaMetaConnections.instagramUserId,
            instagramUsername: menaMetaConnections.instagramUsername,
            grantedPermissions: menaMetaConnections.grantedPermissions,
            connectedAt: menaMetaConnections.connectedAt,
          })
          .from(menaMetaConnections)
          .where(eq(menaMetaConnections.workspaceId, workspaceId)),
      () =>
        db
          .select()
          .from(menaWhatsAppConnections)
          .where(eq(menaWhatsAppConnections.workspaceId, workspaceId)),
      () =>
        db
          .select()
          .from(menaWhatsAppGroups)
          .where(eq(menaWhatsAppGroups.workspaceId, workspaceId)),
      () =>
        db
          .select()
          .from(menaWhatsAppMessages)
          .where(eq(menaWhatsAppMessages.workspaceId, workspaceId)),
      // Masked: omit internal server filesystem paths (storagePath / thumbnailPath).
      () =>
        db
          .select({
            id: menaWhatsAppMessageMedia.id,
            groupJid: menaWhatsAppMessageMedia.groupJid,
            messageId: menaWhatsAppMessageMedia.messageId,
            mediaIndex: menaWhatsAppMessageMedia.mediaIndex,
            mediaType: menaWhatsAppMessageMedia.mediaType,
            fileName: menaWhatsAppMessageMedia.fileName,
            mimeType: menaWhatsAppMessageMedia.mimeType,
            sizeBytes: menaWhatsAppMessageMedia.sizeBytes,
            downloadStatus: menaWhatsAppMessageMedia.downloadStatus,
            createdAt: menaWhatsAppMessageMedia.createdAt,
          })
          .from(menaWhatsAppMessageMedia)
          .where(eq(menaWhatsAppMessageMedia.workspaceId, workspaceId)),
      // Masked: omit AES-GCM ciphertexts (encryptedRemoteJid / encryptedTextBody).
      () =>
        db
          .select({
            id: menaWhatsAppDirectMessages.id,
            senderName: menaWhatsAppDirectMessages.senderName,
            direction: menaWhatsAppDirectMessages.direction,
            status: menaWhatsAppDirectMessages.status,
            messageTimestamp: menaWhatsAppDirectMessages.messageTimestamp,
            createdAt: menaWhatsAppDirectMessages.createdAt,
          })
          .from(menaWhatsAppDirectMessages)
          .where(eq(menaWhatsAppDirectMessages.workspaceId, workspaceId)),
      () =>
        db
          .select()
          .from(workspaceDeletionRequests)
          .where(eq(workspaceDeletionRequests.workspaceId, workspaceId)),
    ],
    concurrency,
  );

  return {
    exportedAt: new Date().toISOString(),
    formatVersion: 1,
    workspace,
    members,
    subscription: {
      current: subscription[0] ?? null,
      usage: subscriptionUsage[0] ?? null,
      usageHistory: subscriptionUsage,
    },
    content: {
      settings: contentSettings[0] ?? null,
      posts: workspacePosts,
      activityEvents: postActivityEvents,
      publications: postPublications,
      metricSnapshots: postMetricSnapshots,
    },
    catalog: {
      products: workspaceProducts,
      productPosts: workspaceProductPosts,
    },
    orders: {
      orders,
      items: orderItems,
      events: orderEvents,
      deliveryEvents: orderDeliveryEvents,
      metaIntakes: metaOrderIntakes,
      whatsappIntakes: whatsappOrderIntakes,
    },
    conversations: {
      metaInboxItems,
      whatsappGroups,
      whatsappMessages,
      whatsappMessageMedia,
      whatsappDirectMessages,
    },
    connections: {
      meta: metaConnections,
      whatsapp: whatsappConnections,
    },
    deletionRequests,
  };
}

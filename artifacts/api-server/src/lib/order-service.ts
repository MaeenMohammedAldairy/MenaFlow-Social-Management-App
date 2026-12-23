import { randomUUID } from "node:crypto";
import { and, eq, gt, inArray } from "drizzle-orm";
import {
  db,
  menaMetaInboxItems,
  menaOrderEvents,
  menaOrderItems,
  menaOrders,
  menaWhatsAppConnections,
  menaWhatsAppDirectMessages,
  products,
} from "@workspace/db";
import { calculateOrder, type CreateOrderInput } from "./order-validation";
import { notifyNewOrder } from "./push-notifications";
import { formatMetaOrderAmount } from "./meta-order-messages";

export type CreateOrderError =
  | "PRODUCT_NOT_FOUND"
  | "PRODUCT_UNAVAILABLE"
  | "PRODUCT_NOT_ORDERABLE"
  | "INSUFFICIENT_STOCK"
  | "PRODUCT_PRICE_CHANGED"
  | "INVALID_PRODUCT_PRICE"
  | "ORDER_TOTAL_TOO_LARGE"
  | "SOURCE_NOT_FOUND";

export async function createWorkspaceOrder(
  input: CreateOrderInput,
  ownerId: string,
  workspaceId: string,
) {
  const result = await db.transaction(async (transaction) => {
    // Both a client retry and a concurrent insert winner must replay the
    // same workspace-scoped order, items and history without side effects.
    const readReplay = async () => {
      const [existingOrder] = await transaction
        .select()
        .from(menaOrders)
        .where(
          and(
            eq(menaOrders.workspaceId, workspaceId),
            eq(menaOrders.clientRequestId, input.clientRequestId),
          ),
        )
        .limit(1);
      if (!existingOrder) return null;
      const [existingItems, existingEvents] = await Promise.all([
        transaction
          .select()
          .from(menaOrderItems)
          .where(
            and(
              eq(menaOrderItems.workspaceId, workspaceId),
              eq(menaOrderItems.orderId, existingOrder.id),
            ),
          )
          .orderBy(menaOrderItems.createdAt),
        transaction
          .select()
          .from(menaOrderEvents)
          .where(
            and(
              eq(menaOrderEvents.workspaceId, workspaceId),
              eq(menaOrderEvents.orderId, existingOrder.id),
            ),
          )
          .orderBy(menaOrderEvents.createdAt),
      ]);
      return {
        isNew: false,
        order: existingOrder,
        items: existingItems,
        events: existingEvents,
      };
    };
    const replay = await readReplay();
    if (replay) return replay;

    const productIds = input.items.map((item) => item.productId);
    const catalogQuery = transaction
      .select({
        id: products.id,
        sku: products.sku,
        name: products.name,
        price: products.price,
        currency: products.currency,
        availability: products.availability,
        status: products.status,
        verifiedAt: products.verifiedAt,
        inventoryTracked: products.inventoryTracked,
        stockOnHand: products.stockOnHand,
        stockReserved: products.stockReserved,
      })
      .from(products)
      .where(
        and(
          eq(products.workspaceId, workspaceId),
          inArray(products.id, productIds),
        ),
      );
    // Keep the reviewed prices stable through commit; use a consistent lock order.
    const selectedProducts = input.items.some((item) => item.expectedPrice)
      ? await catalogQuery.orderBy(products.id).for("share")
      : await catalogQuery;
    if (selectedProducts.length !== productIds.length) {
      return { error: "PRODUCT_NOT_FOUND" as const };
    }

    const calculation = calculateOrder(input.items, selectedProducts);
    if ("error" in calculation) return calculation;

    let source: {
      id: string;
      platform: "facebook" | "instagram";
      conversationId: string;
    } | null = null;
    if (input.sourceMetaInboxItemId && input.sourceWhatsApp) {
      return { error: "SOURCE_NOT_FOUND" as const };
    }
    if (input.sourceMetaInboxItemId) {
      const [inboxItem] = await transaction
        .select({
          id: menaMetaInboxItems.id,
          platform: menaMetaInboxItems.platform,
          conversationId: menaMetaInboxItems.conversationId,
        })
        .from(menaMetaInboxItems)
        .where(
          and(
            eq(menaMetaInboxItems.id, input.sourceMetaInboxItemId),
            eq(menaMetaInboxItems.workspaceId, workspaceId),
          ),
        )
        .limit(1);
      if (!inboxItem) return { error: "SOURCE_NOT_FOUND" as const };
      source = inboxItem;
    }

    if (input.sourceWhatsApp) {
      const [connection] = await transaction
        .select({ instanceName: menaWhatsAppConnections.instanceName })
        .from(menaWhatsAppConnections)
        .where(
          and(
            eq(menaWhatsAppConnections.workspaceId, workspaceId),
            eq(
              menaWhatsAppConnections.instanceName,
              input.sourceWhatsApp.instanceName,
            ),
          ),
        )
        .limit(1);
      const [conversationMessage] = await transaction
        .select({ id: menaWhatsAppDirectMessages.id })
        .from(menaWhatsAppDirectMessages)
        .where(
          and(
            eq(menaWhatsAppDirectMessages.workspaceId, workspaceId),
            eq(
              menaWhatsAppDirectMessages.instanceName,
              input.sourceWhatsApp.instanceName,
            ),
            eq(
              menaWhatsAppDirectMessages.remoteJidHash,
              input.sourceWhatsApp.remoteJidHash,
            ),
            gt(menaWhatsAppDirectMessages.expiresAt, new Date()),
          ),
        )
        .limit(1);
      if (!connection || !conversationMessage) {
        return { error: "SOURCE_NOT_FOUND" as const };
      }
    }

    const now = new Date();
    const id = randomUUID();
    const orderNumber = `MF-${now.toISOString().slice(0, 10).replace(/-/g, "")}-${id.slice(0, 10).toUpperCase()}`;
    const [order] = await transaction
      .insert(menaOrders)
      .values({
        id,
        orderNumber,
        ownerId,
        clientRequestId: input.clientRequestId,
        workspaceId,
        customerName: input.customerName,
        customerPhone: input.customerPhone,
        deliveryAddress: input.deliveryAddress,
        notes: input.notes,
        sourceMetaInboxItemId: source?.id ?? null,
        sourcePlatform:
          source?.platform ?? (input.sourceWhatsApp ? "whatsapp" : null),
        sourceConversationId:
          source?.conversationId ?? input.sourceWhatsApp?.remoteJidHash ?? null,
        sourceWhatsAppInstanceName: input.sourceWhatsApp?.instanceName ?? null,
        status: "draft",
        currency: calculation.order.currency,
        total: calculation.order.total,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({
        target: [menaOrders.workspaceId, menaOrders.clientRequestId],
      })
      .returning();
    if (!order) {
      const winner = await readReplay();
      if (!winner) throw new Error("ORDER_IDEMPOTENCY_CONFLICT_WITHOUT_ORDER");
      return winner;
    }

    const createdItems = await transaction
      .insert(menaOrderItems)
      .values(
        calculation.order.items.map((item) => ({
          ...item,
          id: randomUUID(),
          workspaceId,
          orderId: id,
        })),
      )
      .returning();
    const [event] = await transaction
      .insert(menaOrderEvents)
      .values({
        id: randomUUID(),
        workspaceId,
        orderId: id,
        actorId: ownerId,
        fromStatus: null,
        toStatus: "draft",
        createdAt: now,
      })
      .returning();
    return { isNew: true, order, items: createdItems, events: [event] };
  });

  if ("isNew" in result && result.isNew) {
    const newOrder = result.order;
    // After the commit, and never throwing: an order that was created must not
    // be reported as failed because the alert could not be queued.
    await notifyNewOrder({
      workspaceId,
      orderId: newOrder.id,
      customerName: newOrder.customerName,
      totalLabel: formatMetaOrderAmount(newOrder.total, newOrder.currency),
    });
  }

  return result;
}

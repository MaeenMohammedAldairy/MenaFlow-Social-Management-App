import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db, menaInventoryMovements, products } from "@workspace/db";
import type { InventoryMovementType } from "@workspace/db/schema";

export type OrderInventoryChange = {
  productId: string;
  stockDelta: number;
  reservedDelta: number;
  type: Extract<
    InventoryMovementType,
    "reservation" | "release" | "shipment" | "return"
  >;
};

type TrackedProduct = {
  id: string;
  stockOnHand: number;
  stockReserved: number;
  inventoryTracked: boolean;
};

type OrderTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Call after locking the order. Both transition paths must acquire product
// locks in the same order, even when their line items are reversed.
export async function lockOrderProducts(
  transaction: OrderTransaction,
  workspaceId: string,
  items: readonly { productId: string | null }[],
): Promise<Map<string, TrackedProduct>> {
  const ids = [
    ...new Set(
      items.flatMap(({ productId }) => (productId === null ? [] : [productId])),
    ),
  ];
  if (!ids.length) return new Map();
  const rows = await transaction
    .select({
      id: products.id,
      stockOnHand: products.stockOnHand,
      stockReserved: products.stockReserved,
      inventoryTracked: products.inventoryTracked,
    })
    .from(products)
    .where(
      and(eq(products.workspaceId, workspaceId), inArray(products.id, ids)),
    )
    .orderBy(products.id)
    .for("update");
  return new Map(rows.map((row) => [row.id, row]));
}

const movementReasonLabels: Record<OrderInventoryChange["type"], string> = {
  reservation: "حجز لطلب",
  release: "تحرير حجز الطلب",
  shipment: "شحن الطلب",
  return: "استرجاع مرتجع الطلب",
};

/**
 * Applies aggregated stock/reserved deltas to already row-locked products and
 * appends one immutable `mena_inventory_movements` ledger row per product.
 * Caller must hold `FOR UPDATE` locks on both the order row and the products.
 */
export async function applyOrderInventoryChanges(
  transaction: OrderTransaction,
  input: {
    workspaceId: string;
    orderId: string;
    orderNumber: string;
    ownerId: string;
    productById: Map<string, TrackedProduct>;
    inventoryChanges: readonly OrderInventoryChange[];
    now: Date;
  },
): Promise<void> {
  const totals = new Map<string, OrderInventoryChange>();
  for (const change of input.inventoryChanges) {
    const total = totals.get(change.productId);
    if (!total) totals.set(change.productId, { ...change });
    else {
      total.stockDelta += change.stockDelta;
      total.reservedDelta += change.reservedDelta;
    }
  }
  for (const product of input.productById.values()) {
    const total = totals.get(product.id);
    if (!total) continue;
    const { stockDelta, reservedDelta, type } = total;
    if (stockDelta === 0 && reservedDelta === 0) continue;
    await transaction
      .update(products)
      .set({
        stockOnHand: product.stockOnHand,
        stockReserved: product.stockReserved,
        ...(product.inventoryTracked
          ? {
              availability:
                product.stockOnHand - product.stockReserved > 0
                  ? ("in_stock" as const)
                  : ("out_of_stock" as const),
            }
          : {}),
        updatedAt: input.now,
      })
      .where(
        and(
          eq(products.id, product.id),
          eq(products.workspaceId, input.workspaceId),
        ),
      );
    await transaction.insert(menaInventoryMovements).values({
      id: randomUUID(),
      workspaceId: input.workspaceId,
      productId: product.id,
      orderId: input.orderId,
      actorId: input.ownerId,
      type,
      stockDelta,
      reservedDelta,
      reason: `${movementReasonLabels[type]} ${input.orderNumber}`,
      createdAt: input.now,
    });
  }
}

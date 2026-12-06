import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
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
  transaction: Parameters<Parameters<typeof db.transaction>[0]>[0],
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
  for (const product of input.productById.values()) {
    const changes = input.inventoryChanges.filter(
      (entry) => entry.productId === product.id,
    );
    if (!changes.length) continue;
    const stockDelta = changes.reduce(
      (total, entry) => total + entry.stockDelta,
      0,
    );
    const reservedDelta = changes.reduce(
      (total, entry) => total + entry.reservedDelta,
      0,
    );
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
      type: changes[0].type,
      stockDelta,
      reservedDelta,
      reason: `${movementReasonLabels[changes[0].type]} ${input.orderNumber}`,
      createdAt: input.now,
    });
  }
}

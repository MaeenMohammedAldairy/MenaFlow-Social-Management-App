/**
 * `order-inventory.ts` — the stock ledger behind an order.
 *
 * Stock is the one number a merchant cannot reconstruct from a screenshot: a
 * lost reservation is a product promised twice, a lost release is stock that
 * never comes back. What is pinned here is the accounting shape, not the SQL:
 *
 *  - deltas for one product are aggregated, so a return plus a re-reservation
 *    is one update and one ledger row, not two of each;
 *  - a product whose net delta is zero is left alone;
 *  - `availability` follows stock minus reserved, and only for tracked products;
 *  - the update is scoped by workspace, so one merchant's order cannot move
 *    another merchant's stock.
 */

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { installDrizzleMock, installFakeDb } from "./test-support/fake-db.mjs";

await installDrizzleMock();

const NOW = new Date("2026-12-15T12:00:00.000Z");
const WORKSPACE = "workspace-1";

function product(overrides = {}) {
  return {
    id: "product-1",
    workspaceId: WORKSPACE,
    stockOnHand: 10,
    stockReserved: 2,
    inventoryTracked: true,
    ...overrides,
  };
}

const db = installFakeDb({ products: [], menaInventoryMovements: [] });
const { applyOrderInventoryChanges, lockOrderProducts } =
  await import("./order-inventory.ts");

function reset(rows) {
  db.state.tables.products = rows;
  db.state.tables.menaInventoryMovements = [];
  db.state.log.length = 0;
}

function input(products, inventoryChanges, overrides = {}) {
  return {
    workspaceId: WORKSPACE,
    orderId: "order-1",
    orderNumber: "1001",
    ownerId: "owner-1",
    productById: new Map(products.map((row) => [row.id, row])),
    inventoryChanges,
    now: NOW,
    ...overrides,
  };
}

test("deltas for one product are aggregated into a single update and ledger row", async () => {
  // `productById` carries the values the caller already computed under the
  // row lock; this function's job is to write them and to record what moved.
  const row = product({ stockOnHand: 10, stockReserved: 5 });
  reset([row]);

  await applyOrderInventoryChanges(
    db,
    input(
      [row],
      [
        {
          productId: "product-1",
          stockDelta: 0,
          reservedDelta: 1,
          type: "reservation",
        },
        {
          productId: "product-1",
          stockDelta: 0,
          reservedDelta: 2,
          type: "reservation",
        },
      ],
    ),
  );

  const updates = db.state.log.filter((entry) => entry.op === "update");
  assert.equal(updates.length, 1, "one product, one update");
  assert.equal(
    updates[0].values.stockReserved,
    5,
    "the caller's value is written back",
  );

  const movements = db.state.tables.menaInventoryMovements;
  assert.equal(movements.length, 1, "one product, one ledger row");
  assert.equal(movements[0].stockDelta, 0);
  assert.equal(
    movements[0].reservedDelta,
    3,
    "the three reservations are summed",
  );
  assert.equal(movements[0].reason, "حجز لطلب 1001");
  assert.equal(movements[0].orderId, "order-1");
  assert.equal(movements[0].actorId, "owner-1");
  assert.equal(movements[0].type, "reservation");
  assert.equal(movements[0].createdAt.getTime(), NOW.getTime());
});

test("a product with a zero net delta is left alone", async () => {
  const row = product();
  reset([row]);

  await applyOrderInventoryChanges(
    db,
    input(
      [row],
      [
        {
          productId: "product-1",
          stockDelta: 1,
          reservedDelta: 1,
          type: "shipment",
        },
        {
          productId: "product-1",
          stockDelta: -1,
          reservedDelta: -1,
          type: "return",
        },
      ],
    ),
  );

  assert.deepEqual(db.state.log, []);
  assert.deepEqual(db.state.tables.menaInventoryMovements, []);
  assert.equal(db.state.tables.products[0].stockOnHand, 10);
});

test("availability follows stock minus reserved, and only for tracked products", async () => {
  const tracked = product({ id: "tracked", stockOnHand: 3, stockReserved: 0 });
  const untracked = product({
    id: "untracked",
    stockOnHand: 3,
    stockReserved: 0,
    inventoryTracked: false,
  });
  reset([tracked, untracked]);

  await applyOrderInventoryChanges(
    db,
    input(
      [tracked, untracked],
      [
        {
          productId: "tracked",
          stockDelta: -2,
          reservedDelta: -2,
          type: "shipment",
        },
        {
          productId: "untracked",
          stockDelta: -2,
          reservedDelta: -2,
          type: "shipment",
        },
      ],
    ),
  );

  const byId = Object.fromEntries(
    db.state.tables.products.map((row) => [row.id, row]),
  );
  // Stock on hand exceeds what is reserved, so the product is available.
  assert.equal(byId.tracked.availability, "in_stock");
  // An untracked product has no availability to maintain; writing one would
  // invent a field the catalog never computes.
  assert.equal("availability" in byId.untracked, false);

  // The boundary is exact: nothing available is out of stock, and the check is
  // stock minus reserved rather than stock alone.
  const edge = product({ id: "edge", stockOnHand: 1, stockReserved: 1 });
  reset([edge]);
  await applyOrderInventoryChanges(
    db,
    input(
      [edge],
      [
        {
          productId: "edge",
          stockDelta: -1,
          reservedDelta: -1,
          type: "shipment",
        },
      ],
    ),
  );
  assert.equal(db.state.tables.products[0].availability, "out_of_stock");
  const edge2 = product({ id: "edge2", stockOnHand: 1, stockReserved: 0 });
  reset([edge2]);
  await applyOrderInventoryChanges(
    db,
    input(
      [edge2],
      [
        {
          productId: "edge2",
          stockDelta: -1,
          reservedDelta: 0,
          type: "shipment",
        },
      ],
    ),
  );
  assert.equal(db.state.tables.products[0].availability, "in_stock");
});

test("a product id belonging to another workspace is not touched", async () => {
  const mine = product({ id: "product-1" });
  const theirs = product({ id: "product-1", workspaceId: "workspace-2" });
  reset([mine, theirs]);

  await applyOrderInventoryChanges(
    db,
    input(
      [mine],
      [
        {
          productId: "product-1",
          stockDelta: -5,
          reservedDelta: 0,
          type: "shipment",
        },
      ],
    ),
  );

  const byWorkspace = Object.fromEntries(
    db.state.tables.products.map((row) => [row.workspaceId, row]),
  );
  assert.equal(
    byWorkspace["workspace-1"].stockOnHand,
    10,
    "the id match is scoped",
  );
  assert.equal(byWorkspace["workspace-2"].stockOnHand, 10);
  assert.equal(db.state.log.filter((entry) => entry.op === "update").length, 1);
});

test("the ledger keeps one row per product even when several changes share a type", async () => {
  const a = product({ id: "a" });
  const b = product({ id: "b" });
  reset([a, b]);

  await applyOrderInventoryChanges(
    db,
    input(
      [a, b],
      [
        { productId: "a", stockDelta: -1, reservedDelta: -1, type: "shipment" },
        { productId: "b", stockDelta: -2, reservedDelta: 0, type: "shipment" },
        { productId: "b", stockDelta: 0, reservedDelta: -1, type: "release" },
      ],
    ),
  );

  const movements = db.state.tables.menaInventoryMovements;
  assert.equal(movements.length, 2);
  assert.deepEqual(movements.map((row) => row.productId).sort(), ["a", "b"]);
  // The ledger row's `type` is the first change's, and the deltas are the sum.
  const bRow = movements.find((row) => row.productId === "b");
  assert.equal(bRow.type, "shipment");
  assert.equal(bRow.stockDelta, -2);
  assert.equal(bRow.reservedDelta, -1);
});

test("inventory lookup skips detached items and excludes unrelated products and workspaces", async () => {
  reset([
    product(),
    product({ id: "outside", workspaceId: "other" }),
    product({ id: "unrelated" }),
  ]);
  assert.equal(
    (await lockOrderProducts(db, WORKSPACE, [{ productId: null }])).size,
    0,
  );
  assert.equal(db.state.log.length, 0);
  const locked = await lockOrderProducts(
    db,
    WORKSPACE,
    ["product-1", "outside", "product-1", null].map((productId) => ({
      productId,
    })),
  );
  assert.deepEqual([...locked.keys()], ["product-1"]);
  assert.equal(locked.get("product-1").stockReserved, 2);
});

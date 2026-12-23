import assert from "node:assert/strict";
import test from "node:test";
import {
  canTransitionOrderStatus,
  canTransitionDeliveryStatus,
  calculateOrder,
  minorUnitsToMoney,
  moneyToMinorUnits,
  parseCreateOrderInput,
  parseDeliveryUpdate,
  parseOrderStatus,
} from "./order-validation.ts";

test("validates and normalizes order input without accepting duplicate products", () => {
  assert.deepEqual(
    parseCreateOrderInput({
      clientRequestId: "123e4567-e89b-12d3-a456-426614174000",
      customerName: "  سارة  ",
      customerPhone: "+967 700 000 000",
      items: [{ productId: "product-1", quantity: 2 }],
    }),
    {
      clientRequestId: "123e4567-e89b-12d3-a456-426614174000",
      customerName: "سارة",
      customerPhone: "+967 700 000 000",
      deliveryAddress: null,
      notes: "",
      sourceMetaInboxItemId: null,
      items: [{ productId: "product-1", quantity: 2 }],
    },
  );
  assert.equal(
    parseCreateOrderInput({
      clientRequestId: "123e4567-e89b-12d3-a456-426614174000",
      customerName: "سارة",
      items: [
        { productId: "product-1", quantity: 1 },
        { productId: "product-1", quantity: 2 },
      ],
    }),
    null,
  );
  assert.equal(
    parseCreateOrderInput({
      clientRequestId: "123e4567-e89b-12d3-a456-426614174000",
      customerName: "سارة",
      items: [{ productId: "product-1", quantity: 0 }],
    }),
    null,
  );
});

test("refuses quantities beyond tracked available stock", () => {
  const product = {
    id: "tracked-product",
    sku: "T-1",
    name: "منتج مخزني",
    price: "20",
    currency: "SAR",
    availability: "in_stock",
    status: "active",
    verifiedAt: new Date("2026-11-09T00:00:00.000Z"),
    inventoryTracked: true,
    stockOnHand: 5,
    stockReserved: 3,
  };
  assert.deepEqual(
    calculateOrder([{ productId: product.id, quantity: 3 }], [product]),
    { error: "INSUFFICIENT_STOCK" },
  );
  assert.equal(
    "order" in
      calculateOrder([{ productId: product.id, quantity: 2 }], [product]),
    true,
  );
});

test("allows only explicit forward transitions and cancellation before shipment", () => {
  assert.equal(canTransitionOrderStatus("draft", "confirmed"), true);
  assert.equal(canTransitionOrderStatus("confirmed", "preparing"), true);
  assert.equal(canTransitionOrderStatus("preparing", "cancelled"), true);
  assert.equal(canTransitionOrderStatus("shipped", "cancelled"), false);
  assert.equal(canTransitionOrderStatus("completed", "confirmed"), false);
  assert.equal(parseOrderStatus("unknown"), null);
});

test("validates delivery transitions and normalizes delivery data", () => {
  assert.equal(canTransitionDeliveryStatus("pending", "ready"), true);
  assert.equal(canTransitionDeliveryStatus("delivered", "in_transit"), false);
  assert.deepEqual(
    parseDeliveryUpdate({
      deliveryStatus: "in_transit",
      deliveryProvider: "  مندوب  ",
      trackingNumber: "  TRK-123 ",
      deliveryFee: "12.5",
      collectionStatus: "collected",
      collectedAmount: "100",
    }),
    {
      deliveryStatus: "in_transit",
      deliveryProvider: "مندوب",
      trackingNumber: "TRK-123",
      deliveryFee: "12.50",
      collectionStatus: "collected",
      collectedAmount: "100.00",
    },
  );
  assert.equal(parseDeliveryUpdate({ deliveryFee: "-1" }), null);
});

test("converts money through integer minor units to avoid floating point drift", () => {
  assert.equal(moneyToMinorUnits("129.95"), 12995);
  assert.equal(moneyToMinorUnits("0"), 0);
  assert.equal(moneyToMinorUnits("1.999"), null);
  assert.equal(moneyToMinorUnits("-1"), null);
  assert.equal(minorUnitsToMoney(12995), "129.95");
});

test("calculates order totals from current verified product prices", () => {
  const products = [
    {
      id: "product-1",
      sku: "P-1",
      name: "منتج أول",
      price: "19.95",
      currency: "SAR",
      availability: "in_stock",
      status: "active",
      verifiedAt: new Date("2026-11-09T00:00:00.000Z"),
    },
    {
      id: "product-2",
      sku: null,
      name: "منتج ثان",
      price: "10",
      currency: "SAR",
      availability: "preorder",
      status: "active",
      verifiedAt: new Date("2026-11-09T00:00:00.000Z"),
    },
  ];
  assert.deepEqual(
    calculateOrder(
      [
        { productId: "product-1", quantity: 2 },
        { productId: "product-2", quantity: 1 },
      ],
      products,
    ),
    {
      order: {
        currency: "SAR",
        total: "49.90",
        items: [
          {
            productId: "product-1",
            productName: "منتج أول",
            productSku: "P-1",
            quantity: 2,
            unitPrice: "19.95",
            lineTotal: "39.90",
          },
          {
            productId: "product-2",
            productName: "منتج ثان",
            productSku: null,
            quantity: 1,
            unitPrice: "10.00",
            lineTotal: "10.00",
          },
        ],
      },
    },
  );
  assert.deepEqual(
    calculateOrder(
      [
        { productId: "product-1", quantity: 1 },
        { productId: "product-2", quantity: 1 },
      ],
      [{ ...products[0], currency: "YER" }, products[1]],
    ),
    { error: "INVALID_PRODUCT_PRICE" },
  );
  assert.deepEqual(
    calculateOrder(
      [{ productId: "product-1", quantity: 1 }],
      [{ ...products[0], availability: "out_of_stock" }],
    ),
    { error: "PRODUCT_NOT_ORDERABLE" },
  );
  assert.deepEqual(
    calculateOrder(
      [{ productId: "product-1", quantity: 1 }],
      [{ ...products[0], verifiedAt: null }],
    ),
    { error: "PRODUCT_NOT_ORDERABLE" },
  );
});

test("parseDeliveryUpdate normalizes Arabic-Indic digits and thousands separators in money fields", () => {
  assert.deepEqual(
    parseDeliveryUpdate({
      deliveryFee: "١٬٥٠٠٫٥٠",
      collectedAmount: "٢٥,٠٠٠",
    }),
    {
      deliveryFee: "1500.50",
      collectedAmount: "25000.00",
    },
  );
  assert.equal(parseDeliveryUpdate({ deliveryFee: "١٢٫٣٤٥" }), null);
});

test("collection and delivery reject malformed grouping rather than multiplying the amount", () => {
  for (const amount of ["1234,567", "١٢٣٤٬٥٦٧", "12,34,567", "1.2,345"]) {
    assert.equal(parseDeliveryUpdate({ collectedAmount: amount }), null);
    assert.equal(parseDeliveryUpdate({ deliveryFee: amount }), null);
  }
  assert.deepEqual(parseDeliveryUpdate({ collectedAmount: "١٬٢٣٤٬٥٦٧٫٨٠" }), {
    collectedAmount: "1234567.80",
  });
});

test("price preconditions must contain both a valid amount and a currency", () => {
  const parse = (expectedPrice) =>
    parseCreateOrderInput({
      clientRequestId: "123e4567-e89b-12d3-a456-426614174000",
      customerName: "سارة",
      items: [{ productId: "product-1", quantity: 2, expectedPrice }],
    });
  const quote = { amount: "100.00", currency: "SAR" };
  assert.deepEqual(parse(quote).items[0].expectedPrice, quote);
  for (const invalid of [
    null,
    {},
    { amount: "100" },
    { currency: "SAR" },
    { ...quote, amount: "-1" },
    { ...quote, amount: "1.234" },
    { ...quote, currency: "" },
  ]) {
    assert.equal(parse(invalid), null);
  }
});

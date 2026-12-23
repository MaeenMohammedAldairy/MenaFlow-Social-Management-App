import assert from "node:assert/strict";
import test from "node:test";
import {
  buildOrdersCsv,
  collectOrdersCsv,
  buildProductsCsv,
  escapeCsvCell,
  formatProductShareText,
} from "./product-share-export.ts";

test("sharing sends the server's published text, unchanged", () => {
  // The text a post will carry. The app does not rewrite it, reformat the price
  // or cut the description: what was shared used to differ from what was
  // published, and a 360-character cut was applied without a word.
  const publicationText = [
    "عطر العود الملكي",
    "ثبات يدوم 24 ساعة مع علبة فاخرة.",
    "15,000 ريال يمني",
    "متوفر",
  ].join("\n");
  assert.equal(
    formatProductShareText({
      name: "عطر العود الملكي",
      sku: "OUD-01",
      price: "15000",
      currency: "YER",
      availability: "in_stock",
      status: "active",
      description: "ثبات يدوم 24 ساعة مع علبة فاخرة.",
      publicationText,
    }),
    publicationText,
  );
});

test("escapes commas, quotes, newlines, and neutralizes CSV formula injection", () => {
  assert.equal(escapeCsvCell("=SUM(A1:A5)"), "'=SUM(A1:A5)");
  assert.equal(escapeCsvCell("+967777123456"), "'+967777123456");
  assert.equal(escapeCsvCell('منتج "ممتاز"، فاخر'), '"منتج ""ممتاز""، فاخر"');
});

test("builds UTF-8 BOM CSV for products and orders", () => {
  const productsCsv = buildProductsCsv([
    {
      name: "ساعة ذكية",
      sku: "W-10",
      price: "120",
      currency: "SAR",
      availability: "in_stock",
      status: "active",
      description: "مقاومة للماء",
      publicationText: "ساعة ذكية\nمقاومة للماء\n120 ريال سعودي\nمتوفر",
      inventoryTracked: true,
      stockOnHand: 10,
      stockReserved: 2,
    },
  ]);
  assert.equal(productsCsv.startsWith("\uFEFF"), true);
  assert.match(
    productsCsv,
    /الاسم,رمز المنتج,السعر,العملة,الحالة,التوفر,المخزون المتاح,الوصف/,
  );
  assert.match(productsCsv, /ساعة ذكية,W-10,120,SAR,مفعّل,متوفر,8,مقاومة للماء/);

  const ordersCsv = buildOrdersCsv([
    {
      orderNumber: "MF-20261201-ABC",
      customerName: "أحمد",
      customerPhone: "+967777123456",
      status: "confirmed",
      deliveryStatus: "in_transit",
      total: "15000.00",
      currency: "YER",
      createdAt: "2026-12-01T10:00:00.000Z",
    },
  ]);
  assert.equal(ordersCsv.startsWith("\uFEFF"), true);
  assert.match(
    ordersCsv,
    /MF-20261201-ABC,أحمد,'\+967777123456,مؤكد,في الطريق,15000\.00,YER/,
  );
});

test("order export keeps merchandise, delivery and actual collections separate per currency", () => {
  const order = {
    orderNumber: "1",
    customerName: "أحمد",
    customerPhone: null,
    status: "completed",
    deliveryStatus: "delivered",
    total: "100.50",
    currency: "SAR",
    createdAt: "2026-12-01",
    deliveryFee: "5.00",
    collectionStatus: "remitted",
    collectedAmount: "105.50",
  };
  const [header, paid, returned] = buildOrdersCsv([
    order,
    {
      ...order,
      orderNumber: "2",
      currency: "YER",
      status: "cancelled",
      deliveryStatus: "returned",
      collectionStatus: "not_collected",
      collectedAmount: "0.00",
    },
  ]).split("\n");
  assert.match(header, /رسوم التوصيل,حالة التحصيل,المبلغ المحصّل$/);
  assert.match(paid, /100\.50,SAR,2026-12-01,5\.00,تم التوريد,105\.50$/);
  assert.match(
    returned,
    /ملغى,مرتجع,100\.50,YER,2026-12-01,5\.00,غير محصّل,0\.00$/,
  );
  assert.equal(escapeCsvCell("  =1+2"), "'  =1+2");
  assert.equal(escapeCsvCell("\r=1+2"), `"'\n=1+2"`);
});

const exportRow = (id) => ({
  id,
  orderNumber: id,
  customerName: "سارة",
  customerPhone: null,
  status: "draft",
  total: "10",
  currency: "SAR",
  createdAt: "2026-12-01",
});

test("order export follows cursors and emits one header and one row per ID", async () => {
  const progress = [];
  const result = await collectOrdersCsv(
    async (cursor) => {
      if (!cursor) return { orders: [exportRow("a")], nextCursor: "next" };
      assert.equal(cursor, "next");
      return { orders: [exportRow("a"), exportRow("b")], nextCursor: null };
    },
    new AbortController().signal,
    (n) => progress.push(n),
  );
  assert.deepEqual(progress, [1, 2]);
  assert.deepEqual(result, {
    count: 2,
    csv: buildOrdersCsv([exportRow("a"), exportRow("b")]),
  });
});

test("cancellation during a page discards results before progress or delivery", async () => {
  const controller = new AbortController();
  const result = await collectOrdersCsv(
    async () => {
      controller.abort();
      return { orders: [exportRow("a")], nextCursor: "next" };
    },
    controller.signal,
    () => assert.fail("late progress"),
  );
  assert.equal(result, null);
});

test("a broken cursor, page failure or oversized export never returns a partial file", async () => {
  const run = (load) =>
    collectOrdersCsv(load, new AbortController().signal, () => {});
  await assert.rejects(
    run(async () => ({ orders: [exportRow("a")], nextCursor: "repeat" })),
    /ORDER_EXPORT_CURSOR/,
  );
  await assert.rejects(
    run(async (cursor) => {
      if (cursor) throw new Error("offline");
      return { orders: [exportRow("a")], nextCursor: "next" };
    }),
    /offline/,
  );
  await assert.rejects(
    run(async () => ({
      orders: Array.from({ length: 5001 }, (_, i) => exportRow(String(i))),
      nextCursor: null,
    })),
    /ORDER_EXPORT_LIMIT/,
  );
});

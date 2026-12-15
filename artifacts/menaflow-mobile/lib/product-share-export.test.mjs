import assert from "node:assert/strict";
import test from "node:test";
import {
  buildOrdersCsv,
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

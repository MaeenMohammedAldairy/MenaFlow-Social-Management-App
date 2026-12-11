import assert from "node:assert/strict";
import test, { mock } from "node:test";

mock.module("@workspace/db", {
  namedExports: {
    db: {},
    products: {
      id: "id",
      workspaceId: "workspace_id",
      status: "status",
      verifiedAt: "verified_at",
      updatedAt: "updated_at",
      sku: "sku",
      name: "name",
      normalizedName: "normalized_name",
      aliases: "aliases",
      description: "description",
      features: "features",
      specifications: "specifications",
      accessories: "accessories",
      price: "price",
      currency: "currency",
      availability: "availability",
      inventoryTracked: "inventory_tracked",
      stockOnHand: "stock_on_hand",
      stockReserved: "stock_reserved",
    },
  },
});

const {
  toCatalogSummaryItems,
  toMetaAutoReplyProductContext,
  toWhatsAppAutoReplyProductContext,
} = await import("./auto-reply-catalog.ts");
const { extractProductLookupStems } = await import("./order-product-lookup.ts");
const { verifiedProductFactValues } = await import("./product-facts.ts");

test("verifiedProductFactValues returns only verified deduped strings up to limit", () => {
  const result = verifiedProductFactValues(
    [
      { value: "شحن USB", verified: true },
      { value: "  شحن USB  ", verified: true },
      { value: "ادعاء غير مراجع", verified: false },
      { value: "قابلة للطي", verified: true },
      { value: "إضاءة LED", verified: true },
    ],
    2,
  );
  assert.deepEqual(result, ["شحن USB", "قابلة للطي"]);
});

test("toCatalogSummaryItems deduplicates identical duplicate product rows while keeping distinct prices", () => {
  const items = toCatalogSummaryItems([
    {
      sku: "1101",
      name: "الساعات الجدارية ثلاثية الأبعاد (3D)",
      normalizedName: "الساعات الجدارية ثلاثية الأبعاد (3d)",
      price: "4500.00",
      currency: "YER",
      availability: "in_stock",
      inventoryTracked: false,
      stockOnHand: 0,
      stockReserved: 0,
    },
    {
      sku: "1102",
      name: "الساعات الجدارية ثلاثية الأبعاد (3D)",
      normalizedName: "الساعات الجدارية ثلاثية الأبعاد (3d)",
      price: "4500.00",
      currency: "YER",
      availability: "in_stock",
      inventoryTracked: false,
      stockOnHand: 0,
      stockReserved: 0,
    },
    {
      sku: "1103",
      name: "الساعات الجدارية ثلاثية الأبعاد (3D)",
      normalizedName: "الساعات الجدارية ثلاثية الأبعاد (3d)",
      price: "5500.00",
      currency: "YER",
      availability: "in_stock",
      inventoryTracked: true,
      stockOnHand: 10,
      stockReserved: 3,
    },
  ]);

  assert.equal(items.length, 2);
  assert.equal(items[0]?.price, "4500");
  assert.equal("availableQuantity" in items[0], false);
  assert.equal(items[1]?.price, "5500");
  assert.equal(items[1]?.availableQuantity, 7);
});

test("Meta and WhatsApp product context builders include verified structured facts and tracked stock only", () => {
  const row = {
    sku: "W-1",
    name: "ولاعة كهربائية",
    aliases: ["ولاعة شحن"],
    description: "ولاعة قابلة للطي",
    features: [
      { value: "مقاومة للرياح", verified: true },
      { value: "ميزة غير مراجعة", verified: false },
    ],
    specifications: [{ value: "بطارية USB", verified: true }],
    accessories: [{ value: "سلك شحن", verified: true }],
    price: "1300.00",
    currency: "YER",
    availability: "in_stock",
    inventoryTracked: true,
    stockOnHand: 12,
    stockReserved: 2,
    verifiedAt: new Date("2026-12-07T22:08:50.000Z"),
  };

  const metaCtx = toMetaAutoReplyProductContext(row);
  assert.deepEqual(metaCtx.features, ["مقاومة للرياح"]);
  assert.deepEqual(metaCtx.specifications, ["بطارية USB"]);
  assert.deepEqual(metaCtx.accessories, ["سلك شحن"]);
  assert.equal(metaCtx.availableQuantity, 10);
  assert.equal(metaCtx.price, "1300");

  const waCtx = toWhatsAppAutoReplyProductContext({
    ...row,
    inventoryTracked: false,
  });
  assert.deepEqual(waCtx.aliases, ["ولاعة شحن"]);
  assert.deepEqual(waCtx.features, ["مقاومة للرياح"]);
  assert.equal("availableQuantity" in waCtx, false);
  assert.equal(waCtx.verifiedAt, "2026-12-07T22:08:50.000Z");
});

test("extractProductLookupStems folds Arabic variants, preserves 2-char nouns, and avoids stripping into stopwords", () => {
  assert.deepEqual(extractProductLookupStems("الولاعه"), ["ولاعه"]);
  assert.deepEqual(extractProductLookupStems("بكم. الرف"), ["رف"]);
  assert.ok(!extractProductLookupStems("الفي").includes("في"));
});

test("tracked out-of-stock products show out_of_stock even when stored as in_stock", async () => {
  const { effectiveProductAvailability, toCatalogSummaryItems } = await import(
    "./auto-reply-catalog.ts"
  );
  const trackedEmpty = {
    availability: "in_stock",
    inventoryTracked: true,
    stockOnHand: 2,
    stockReserved: 2,
  };
  assert.equal(effectiveProductAvailability(trackedEmpty), "out_of_stock");
  const untracked = {
    availability: "in_stock",
    inventoryTracked: false,
    stockOnHand: 0,
    stockReserved: 0,
  };
  assert.equal(effectiveProductAvailability(untracked), "in_stock");
  const summary = toCatalogSummaryItems([
    {
      sku: "X-1",
      name: "دفاية",
      normalizedName: "دفاية",
      price: "100",
      currency: "YER",
      availability: "in_stock",
      inventoryTracked: true,
      stockOnHand: 0,
      stockReserved: 0,
    },
  ]);
  assert.equal(summary[0].availability, "out_of_stock");
  assert.equal(summary[0].availableQuantity, 0);
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  parseProductInput,
  publishedPostProductDraft,
} from "./product-validation.ts";
import {
  productMediaIdFromUrl,
  productMediaInfo,
  productMediaStoragePath,
  workspaceMediaKey,
} from "./product-utils.ts";

const validProduct = {
  name: "مشط حراري",
  sku: "HC-01",
  aliases: ["مشط للشعر", "مشط حراري"],
  description: "مشط حراري قابل للشحن.",
  price: "150",
  currency: "sar",
  availability: "in_stock",
  status: "active",
  mediaUrls: ["https://cdn.example.com/product.jpg"],
};

test("product media IDs resolve only inside their encoded workspace", () => {
  const fileId = "12345678-1234-1234-1234-123456789abc";
  const mediaId = `product-media-image-${workspaceMediaKey("workspace-a")}-${fileId}-jpg`;

  assert.deepEqual(productMediaInfo(mediaId, "workspace-a"), {
    mediaType: "image",
    workspaceKey: workspaceMediaKey("workspace-a"),
    fileId,
    extension: "jpg",
    mimeType: "image/jpeg",
    fileName: `${fileId}.jpg`,
    storagePath: `product-media/${workspaceMediaKey("workspace-a")}/${fileId}.jpg`,
  });
  assert.equal(productMediaInfo(mediaId, "workspace-b"), null);
  assert.equal(productMediaStoragePath("product-media-invalid"), null);
  assert.equal(
    productMediaIdFromUrl(
      `https://api.example.test/api/social/products/public-media/${encodeURIComponent(mediaId)}?expires=123&signature=abc`,
    ),
    mediaId,
  );
  assert.equal(
    productMediaIdFromUrl(
      "https://api.example.test/api/social/whatsapp/media/file-id",
    ),
    null,
  );
});

test("normalizes product fields and removes duplicate aliases", () => {
  assert.deepEqual(parseProductInput(validProduct), {
    ...validProduct,
    aliases: ["مشط للشعر", "مشط حراري"],
    currency: "SAR",
    price: "150",
  });
});

test("permits unverified draft products without price or currency", () => {
  assert.equal(
    parseProductInput({
      ...validProduct,
      price: null,
      currency: null,
      availability: "unknown",
      status: "draft",
    })?.status,
    "draft",
  );
});

test("imports published post text only as high-confidence extracted product fields", () => {
  assert.deepEqual(
    publishedPostProductDraft(
      {
        title: "محتوى يحتاج إلى مراجعة",
        body: "خلاط منزلي — السعر 20 ريال، متوفر الآن",
        mediaUrls: ["https://cdn.example.com/blender.jpg"],
      },
      {
        complete: true,
        data: {
          name: "خلاط منزلي",
          sku: null,
          aliases: [],
          description: "خلاط منزلي",
          price: "20",
          currency: "YER",
          availability: "in_stock",
        },
      },
    ),
    {
      sku: null,
      name: "خلاط منزلي",
      aliases: [],
      description: "خلاط منزلي",
      price: "20",
      currency: "YER",
      availability: "in_stock",
      status: "active",
      mediaUrls: ["https://cdn.example.com/blender.jpg"],
    },
  );
});

test("keeps incomplete post extraction in a draft with all extracted fields", () => {
  assert.deepEqual(
    publishedPostProductDraft(
      {
        title: "خلاط منزلي",
        body: "خلاط منزلي سعة 2 لتر ويعرف بالخلاط",
        mediaUrls: [],
      },
      {
        complete: false,
        data: {
          name: "خلاط منزلي",
          sku: null,
          aliases: ["الخلاط"],
          description: "خلاط منزلي سعة 2 لتر",
          price: null,
          currency: null,
          availability: null,
        },
      },
    ),
    {
      sku: null,
      name: "خلاط منزلي",
      aliases: ["الخلاط"],
      description: "خلاط منزلي سعة 2 لتر",
      price: null,
      currency: null,
      availability: "unknown",
      status: "draft",
      mediaUrls: [],
    },
  );
});

test("does not import a post without text or title", () => {
  assert.equal(
    publishedPostProductDraft({
      title: " ",
      body: "\n",
      mediaUrls: ["https://cdn.example.com/blender.jpg"],
    }),
    null,
  );
});

test("rejects prices without currency and unsupported availability values", () => {
  assert.equal(parseProductInput({ ...validProduct, currency: null }), null);
  assert.equal(
    parseProductInput({ ...validProduct, availability: "probably_in_stock" }),
    null,
  );
});

test("rejects out-of-range values and malformed requests", () => {
  assert.equal(parseProductInput(null), null);
  assert.equal(parseProductInput({ ...validProduct, name: " " }), null);
  assert.equal(parseProductInput({ ...validProduct, price: "-1" }), null);
  assert.equal(parseProductInput({ ...validProduct, price: {} }), null);
  assert.equal(
    parseProductInput({ ...validProduct, aliases: Array(21).fill("a") }),
    null,
  );
});

test("validates optional stock tracking and normalizes its audit reason", () => {
  const parsed = parseProductInput({
    name: " منتج ",
    availability: "unknown",
    status: "active",
    inventoryTracked: true,
    stockOnHand: 12,
    lowStockThreshold: 3,
    inventoryReason: "  توريد جديد  ",
  });
  assert.equal(parsed?.name, "منتج");
  assert.equal(parsed?.inventoryTracked, true);
  assert.equal(parsed?.stockOnHand, 12);
  assert.equal(parsed?.lowStockThreshold, 3);
  assert.equal(parsed?.inventoryReason, "توريد جديد");
});

test("rejects invalid stock balances and audit reasons", () => {
  const base = {
    name: "منتج",
    availability: "unknown",
    status: "active",
  };
  assert.equal(
    parseProductInput({ ...base, inventoryTracked: true, stockOnHand: -1 }),
    null,
  );
  assert.equal(parseProductInput({ ...base, lowStockThreshold: -1 }), null);
  assert.equal(
    parseProductInput({
      ...base,
      inventoryReason: "x".repeat(241),
    }),
    null,
  );
});

test("a price without currency is rejected for every product status", () => {
  for (const status of ["draft", "active", "archived"]) {
    assert.equal(
      parseProductInput({ ...validProduct, status, currency: null }),
      null,
    );
  }
});

test("parseProductInput normalizes Arabic-Indic digits and grouping commas in prices", () => {
  const parsed = parseProductInput({
    ...validProduct,
    price: "١٢٬٥٠٠٫٥٠",
    currency: "yer",
  });
  assert.ok(parsed);
  assert.equal(parsed.price, "12500.50");
  assert.equal(parsed.currency, "YER");
  assert.equal(parseProductInput({ ...validProduct, price: "١٢٫٣٤٥" }), null);
});

test("verifiedAt requires explicit verification when product facts change", async () => {
  const { productFactsChanged, resolveVerifiedAt } =
    await import("./product-validation.ts");
  const now = new Date("2026-12-04T12:00:00.000Z");
  const earlier = new Date("2026-12-01T12:00:00.000Z");
  const base = {
    name: "ساعة",
    aliases: [],
    description: "ساعة يد",
    price: "15.00",
    currency: "YER",
    availability: "in_stock",
    mediaUrls: ["m1"],
  };
  // Stock/SKU-only edits do not change verified facts.
  assert.equal(productFactsChanged(base, { ...base, price: "15" }), false);
  assert.equal(productFactsChanged(base, { ...base, price: "20" }), true);
  assert.equal(productFactsChanged(base, { ...base, mediaUrls: ["m2"] }), true);
  assert.equal(
    productFactsChanged(base, { ...base, description: "وصف جديد" }),
    true,
  );

  // Saving as active without verify clears verification on a fact edit.
  assert.equal(
    resolveVerifiedAt({
      nextStatus: "active",
      factsChanged: true,
      explicitVerify: false,
      now,
      currentStatus: "active",
      currentVerifiedAt: earlier,
    }),
    null,
  );
  // Creating with status=active without verify stays unverified.
  assert.equal(
    resolveVerifiedAt({
      nextStatus: "active",
      factsChanged: true,
      explicitVerify: false,
      now,
    }),
    null,
  );
  // Explicit verify stamps now; untouched facts on an active product keep their stamp.
  assert.equal(
    resolveVerifiedAt({
      nextStatus: "active",
      factsChanged: true,
      explicitVerify: true,
      now,
    }),
    now,
  );
  assert.equal(
    resolveVerifiedAt({
      nextStatus: "active",
      factsChanged: false,
      explicitVerify: false,
      now,
      currentStatus: "active",
      currentVerifiedAt: earlier,
    }),
    earlier,
  );
  assert.equal(
    resolveVerifiedAt({
      nextStatus: "draft",
      factsChanged: false,
      explicitVerify: true,
      now,
    }),
    null,
  );
});

test("parseProductInput carries the explicit verify flag through to the routes", async () => {
  const { resolveVerifiedAt } = await import("./product-validation.ts");
  const now = new Date("2026-12-07T12:00:00Z");

  // Regression: "حفظ واعتماد" sent verify:true but the parser dropped it, so a
  // draft saved as active ended "مفعّل" yet "غير معتمد" and unpublishable.
  const verified = parseProductInput({
    ...validProduct,
    status: "active",
    verify: true,
  });
  assert.equal(verified?.verify, true);
  assert.equal(
    resolveVerifiedAt({
      nextStatus: verified.status,
      factsChanged: false,
      explicitVerify: verified.verify === true,
      now,
      currentStatus: "draft",
      currentVerifiedAt: null,
    }),
    now,
  );

  // Absent or false means no verification request.
  assert.equal(
    "verify" in parseProductInput({ ...validProduct, status: "active" }),
    false,
  );
  assert.equal(
    "verify" in parseProductInput({ ...validProduct, verify: false }),
    false,
  );
  // A non-boolean flag is a malformed request, not a silent "no".
  assert.equal(parseProductInput({ ...validProduct, verify: "true" }), null);
});

test("regional prices parse as pairs and refuse half-written values", async () => {
  const { parseProductInput: parse } = await import("./product-validation.ts");
  const base = {
    name: "منتج",
    aliases: [],
    description: "",
    price: "100",
    currency: "YER",
    availability: "in_stock",
    status: "draft",
    mediaUrls: [],
  };
  const parsed = parse({
    ...base,
    priceNorth: "٩٠٠٠",
    currencyNorth: "yer",
    priceSouth: "55.5",
    currencySouth: "SAR",
  });
  assert.equal(parsed.priceNorth, "9000");
  assert.equal(parsed.currencyNorth, "YER");
  assert.equal(parsed.priceSouth, "55.5");
  assert.equal(parsed.currencySouth, "SAR");

  // Amount without its currency is refused, like the main price pair.
  assert.equal(parse({ ...base, priceNorth: "9000" }), null);
  assert.equal(
    parse({ ...base, priceSouth: "55", currencyNorth: "YER" }),
    null,
  );
  // Bad amounts and bad currency codes are refused.
  assert.equal(
    parse({ ...base, priceNorth: "-5", currencyNorth: "YER" }),
    null,
  );
  assert.equal(parse({ ...base, priceNorth: "10", currencyNorth: "YE" }), null);
  // Absent keeps the fields out entirely (leave-alone); null clears them.
  const untouched = parse({ ...base });
  assert.equal("priceNorth" in untouched, false);
  const cleared = parse({ ...base, priceNorth: null, currencyNorth: null });
  assert.equal(cleared.priceNorth, null);
  assert.equal(cleared.currencyNorth, null);
});

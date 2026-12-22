/**
 * The derivations the extraction review card makes from what the run *did*.
 *
 * Each one exists because the alternative was a card that said something false:
 * silence about the photos made a text-only reading look complete, a green
 * «أُعيد التحليل» was shown even when the server refused the second reading, and
 * a fact the model invented sat on the card looking exactly like one the merchant
 * wrote.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  missingPriceHint,
  productExtractionFactLines,
  productExtractionReprocessNotice,
  productExtractionVariants,
  productExtractionVisionLine,
} from "./product-extraction-card-copy.ts";

test("the card says how many of the photos were read", () => {
  assert.equal(
    productExtractionVisionLine({ sent: 4, stored: 4, used: 4 }),
    "قُرئت 4 من 4 صور مع النص.",
  );
  assert.equal(
    productExtractionVisionLine({ sent: 1, stored: 1, used: 1 }),
    "قُرئت الصورة مع النص.",
  );
  // Fewer read than stored: a size or a number may be on a photo nobody opened.
  assert.equal(
    productExtractionVisionLine({ sent: 6, stored: 6, used: 4 }),
    "قُرئت 4 من 6 صورة — قد تنقص معلومة مكتوبة في الباقي.",
  );
  // Missing downloads are still part of the offer and were not read.
  assert.equal(
    productExtractionVisionLine({ sent: 3, stored: 0, used: 0 }),
    "قُرئت 0 من 3 صورة — قد تنقص معلومة مكتوبة في الباقي.",
  );
  assert.equal(productExtractionVisionLine({}), null);
  assert.equal(productExtractionVisionLine(null), null);
});

test("the sizes of an advertisement are listed with their own prices", () => {
  assert.deepEqual(
    productExtractionVariants({
      variants: [
        {
          label: "6 فتحات",
          price: "9000",
          priceLabel: "9,000 ريال يمني",
          quote: "ابو 6 خانات ب 9000 رياال",
        },
        { label: "8 فتحات", price: "10500", priceLabel: "10,500 ريال يمني" },
        { label: "6 فتحات", price: "9500" },
        { label: "", price: "1" },
        { price: "2" },
        null,
      ],
    }),
    [
      {
        label: "6 فتحات",
        price: "9000",
        priceLabel: "9,000 ريال يمني",
        quote: "ابو 6 خانات ب 9000 رياال",
      },
      {
        label: "8 فتحات",
        price: "10500",
        priceLabel: "10,500 ريال يمني",
        quote: null,
      },
    ],
  );
  assert.deepEqual(productExtractionVariants({}), []);
  assert.deepEqual(productExtractionVariants(null), []);
});

test("the notice after a reprocess says what was actually armed", () => {
  assert.equal(
    productExtractionReprocessNotice([
      { queued: true, reopened: 3, created: 1 },
    ]).tone,
    "success",
  );
  assert.match(
    productExtractionReprocessNotice([
      { queued: true, reopened: 3, created: 1 },
    ]).message,
    /4/,
    "the merchant is told how many messages went back to the queue",
  );
  // The case that read as success for days: the server answered 202 and armed
  // nothing, because the group had already been read at this ruleset version.
  const covered = productExtractionReprocessNotice([
    { queued: false, reopened: 0, created: 0 },
  ]);
  assert.equal(covered.tone, "info");
  assert.match(covered.title, /لم تبدأ/);
  // A job that nobody polls is not a request that will be served.
  const parked = productExtractionReprocessNotice([
    { queued: true, reopened: 2, workerEnabled: false },
  ]);
  assert.equal(parked.tone, "info");
  assert.match(parked.message, /الطابور|عامل الاستخراج/);
  // A bulk decision is only a success if some group was armed.
  const bulk = productExtractionReprocessNotice([
    { queued: false, reopened: 0, created: 0 },
    { queued: true, reopened: 2, created: 0 },
  ]);
  assert.equal(bulk.tone, "success");
  assert.equal(bulk.title, "أُعيدت الرسائل إلى التحليل");
  // One row re-armed is not a bulk action: the notice counts what happened.
  assert.equal(
    productExtractionReprocessNotice([{ queued: true, reopened: 1 }]).title,
    "أُعيدت الرسالة إلى التحليل",
  );
});

test("a fact is shown with the label of its kind, and marked without a quote", () => {
  const lines = productExtractionFactLines({
    features: [
      { value: "12 رأس تدليك", verified: true },
      { value: "شاحن سريع", verified: false },
    ],
    specifications: [{ value: "مقاومة للماء IPX7", verified: true }],
    accessories: [],
  });
  assert.deepEqual(
    lines.map((line) => line.text),
    ["مزايا: 12 رأس تدليك", "مزايا: شاحن سريع", "مواصفات: مقاومة للماء IPX7"],
  );
  assert.deepEqual(
    lines.map((line) => line.verified),
    [true, false, true],
    "the unverified lead is the one a publication must not repeat",
  );
  assert.equal(productExtractionFactLines(undefined).length, 0);
  assert.equal(
    productExtractionFactLines({ features: "not a list" }).length,
    0,
  );
  assert.equal(
    productExtractionFactLines({ features: [{ value: "  " }] }).length,
    0,
  );
});

test("compare matching written SKU and name across sources without merging or treating buyer quotes as offers", async () => {
  const { comparableOffers } =
    await import("./product-extraction-card-copy.ts");
  const row = (id, priceLabel, source = id) => ({
    id,
    classification: "product",
    status: "review",
    senderRole: "unknown",
    sources: [
      { text: "فرامة SK-7020", groupName: source, supplierKey: source },
    ],
    extractedData: { name: "فرامة", sku: "SK-7020", priceLabel },
  });
  const result = comparableOffers([
    row("a", "10000 ريال"),
    row("b", "9500 ريال"),
    row("c", "8000", "b"),
    { ...row("d", "10"), senderRole: "customer" },
    { ...row("x", "10"), sources: [{ supplierKey: "x", text: "فرامة" }] },
  ]);
  assert.deepEqual(result.get("a"), ["b: 9500 ريال"]);
  assert.deepEqual(result.get("b"), ["a: 10000 ريال"]);
  assert.equal(result.has("d"), false);
  assert.equal(result.has("x"), false);
});

test("a missing price explains itself, and points at unread photos when they exist", () => {
  // A price was extracted: nothing to explain.
  assert.equal(missingPriceHint({ priceLabel: "2,750 ريال" }), null);
  assert.equal(missingPriceHint({ price: "2750" }), null);
  // No price, and photos went unread: the number may not have been seen yet.
  assert.match(
    missingPriceHint({
      priceLabel: null,
      vision_images: { sent: 4, stored: 4, used: 2, unread: 2 },
    }),
    /لم تُقرأ بعد/,
  );
  // No price and everything was read: it was never written.
  assert.equal(
    missingPriceHint({
      priceLabel: null,
      vision_images: { used: 3, unread: 0 },
    }),
    "السعر غير مستخرج من هذه الرسالة.",
  );
  assert.equal(
    missingPriceHint({ price: null }),
    "السعر غير مستخرج من هذه الرسالة.",
  );
});

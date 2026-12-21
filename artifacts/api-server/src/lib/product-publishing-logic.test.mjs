import assert from "node:assert/strict";
import test from "node:test";
import {
  buildProductPublicationMatrix,
  samePublicationMatrix,
  describeInFlightPublications,
  inFlightPublicationPairs,
  composeProductPostBody,
  isProductPublicationActionRequired,
  isVerifiedActiveProduct,
} from "./product-publishing-logic.ts";

test("only active products with a verification timestamp are publishable", () => {
  const verifiedAt = new Date("2026-11-08T10:00:00.000Z");
  assert.equal(isVerifiedActiveProduct({ status: "active", verifiedAt }), true);
  assert.equal(isVerifiedActiveProduct({ status: "draft", verifiedAt }), false);
  assert.equal(
    isVerifiedActiveProduct({ status: "active", verifiedAt: null }),
    false,
  );
  assert.equal(isVerifiedActiveProduct(null), false);
});

test("builds an independent post job for every product and selected account", () => {
  assert.deepEqual(
    buildProductPublicationMatrix(
      ["product-1", "product-2", "product-1"],
      [
        { channel: "facebook", accountId: "page-1" },
        { channel: "instagram", accountId: "instagram-1" },
      ],
    ),
    [
      { productId: "product-1", channel: "facebook", accountId: "page-1" },
      {
        productId: "product-1",
        channel: "instagram",
        accountId: "instagram-1",
      },
      { productId: "product-2", channel: "facebook", accountId: "page-1" },
      {
        productId: "product-2",
        channel: "instagram",
        accountId: "instagram-1",
      },
    ],
  );
});

test("composes platform copy only from saved product facts", () => {
  assert.equal(
    composeProductPostBody({
      name: "خلاط",
      description: "سرعتان",
      price: "25.00",
      currency: "SAR",
      availability: "in_stock",
    }),
    "خلاط\nسرعتان\n25 ريال سعودي\nمتوفر",
  );
});

test("says the title once when the description already opens with it", () => {
  // The old shape of an extracted product: the description is the literal
  // advertisement, and its first line is the title the composer prepended.
  assert.equal(
    composeProductPostBody({
      name: "دواليب تخزين ملابس الاطفال",
      description: [
        "دواليب تخزين ملابس الاطفال البلاستيك المتين المزود باطار من الحديد الفولاذ.",
        "الدولاب طربال قوي قابل للفك والتركيب.",
      ].join("\n"),
      price: null,
      currency: null,
      availability: "in_stock",
    }),
    [
      "دواليب تخزين ملابس الاطفال البلاستيك المتين المزود باطار من الحديد الفولاذ.",
      "الدولاب طربال قوي قابل للفك والتركيب.",
      "متوفر",
    ].join("\n"),
  );
  // A description that does not open with the name keeps the name line.
  assert.equal(
    composeProductPostBody({
      name: "خلاط",
      description: "سرعتان",
      price: null,
      currency: null,
      availability: "unknown",
    }),
    "خلاط\nسرعتان",
  );
});

test("says the price once when the description already states it", () => {
  assert.equal(
    composeProductPostBody({
      name: "خزانة ملابس",
      description: "خزانة ملابس\nفقط ابو 8 خانات 10500 ريال",
      price: "10500.00",
      currency: "YER",
      availability: "in_stock",
    }),
    "خزانة ملابس\nفقط ابو 8 خانات 10500 ريال\nمتوفر",
  );
  // A number that is not written as a price («12 قطعة») does not stand in for
  // the price line, and a different price in the text does not either.
  assert.equal(
    composeProductPostBody({
      name: "طقم مطبخ",
      description: "مجموعة من 12 قطعة",
      price: "3500",
      currency: "YER",
      availability: "unknown",
    }),
    "طقم مطبخ\nمجموعة من 12 قطعة\n3,500 ريال يمني",
  );
});

test("marks known content/account blockers for user action", () => {
  assert.equal(
    isProductPublicationActionRequired("PRODUCT_NOT_AVAILABLE"),
    true,
  );
  assert.equal(
    isProductPublicationActionRequired("INSTAGRAM_MEDIA_REQUIRED"),
    true,
  );
  assert.equal(
    isProductPublicationActionRequired("FACEBOOK_NO_SUPPORTED_MEDIA"),
    true,
  );
  assert.equal(isProductPublicationActionRequired("META_HTTP_429"), false);
  // A WhatsApp bundle that needs human review is an action, not a retry:
  // republishing the same bundle produces the same conflict.
  assert.equal(
    isProductPublicationActionRequired("WHATSAPP_BUNDLE_REVIEW_REQUIRED"),
    true,
  );
});

test("a post text the merchant must fix is an action, not a retry", () => {
  // The queue marks these action_required: retrying the same text produces the
  // same refusal, and a retry that burns attempts hides the real message.
  assert.equal(
    isProductPublicationActionRequired("PRODUCT_POST_TEXT_TOO_LONG"),
    true,
  );
  assert.equal(
    isProductPublicationActionRequired("PRODUCT_POST_TEXT_PRICE_MISMATCH"),
    true,
  );
  assert.equal(
    isProductPublicationActionRequired("PRODUCT_POST_TEXT_REQUIRED"),
    true,
  );
  assert.equal(
    isProductPublicationActionRequired(
      "PRODUCT_POST_TEXT_AVAILABILITY_MISMATCH",
    ),
    true,
  );
  assert.equal(
    isProductPublicationActionRequired("PRODUCT_POST_TEXT_TOO_LONG_X"),
    false,
  );
  assert.equal(isProductPublicationActionRequired("META_HTTP_500"), false);
});

test("incomplete product fields are a merchant action, not a retry", () => {
  assert.equal(
    isProductPublicationActionRequired("PRODUCT_FIELDS_INCOMPLETE"),
    true,
  );
  assert.equal(
    isProductPublicationActionRequired("PRODUCT_POST_CONTENT_REQUIRED"),
    false,
  );
  assert.equal(
    isProductPublicationActionRequired("PRODUCT_FIELDS_INCOMPLETE_X"),
    false,
  );
});

test("an in-flight pair is recognised without trusting the caller's request key", () => {
  const matrix = buildProductPublicationMatrix(
    ["product-1", "product-2"],
    [
      { channel: "facebook", accountId: "page-1" },
      { channel: "instagram", accountId: "instagram-1" },
    ],
  );

  assert.deepEqual(
    inFlightPublicationPairs(matrix, [
      {
        productId: "product-1",
        channel: "facebook",
        accountId: "page-1",
        status: "queued",
      },
      {
        productId: "product-2",
        channel: "facebook",
        accountId: "page-1",
        status: "processing",
      },
      // Same product, a different page: that is different work.
      {
        productId: "product-2",
        channel: "facebook",
        accountId: "page-2",
        status: "processing",
      },
      // Already finished: a new post is a new request, not a duplicate.
      {
        productId: "product-1",
        channel: "instagram",
        accountId: "instagram-1",
        status: "published",
      },
      {
        productId: "product-1",
        channel: "instagram",
        accountId: "instagram-1",
        status: "failed",
      },
      {
        productId: "product-1",
        channel: "instagram",
        accountId: "instagram-1",
        status: "action_required",
      },
    ]),
    [
      { productId: "product-1", channel: "facebook", accountId: "page-1" },
      { productId: "product-2", channel: "facebook", accountId: "page-1" },
    ],
  );
});

test("nothing is in flight when the queue holds no live job", () => {
  const matrix = buildProductPublicationMatrix(
    ["product-1"],
    [{ channel: "instagram", accountId: "instagram-1" }],
  );

  assert.deepEqual(inFlightPublicationPairs(matrix, []), []);
  assert.deepEqual(
    inFlightPublicationPairs(matrix, [
      {
        productId: "product-1",
        channel: "instagram",
        accountId: "instagram-1",
        status: "published",
      },
    ]),
    [],
  );
});

test("a name that is only a prefix of a longer word does not swallow the title", () => {
  // «رف» opening «رفوف الحمّام» shares letters, not words. Dropping the title
  // line there would publish a post with no product name at all.
  assert.equal(
    composeProductPostBody({
      name: "رف",
      description: "رفوف الحمّام ثلاثة طوابق",
      price: null,
      currency: null,
      availability: "in_stock",
    }),
    "رف\nرفوف الحمّام ثلاثة طوابق\nمتوفر",
  );
  assert.equal(
    composeProductPostBody({
      name: "رف",
      description: "رف الحمّام ثلاثة طوابق",
      price: null,
      currency: null,
      availability: "unknown",
    }),
    "رف الحمّام ثلاثة طوابق",
  );
});

test("the in-flight refusal names the products and channels to wait for", () => {
  const names = new Map([
    ["product-1", "رف الحمّام"],
    ["product-2", "منظم الأدراج"],
  ]);
  // One product on two channels is one clause; the order channels are first seen
  // in decides the order they are listed.
  assert.equal(
    describeInFlightPublications(
      [
        { productId: "product-1", channel: "instagram" },
        { productId: "product-1", channel: "facebook" },
        { productId: "product-2", channel: "facebook" },
      ],
      names,
    ),
    "«رف الحمّام» على إنستغرام وفيسبوك، و«منظم الأدراج» على فيسبوك",
  );
  // A repeated pair never repeats a word.
  assert.equal(
    describeInFlightPublications(
      [
        { productId: "product-1", channel: "facebook" },
        { productId: "product-1", channel: "facebook" },
      ],
      names,
    ),
    "«رف الحمّام» على فيسبوك",
  );
  // A product the caller did not name still reads as a sentence.
  assert.equal(
    describeInFlightPublications(
      [{ productId: "gone", channel: "instagram" }],
      names,
    ),
    "«منتج» على إنستغرام",
  );
});

test("expired tokens, missing publish scopes and over-limit IG captions require merchant action", async () => {
  const {
    isProductPublicationActionRequired,
    isProductPublicationRetryable,
    isProductPublicationTransient,
    productPublicationBackoffMs,
  } = await import("./product-publishing-logic.ts");
  assert.equal(
    isProductPublicationActionRequired("META_ACCESS_TOKEN_EXPIRED"),
    true,
  );
  assert.equal(
    isProductPublicationActionRequired(
      "META_PUBLISH_PERMISSION_MISSING:pages_manage_posts",
    ),
    true,
  );
  assert.equal(
    isProductPublicationActionRequired("INSTAGRAM_CAPTION_TOO_LONG"),
    true,
  );
  assert.equal(
    isProductPublicationActionRequired("INSTAGRAM_ACCOUNT_NOT_CONNECTED"),
    true,
  );
  assert.equal(
    isProductPublicationActionRequired("SUBSCRIPTION_LIMIT_REACHED:posts"),
    true,
  );
  assert.equal(isProductPublicationActionRequired("META_HTTP_500"), false);

  // action_required can be retried once fixed, except uncertain outcomes / quota exhaustion.
  assert.equal(
    isProductPublicationRetryable({
      status: "action_required",
      lastError: "META_ACCESS_TOKEN_EXPIRED",
    }),
    true,
  );
  assert.equal(
    isProductPublicationRetryable({
      status: "action_required",
      lastError: "PUBLISH_RESULT_UNCERTAIN",
    }),
    false,
  );
  assert.equal(
    isProductPublicationRetryable({
      status: "failed",
      lastError: "SUBSCRIPTION_LIMIT_REACHED:posts",
    }),
    false,
  );
  assert.equal(
    isProductPublicationRetryable({ status: "published", lastError: null }),
    false,
  );

  // Never auto-retry `unknown` (may already be live on Meta).
  assert.equal(
    isProductPublicationTransient({
      status: "unknown",
      reason: "META_GRAPH_NETWORK_FAILED:media_publish",
    }),
    false,
  );
  assert.equal(
    isProductPublicationTransient({ status: "failed", transient: true }),
    true,
  );
  assert.equal(
    isProductPublicationTransient({
      status: "failed",
      reason: "INSTAGRAM_MEDIA_PROCESSING_TIMEOUT",
    }),
    true,
  );
  assert.equal(
    isProductPublicationTransient({
      status: "failed",
      reason: "META_ACCESS_TOKEN_EXPIRED",
    }),
    false,
  );
  assert.equal(productPublicationBackoffMs(1), 30_000);
  assert.equal(productPublicationBackoffMs(2), 60_000);
  assert.equal(productPublicationBackoffMs(3), 120_000);
});

test("an idempotency key identifies one exact publication matrix", () => {
  const a = { productId: "p1", channel: "facebook", accountId: "a" };
  const b = { productId: "p2", channel: "instagram", accountId: "b" };
  assert.equal(samePublicationMatrix([a, b], [b, a]), true);
  assert.equal(samePublicationMatrix([a, b], [a]), false);
  assert.equal(
    samePublicationMatrix([a, b], [a, { ...b, accountId: "other" }]),
    false,
  );
  assert.equal(samePublicationMatrix([a, a], [a, a]), false);
});

test("legacy duplicates and quota-paused jobs cannot be retried blindly", async () => {
  const { isProductPublicationRetryable } =
    await import("./product-publishing-logic.ts");
  assert.equal(
    isProductPublicationRetryable({
      status: "action_required",
      lastError: "PRODUCT_PUBLICATION_DUPLICATE_IN_FLIGHT",
    }),
    false,
  );
  assert.equal(
    isProductPublicationRetryable({
      status: "failed",
      lastError: "SUBSCRIPTION_LIMIT_REACHED:posts",
    }),
    false,
  );
});

test("uncertain provider results use a stable marker while preserving resolved results", async () => {
  const { publicationJobFailureReason, publicationOutcomeUncertain } =
    await import("./product-publishing-logic.ts");
  assert.equal(
    publicationJobFailureReason({
      status: "unknown",
      reason: "META_RESPONSE_MISSING_POST_ID",
    }),
    "PUBLISH_RESULT_UNCERTAIN",
  );
  assert.equal(
    publicationJobFailureReason({
      status: "failed",
      reason: "META_ACCOUNT_NOT_CONNECTED",
    }),
    "META_ACCOUNT_NOT_CONNECTED",
  );
  assert.equal(
    publicationOutcomeUncertain({
      channel: "facebook",
      lastError: "NETWORK",
      publishResults: { facebook: { status: "unknown" } },
    }),
    true,
  );
  assert.equal(
    publicationOutcomeUncertain({
      channel: "facebook",
      lastError: "PUBLISH_RESULT_UNCERTAIN",
      publishResults: { facebook: { status: "failed" } },
    }),
    false,
  );
  assert.equal(
    publicationOutcomeUncertain({
      channel: "facebook",
      lastError: "PUBLISH_RESULT_UNCERTAIN",
      publishResults: null,
    }),
    true,
  );
});

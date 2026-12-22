import assert from "node:assert/strict";
import { test } from "node:test";

import { matchMetaAutoReplyProduct } from "./meta-auto-reply.ts";
import { planDeliveryOrderUpdate } from "./order-validation.ts";
import { resolveVisionGroupingMaxQuotaShare } from "./metered-ai-provider.ts";
import {
  isRetryableThumbnailError,
  thumbnailErrorCode,
  thumbnailNextState,
  THUMBNAIL_MAX_ATTEMPTS,
} from "./whatsapp-thumbnail-policy.ts";
import {
  buildProductDeepLink,
  extractExactSkuMentionSet,
  extractLookupSkuCandidates,
  formatProductLabel,
  planOrderCreationRecovery,
  shouldMatchProductInMessage,
} from "./order-intake-policy.ts";
import {
  isMetaPermissionSendError,
  isTransientMetaSendError,
  isTransientWhatsAppSendError,
  orderConfirmationRetryDelayMs,
} from "./order-confirmation-policy.ts";
import { EvolutionApiError } from "./whatsapp-evolution.ts";
import { MetaInboxGraphError } from "./meta-inbox-graph.ts";
import { runWorkerPass } from "./app-worker-pass.ts";
import {
  extractWebhookInstanceName,
  parseDeadLetterReplayInput,
  resolveWebhookDlqRetentionDays,
} from "./whatsapp-webhook-inbox-policy.ts";
import {
  mediaRowHasPurgeableBinary,
  resolveGroupMediaRetentionDays,
  unreferencedStoragePaths,
} from "./whatsapp-media-retention-policy.ts";
import {
  formatBuyerOrderProgressMessage,
  shouldNotifyBuyerForDeliveryEvent,
  shouldNotifyBuyerForOrderEvent,
} from "./order-buyer-notifications-policy.ts";

test("Finding 2: multi-size SKU 23505 with size words matches exact SKU instead of locking out on ties", () => {
  const products = [
    {
      id: "p1",
      name: "فستان سهرة",
      sku: "23505",
      aliases: [],
      description: "متوفر مقاسات 38 40 42",
    },
    {
      id: "p2",
      name: "فستان يومي",
      sku: "23506",
      aliases: [],
      description: "متوفر مقاس 42",
    },
    {
      id: "p3",
      name: "عباية كلاسيك",
      sku: "AB-12",
      aliases: [],
      description: "جميع المقاسات",
    },
  ];
  assert.equal(
    matchMetaAutoReplyProduct(products, "أريد طلب ٢٣٥٠٥ مقاس 42")?.id,
    "p1",
  );
  assert.equal(
    matchMetaAutoReplyProduct(products, "كم سعر الموديل AB-12 مقاس L")?.id,
    "p3",
  );
  // Bare size 42 alone is not treated as an exact SKU.
  assert.equal(extractExactSkuMentionSet("مقاس 42").has("42"), false);
  assert.equal(extractExactSkuMentionSet("كود: 42").has("42"), true);
  assert.deepEqual(extractLookupSkuCandidates("بشتري #23505"), ["23505"]);
});

test("Finding 4: delivered completes shipped orders; returned restocks once and redispatch re-ships", () => {
  assert.deepEqual(
    planDeliveryOrderUpdate({
      orderStatus: "shipped",
      inventoryReserved: false,
      currentDeliveryStatus: "in_transit",
      nextDeliveryStatus: "delivered",
      wasRestockedOnReturn: false,
    }),
    {
      kind: "complete",
      nextOrderStatus: "completed",
      inventoryReserved: false,
      movement: null,
    },
  );
  const restock = planDeliveryOrderUpdate({
    orderStatus: "completed",
    inventoryReserved: false,
    currentDeliveryStatus: "delivered",
    nextDeliveryStatus: "returned",
    wasRestockedOnReturn: false,
  });
  assert.deepEqual(restock, {
    kind: "cancel_restock",
    nextOrderStatus: "cancelled",
    inventoryReserved: false,
    movement: "return",
  });
  // Repeating the same delivery status is a no-op (never double-restock).
  assert.deepEqual(
    planDeliveryOrderUpdate({
      orderStatus: "cancelled",
      inventoryReserved: false,
      currentDeliveryStatus: "returned",
      nextDeliveryStatus: "returned",
      wasRestockedOnReturn: true,
    }),
    { kind: "none" },
  );
  assert.deepEqual(
    planDeliveryOrderUpdate({
      orderStatus: "cancelled",
      inventoryReserved: false,
      currentDeliveryStatus: "returned",
      nextDeliveryStatus: "ready",
      wasRestockedOnReturn: true,
    }),
    {
      kind: "reship",
      nextOrderStatus: "shipped",
      inventoryReserved: false,
      movement: "shipment",
    },
  );
  assert.deepEqual(
    planDeliveryOrderUpdate({
      orderStatus: "confirmed",
      inventoryReserved: true,
      currentDeliveryStatus: "failed",
      nextDeliveryStatus: "returned",
      wasRestockedOnReturn: false,
    }),
    {
      kind: "cancel_release",
      nextOrderStatus: "cancelled",
      inventoryReserved: false,
      movement: "release",
    },
  );
  assert.deepEqual(
    planDeliveryOrderUpdate({
      orderStatus: "cancelled",
      inventoryReserved: false,
      currentDeliveryStatus: "returned",
      nextDeliveryStatus: "ready",
      wasRestockedOnReturn: false,
    }),
    {
      kind: "rereserve",
      nextOrderStatus: "confirmed",
      inventoryReserved: true,
      movement: "reservation",
    },
  );
});

test("Finding 5: vision grouping AI quota share is clamped and defaults to 20%", () => {
  assert.equal(resolveVisionGroupingMaxQuotaShare({}), 0.2);
  assert.equal(
    resolveVisionGroupingMaxQuotaShare({
      AI_VISION_GROUPING_MAX_QUOTA_SHARE: "0.35",
    }),
    0.35,
  );
  assert.equal(
    resolveVisionGroupingMaxQuotaShare({
      AI_VISION_GROUPING_MAX_QUOTA_SHARE: "5",
    }),
    1,
  );
  assert.equal(
    resolveVisionGroupingMaxQuotaShare({
      AI_VISION_GROUPING_MAX_QUOTA_SHARE: "-1",
    }),
    0,
  );
  assert.equal(
    resolveVisionGroupingMaxQuotaShare({
      AI_VISION_GROUPING_MAX_QUOTA_SHARE: "oops",
    }),
    0.2,
  );
});

test("Finding 6: thumbnail failures retry transient errors with backoff and stop on permanent errors or cap", () => {
  assert.equal(
    thumbnailErrorCode(
      new Error("Input buffer contains unsupported image format"),
    ),
    "MEDIA_THUMBNAIL_DECODE_FAILED",
  );
  assert.equal(
    isRetryableThumbnailError(
      new Error("Input buffer contains unsupported image format"),
    ),
    false,
  );
  assert.equal(
    isRetryableThumbnailError(
      Object.assign(new Error("gone"), { code: "ENOENT" }),
    ),
    false,
  );
  assert.equal(
    isRetryableThumbnailError(new Error("MEDIA_SOURCE_UNAVAILABLE")),
    false,
  );
  assert.equal(
    isRetryableThumbnailError(new Error("SUPABASE_STORAGE_READ_HTTP_404")),
    false,
  );
  assert.equal(
    isRetryableThumbnailError(new Error("SUPABASE_STORAGE_READ_HTTP_503")),
    true,
  );
  assert.equal(isRetryableThumbnailError(new TypeError("fetch failed")), true);
  assert.equal(
    isRetryableThumbnailError(
      Object.assign(new Error("aborted"), { name: "TimeoutError" }),
    ),
    true,
  );

  const now = new Date("2026-12-04T12:00:00Z");
  const first = thumbnailNextState({
    attempts: 1,
    error: new Error("SUPABASE_STORAGE_READ_HTTP_503"),
    now,
  });
  assert.equal(first.done, false);
  assert.equal(first.nextAttemptAt.getTime() - now.getTime(), 30_000);
  const second = thumbnailNextState({
    attempts: 2,
    error: new Error("SUPABASE_STORAGE_READ_HTTP_503"),
    now,
  });
  assert.equal(second.nextAttemptAt.getTime() - now.getTime(), 5 * 60_000);
  const third = thumbnailNextState({
    attempts: THUMBNAIL_MAX_ATTEMPTS,
    error: new Error("SUPABASE_STORAGE_READ_HTTP_503"),
    now,
  });
  assert.deepEqual(third, {
    done: true,
    thumbnailPath: "failed",
    nextAttemptAt: null,
  });
  assert.deepEqual(
    thumbnailNextState({
      attempts: 1,
      error: new Error("MEDIA_SOURCE_UNAVAILABLE"),
      now,
    }),
    { done: true, thumbnailPath: "failed", nextAttemptAt: null },
  );
});

test("Finding 7: awaiting buyer fields does not hijack productId; INSUFFICIENT_STOCK keeps product and asks quantity", () => {
  assert.equal(
    shouldMatchProductInMessage({
      awaitingField: "address",
      isNewOrder: false,
      text: "شارع حدة بجانب متجر المشط",
    }),
    false,
  );
  assert.equal(
    shouldMatchProductInMessage({
      awaitingField: "name",
      isNewOrder: false,
      text: "أحمد الساعات",
    }),
    false,
  );
  assert.equal(
    shouldMatchProductInMessage({
      awaitingField: "address",
      isNewOrder: false,
      text: "المنتج: مشط حراري",
    }),
    true,
  );
  assert.equal(
    shouldMatchProductInMessage({
      awaitingField: "product",
      isNewOrder: false,
      text: "مشط حراري",
    }),
    true,
  );

  const stock = planOrderCreationRecovery("INSUFFICIENT_STOCK", {
    availableQuantity: 2,
  });
  assert.equal(stock.awaitingField, "quantity");
  assert.equal(stock.clearProduct, false);
  assert.equal(stock.clearQuantity, true);
  assert.match(stock.replyText, /2/);

  const gone = planOrderCreationRecovery("PRODUCT_UNAVAILABLE");
  assert.equal(gone.awaitingField, "product");
  assert.equal(gone.clearProduct, true);

  const price = planOrderCreationRecovery("INVALID_PRODUCT_PRICE");
  assert.equal(price.clearProduct, false);
  assert.equal(price.clearQuantity, false);
});

test("Finding 13: SKU labels and HTTPS storefront deep links", () => {
  assert.equal(
    formatProductLabel("فستان سهرة", "23505"),
    "فستان سهرة (كود: 23505)",
  );
  assert.equal(formatProductLabel("فستان سهرة", null), "فستان سهرة");
  assert.equal(
    buildProductDeepLink({
      sku: "23505",
      productId: "p1",
      env: { PUBLIC_STOREFRONT_URL: "https://shop.example/" },
    }),
    "https://shop.example/products/23505",
  );
  assert.equal(
    buildProductDeepLink({
      sku: null,
      productId: "p1",
      env: { PUBLIC_STOREFRONT_URL: "http://insecure.example" },
    }),
    null,
  );
  assert.equal(shouldNotifyBuyerForOrderEvent("shipped"), true);
  assert.equal(shouldNotifyBuyerForOrderEvent("preparing"), false);
  assert.equal(shouldNotifyBuyerForDeliveryEvent("delivered"), true);
  assert.equal(shouldNotifyBuyerForDeliveryEvent("returned"), true);
  const shipped = formatBuyerOrderProgressMessage({
    kind: "shipped",
    orderNumber: "ORD-9",
    trackingNumber: "TRK1",
    deliveryProvider: "البرق",
  });
  assert.match(shipped, /ORD-9/);
  assert.match(shipped, /TRK1/);
});

test("Finding 8: WhatsApp transient vs permanent send errors and Meta Graph 200 permission codes", () => {
  assert.equal(
    isTransientWhatsAppSendError(
      new EvolutionApiError(400, "EVOLUTION_API_REQUEST_FAILED"),
    ),
    false,
  );
  assert.equal(
    isTransientWhatsAppSendError(
      new EvolutionApiError(404, "EVOLUTION_INSTANCE_NOT_FOUND"),
    ),
    false,
  );
  assert.equal(
    isTransientWhatsAppSendError(
      new EvolutionApiError(429, "EVOLUTION_API_REQUEST_FAILED"),
    ),
    true,
  );
  assert.equal(
    isTransientWhatsAppSendError(
      new EvolutionApiError(503, "EVOLUTION_API_REQUEST_FAILED"),
    ),
    true,
  );
  assert.equal(
    isTransientWhatsAppSendError(new TypeError("fetch failed")),
    true,
  );
  assert.equal(
    isTransientWhatsAppSendError(
      Object.assign(new Error("x"), { name: "TimeoutError" }),
    ),
    true,
  );

  const graph200Permission = new MetaInboxGraphError(200, 10, false);
  assert.equal(isMetaPermissionSendError(graph200Permission), true);
  assert.equal(isTransientMetaSendError(graph200Permission), false);
  assert.equal(
    isTransientMetaSendError(new MetaInboxGraphError(200, 190, false)),
    false,
  );
  assert.equal(
    isTransientMetaSendError(
      new MetaInboxGraphError(undefined, undefined, true),
    ),
    true,
  );
  assert.equal(
    isTransientMetaSendError(new MetaInboxGraphError(500, 2, false)),
    true,
  );
  assert.equal(
    isTransientMetaSendError(new MetaInboxGraphError(400, 100, false)),
    false,
  );
  assert.deepEqual(
    [1, 2, 3].map(orderConfirmationRetryDelayMs),
    [10_000, 30_000, 60_000],
  );
});

test("Finding 9: startOffset rotates worker order so early slow workers cannot starve tail workers", async () => {
  let clock = 0;
  const now = () => clock;
  const ran = [];
  const definitions = ["first", "second", "third"].map((name) => ({
    name,
    intervalMs: 0,
    enabled: () => true,
    run: async () => {
      ran.push(name);
      clock += 15;
    },
  }));
  const pass1 = await runWorkerPass({
    definitions,
    budgetMs: 20,
    now,
    startOffset: 0,
  });
  assert.deepEqual(ran, ["first", "second"]);
  assert.deepEqual(pass1.deferred, ["third"]);

  clock = 0;
  ran.length = 0;
  const pass2 = await runWorkerPass({
    definitions,
    budgetMs: 20,
    now,
    startOffset: 2,
  });
  assert.deepEqual(ran, ["third", "first"]);
  assert.deepEqual(pass2.deferred, ["second"]);
});

test("Finding 10: DLQ retention bounds, instance extraction and strict replay input", () => {
  assert.equal(resolveWebhookDlqRetentionDays({}), 14);
  assert.equal(
    resolveWebhookDlqRetentionDays({
      WHATSAPP_WEBHOOK_DLQ_RETENTION_DAYS: "90",
    }),
    30,
  );
  assert.equal(
    resolveWebhookDlqRetentionDays({
      WHATSAPP_WEBHOOK_DLQ_RETENTION_DAYS: "0",
    }),
    14,
  );
  assert.equal(
    extractWebhookInstanceName({
      instance: " shop-1 ",
      event: "messages.upsert",
    }),
    "shop-1",
  );
  assert.equal(
    extractWebhookInstanceName({ instance: { instanceName: "shop-2" } }),
    "shop-2",
  );
  assert.equal(extractWebhookInstanceName("bad"), null);
  const key = "a".repeat(64);
  assert.deepEqual(parseDeadLetterReplayInput({ deliveryKeys: [key] }), {
    deliveryKeys: [key],
  });
  assert.deepEqual(parseDeadLetterReplayInput({ instanceName: "shop-1" }), {
    instanceName: "shop-1",
  });
  assert.equal(parseDeadLetterReplayInput({ deliveryKeys: [key, key] }), null);
  assert.equal(parseDeadLetterReplayInput({ deliveryKeys: ["short"] }), null);
  assert.equal(
    parseDeadLetterReplayInput({
      deliveryKeys: Array.from({ length: 51 }, () => key),
    }),
    null,
  );
  assert.equal(parseDeadLetterReplayInput({}), null);
});

test("Finding 12: shared content-addressed objects survive while another row references them", () => {
  assert.equal(resolveGroupMediaRetentionDays({}), 180);
  assert.equal(
    resolveGroupMediaRetentionDays({
      WHATSAPP_GROUP_MEDIA_RETENTION_DAYS: "5",
    }),
    180,
  );
  assert.equal(
    resolveGroupMediaRetentionDays({
      WHATSAPP_GROUP_MEDIA_RETENTION_DAYS: "60",
    }),
    60,
  );
  assert.deepEqual(
    unreferencedStoragePaths(
      ["a", "b", "a", "", null, "failed"],
      new Set(["b"]),
    ),
    ["a"],
  );
});

test("Finding 12b: retention purge sees binaries left behind on failed rows", () => {
  // A stored row with a path is the classic purge candidate.
  assert.equal(
    mediaRowHasPurgeableBinary({
      downloadStatus: "stored",
      storagePath: "p.jpg",
    }),
    true,
  );
  // A failed row whose main path was cleared can still own a thumbnail.
  assert.equal(
    mediaRowHasPurgeableBinary({
      downloadStatus: "failed",
      storagePath: "",
      thumbnailPath: "thumb_p.jpg",
    }),
    true,
  );
  // A failed row with a surviving main path (partial write) is purgeable too.
  assert.equal(
    mediaRowHasPurgeableBinary({
      downloadStatus: "failed",
      storagePath: "p.jpg",
    }),
    true,
  );
  // In-flight rows belong to the download worker, never the purge.
  assert.equal(
    mediaRowHasPurgeableBinary({
      downloadStatus: "pending",
      storagePath: "p.jpg",
    }),
    false,
  );
  assert.equal(
    mediaRowHasPurgeableBinary({
      downloadStatus: "downloading",
      storagePath: null,
      thumbnailPath: "thumb_p.jpg",
    }),
    false,
  );
  // Nothing stored anywhere: nothing to free.
  assert.equal(
    mediaRowHasPurgeableBinary({
      downloadStatus: "failed",
      storagePath: "",
      thumbnailPath: null,
    }),
    false,
  );
});

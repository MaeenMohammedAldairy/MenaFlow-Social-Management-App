import assert from "node:assert/strict";
import test from "node:test";
import {
  encodeWhatsAppWebhookDelivery,
  isWebhookInboxDeliveryExhausted,
  webhookInboxRetrySeconds,
  WEBHOOK_INBOX_MAX_ATTEMPTS,
} from "./whatsapp-webhook-inbox-policy.ts";

test("transport credentials are omitted and do not affect delivery identity", () => {
  const envelope = {
    event: "messages.upsert",
    instance: "shops",
    data: { key: { id: "1" } },
  };
  const first = encodeWhatsAppWebhookDelivery({
    ...envelope,
    api_key: "not-stored",
    Authorization: "also-not-stored",
  });
  const second = encodeWhatsAppWebhookDelivery({
    ...envelope,
    apikey: "rotated",
  });
  assert.deepEqual(first, second);
  assert.deepEqual(JSON.parse(first.serialized), envelope);
});

test("distinct versions of a message and distinct batches do not deduplicate", () => {
  const encode = (data) =>
    encodeWhatsAppWebhookDelivery({
      event: "messages.upsert",
      instance: "shops",
      data,
    }).deliveryKey;
  const message = { key: { id: "1" }, message: { conversation: "ساعة" } };
  const changed = { ...message, message: { conversation: "ساعة ٢٥٠٠" } };
  assert.notEqual(encode(message), encode(changed));
  assert.notEqual(encode([message]), encode([message, changed]));
});

test("retries back off but never wait over fifteen minutes", () => {
  assert.deepEqual(
    [1, 2, 3, 4, 100].map(webhookInboxRetrySeconds),
    [5, 10, 20, 40, 900],
  );
});

test("stops retrying deliveries once they reach the max attempt cap", () => {
  assert.equal(isWebhookInboxDeliveryExhausted(1), false);
  assert.equal(
    isWebhookInboxDeliveryExhausted(WEBHOOK_INBOX_MAX_ATTEMPTS - 1),
    false,
  );
  assert.equal(
    isWebhookInboxDeliveryExhausted(WEBHOOK_INBOX_MAX_ATTEMPTS),
    true,
  );
  assert.equal(
    isWebhookInboxDeliveryExhausted(WEBHOOK_INBOX_MAX_ATTEMPTS + 1),
    true,
  );
});

test("canonicalizes key ordering recursively for both serialized payload and deliveryKey", () => {
  const first = encodeWhatsAppWebhookDelivery({
    instance: "shops",
    event: "messages.upsert",
    data: {
      message: { conversation: "ساعة", extra: { b: 2, a: 1 } },
      key: { remoteJid: "g@g.us", id: "m1" },
    },
  });
  const second = encodeWhatsAppWebhookDelivery({
    data: {
      key: { id: "m1", remoteJid: "g@g.us" },
      message: { extra: { a: 1, b: 2 }, conversation: "ساعة" },
    },
    event: "messages.upsert",
    instance: "shops",
  });
  assert.equal(first.deliveryKey, second.deliveryKey);
  assert.equal(first.serialized, second.serialized);
  assert.match(first.deliveryKey, /^[a-f0-9]{64}$/);
});

test("strips nested transport credentials recursively without dropping message metadata", () => {
  const encoded = encodeWhatsAppWebhookDelivery({
    event: "messages.upsert",
    instance: "shops",
    apikey: "top-secret",
    data: {
      headers: {
        Authorization: "Bearer xyz",
        "api-key": "nested-key",
        "x-trace": "keep-me",
      },
      auth: { token: "t1", secret: "s1" },
      items: [{ id: 1, api_key: "in-array", mediaKey: "keep-media-key" }],
      messageContextInfo: { messageSecret: "keep-wa-album-secret" },
    },
  });
  assert.equal(encoded.serialized.includes("top-secret"), false);
  assert.equal(encoded.serialized.includes("Bearer xyz"), false);
  assert.equal(encoded.serialized.includes("nested-key"), false);
  assert.equal(encoded.serialized.includes("in-array"), false);
  assert.equal(encoded.serialized.includes('"token"'), false);
  assert.equal(encoded.serialized.includes('"secret"'), false);
  assert.deepEqual(JSON.parse(encoded.serialized), {
    data: {
      auth: {},
      headers: { "x-trace": "keep-me" },
      items: [{ id: 1, mediaKey: "keep-media-key" }],
      messageContextInfo: { messageSecret: "keep-wa-album-secret" },
    },
    event: "messages.upsert",
    instance: "shops",
  });
});

test("excludes volatile envelope transport fields from deliveryKey only", () => {
  const first = encodeWhatsAppWebhookDelivery({
    event: "messages.upsert",
    instance: "shops",
    date_time: "2026-12-16T10:00:00Z",
    server_url: "https://evo-a.example",
    destination: "https://api-a.example/webhook",
    dateTime: "2026-12-16T10:00:00Z",
    serverUrl: "https://evo-a.example",
    data: { key: { id: "m1" }, destination: "inner-payload-field" },
  });
  const retried = encodeWhatsAppWebhookDelivery({
    event: "messages.upsert",
    instance: "shops",
    date_time: "2026-12-16T10:00:05Z",
    server_url: "https://evo-b.example",
    destination: "https://api-b.example/webhook",
    dateTime: "2026-12-16T10:00:05Z",
    serverUrl: "https://evo-b.example",
    data: { key: { id: "m1" }, destination: "inner-payload-field" },
  });
  assert.equal(first.deliveryKey, retried.deliveryKey);
  assert.notEqual(first.serialized, retried.serialized);
  assert.equal(JSON.parse(first.serialized).date_time, "2026-12-16T10:00:00Z");

  // Same field name inside `data` remains part of event identity.
  const changedInner = encodeWhatsAppWebhookDelivery({
    event: "messages.upsert",
    instance: "shops",
    data: { key: { id: "m1" }, destination: "other-inner-field" },
  });
  assert.notEqual(first.deliveryKey, changedInner.deliveryKey);

  // Different event names or instances stay distinct.
  const deleteEvent = encodeWhatsAppWebhookDelivery({
    event: "messages.delete",
    instance: "shops",
    data: { key: { id: "m1" }, destination: "inner-payload-field" },
  });
  const otherInstance = encodeWhatsAppWebhookDelivery({
    event: "messages.upsert",
    instance: "other-shop",
    data: { key: { id: "m1" }, destination: "inner-payload-field" },
  });
  assert.notEqual(first.deliveryKey, deleteEvent.deliveryKey);
  assert.notEqual(first.deliveryKey, otherInstance.deliveryKey);
});

test("handles null, undefined, undefined object properties, and rejects circular payloads", () => {
  assert.deepEqual(
    encodeWhatsAppWebhookDelivery(null),
    encodeWhatsAppWebhookDelivery(undefined),
  );
  assert.equal(
    encodeWhatsAppWebhookDelivery({ a: 1 }).deliveryKey,
    encodeWhatsAppWebhookDelivery({ a: 1, b: undefined }).deliveryKey,
  );
  const shared = { id: "shared" };
  assert.doesNotThrow(() =>
    encodeWhatsAppWebhookDelivery({ first: shared, second: shared }),
  );
  const circular = {};
  circular.self = circular;
  assert.throws(() => encodeWhatsAppWebhookDelivery(circular), TypeError);
});

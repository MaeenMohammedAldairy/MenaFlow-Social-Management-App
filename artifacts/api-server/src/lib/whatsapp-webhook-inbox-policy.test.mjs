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

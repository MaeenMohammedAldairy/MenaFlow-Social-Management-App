import assert from "node:assert/strict";
import test from "node:test";
import { serializeError } from "./logger.ts";

test("serializeError keeps type, message and stack for an Error", () => {
  const serialized = serializeError(new Error("provider rejected the request"));

  assert.equal(serialized.type, "Error");
  assert.equal(serialized.message, "provider rejected the request");
  assert.match(serialized.stack, /^Error: provider rejected the request\n/);
});

test("serializeError reports the subclass name, not just Error", () => {
  const serialized = serializeError(new TypeError("id is not a string"));

  assert.equal(serialized.type, "TypeError");
  assert.equal(serialized.message, "id is not a string");
});

test("serializeError keeps a quota refusal to one line", () => {
  // The meter throws before the provider is called, so a stack here is twenty
  // frames of async plumbing and no fault. A quota refusal logged anywhere in
  // the server must read as a billing state, not as a crash.
  const error = new Error("SUBSCRIPTION_LIMIT_REACHED:aiGenerations");
  error.name = "SubscriptionAiQuotaError";
  error.used = 24;
  error.limit = 24;

  const serialized = serializeError(error);

  assert.equal(serialized.type, "SubscriptionAiQuotaError");
  assert.equal(serialized.message, "SUBSCRIPTION_LIMIT_REACHED:aiGenerations");
  assert.equal(serialized.used, 24);
  assert.equal(serialized.limit, 24);
  assert.equal("stack" in serialized, false);
});

test("a quota refusal without numbers serializes without them", () => {
  const error = new Error("SUBSCRIPTION_LIMIT_REACHED:aiGenerations");
  error.name = "SubscriptionAiQuotaError";

  const serialized = serializeError(error);

  assert.equal(serialized.type, "SubscriptionAiQuotaError");
  assert.equal("stack" in serialized, false);
  assert.equal("used" in serialized, false);
  assert.equal("limit" in serialized, false);
});

test("serializeError passes non-Error values through untouched", () => {
  // Catch blocks in this codebase log strings and plain objects under the same
  // keys, so the serializer must not reshape them.
  const context = { workspaceId: "ws_1", attempts: 3 };

  assert.deepEqual(serializeError(context), context);
  assert.equal(serializeError("MEDIA_SOURCE_INVALID"), "MEDIA_SOURCE_INVALID");
  assert.equal(serializeError(null), null);
  assert.equal(serializeError(undefined), undefined);
});

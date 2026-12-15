import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPostHogCapturePayload,
  capturePostHogEvent,
  POSTHOG_DEFAULT_HOST,
  resolvePostHogServerConfig,
  sanitizePostHogProperties,
} from "./posthog.ts";

test("server analytics requires a key and HTTPS host", () => {
  assert.deepEqual(resolvePostHogServerConfig({}), { enabled: false });
  assert.deepEqual(resolvePostHogServerConfig({ key: "phc_test" }), {
    enabled: true,
    key: "phc_test",
    host: POSTHOG_DEFAULT_HOST,
  });
  assert.deepEqual(
    resolvePostHogServerConfig({ key: "k", host: "http://eu.i.posthog.com" }),
    { enabled: false },
  );
});

test("only explicitly allowed properties can leave the server", () => {
  assert.deepEqual(
    sanitizePostHogProperties({
      workspace_id: "ws-1",
      channel_count: 2,
      arbitrary: "secret",
      phone: "123",
      channels: "secret",
    }),
    { workspace_id: "ws-1", channel_count: 2 },
  );
});

test("payload rejects local identities containing emails", () => {
  const config = { enabled: true, key: "phc_test", host: POSTHOG_DEFAULT_HOST };
  assert.equal(
    buildPostHogCapturePayload({
      config,
      event: "order_created",
      distinctId: "dev:email@example.com",
    }),
    null,
  );
  assert.equal(
    buildPostHogCapturePayload({ config, event: "", distinctId: "user_1" }),
    null,
  );
  const payload = buildPostHogCapturePayload({
    config,
    event: "order_created",
    distinctId: "user_1",
    properties: { item_count: 3 },
  });
  assert.deepEqual(payload.properties, {
    item_count: 3,
    $lib: "menaflow-http",
    $geoip_disable: true,
  });
});

test("disabled capture makes no network request; enabled capture sends and tolerates network failure", async () => {
  const oldFetch = globalThis.fetch,
    oldKey = process.env.POSTHOG_KEY,
    oldHost = process.env.POSTHOG_HOST;
  try {
    delete process.env.POSTHOG_KEY;
    delete process.env.POSTHOG_HOST;
    let calls = 0;
    globalThis.fetch = async (url, options) => {
      calls++;
      assert.equal(url, `${POSTHOG_DEFAULT_HOST}/capture/`);
      assert.equal(JSON.parse(options.body).distinct_id, "user_123");
      throw new Error("offline");
    };
    await capturePostHogEvent("order_created", "user_123");
    assert.equal(calls, 0);
    process.env.POSTHOG_KEY = "phc_test";
    await capturePostHogEvent("order_created", "user_123", { item_count: 1 });
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.POSTHOG_KEY;
    else process.env.POSTHOG_KEY = oldKey;
    if (oldHost === undefined) delete process.env.POSTHOG_HOST;
    else process.env.POSTHOG_HOST = oldHost;
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCapturePayload,
  buildReviewCapturePayload,
  POSTHOG_DEFAULT_HOST,
  resolvePostHogConfig,
  sanitizeScreenName,
} from "./analytics.ts";

test("analytics requires a key and a valid HTTPS host", () => {
  assert.deepEqual(resolvePostHogConfig({}), { enabled: false });
  assert.deepEqual(resolvePostHogConfig({ key: " " }), { enabled: false });
  assert.deepEqual(resolvePostHogConfig({ key: "phc_test" }), {
    enabled: true,
    key: "phc_test",
    host: POSTHOG_DEFAULT_HOST,
  });
  assert.deepEqual(
    resolvePostHogConfig({ key: "k", host: "eu.i.posthog.com" }),
    { enabled: true, key: "k", host: "https://eu.i.posthog.com" },
  );
  assert.deepEqual(
    resolvePostHogConfig({ key: "k", host: "http://eu.i.posthog.com" }),
    { enabled: false },
  );
  assert.deepEqual(resolvePostHogConfig({ key: "k", host: "not a url" }), {
    enabled: false,
  });
});

test("only known screen paths are sent; short IDs, emails and query strings never leak", () => {
  assert.equal(sanitizeScreenName("/post/12"), "/post/:id");
  assert.equal(sanitizeScreenName("/inbox/person@example.com"), "/inbox/:id");
  assert.equal(sanitizeScreenName("/products?email=secret"), "/products");
  assert.equal(sanitizeScreenName("/unrecognized/secret"), "/other");
  assert.equal(sanitizeScreenName("/inbox/whatsapp"), "/inbox/whatsapp");
});

test("capture contains only explicitly constructed properties", () => {
  const config = { enabled: true, key: "phc_test", host: POSTHOG_DEFAULT_HOST };
  assert.equal(
    buildCapturePayload({
      config,
      event: "",
      distinctId: "user_1",
      screen: "/",
      platform: "web",
    }),
    null,
  );
  assert.equal(
    buildCapturePayload({
      config,
      event: "screen_view",
      distinctId: "",
      screen: "/",
      platform: "web",
    }),
    null,
  );
  assert.deepEqual(
    buildCapturePayload({
      config,
      event: "screen_view",
      distinctId: "user_1",
      screen: "/post/1",
      platform: "web",
    }),
    {
      api_key: "phc_test",
      event: "screen_view",
      distinct_id: "user_1",
      properties: {
        screen: "/post/:id",
        platform: "web",
        $lib: "menaflow-http",
        $geoip_disable: true,
      },
    },
  );
});

test("review events carry only whitelisted tab, reason and count", () => {
  const config = { enabled: true, key: "phc_test", host: POSTHOG_DEFAULT_HOST };
  const base = {
    config,
    event: "review_approved",
    distinctId: "user_1",
    screen: "/product-review",
    platform: "web",
  };
  const payload = buildReviewCapturePayload({
    ...base,
    tab: "pending",
    reason: "blocked",
    count: 3,
  });
  assert.equal(payload.properties.screen, "/product-review");
  assert.equal(payload.properties.tab, "pending");
  assert.equal(payload.properties.reason, "blocked");
  assert.equal(payload.properties.count, 3);

  // A free-text value never becomes a property: unknown values are dropped.
  const dropped = buildReviewCapturePayload({
    ...base,
    tab: `pending","name":"شامبو`,
    reason: "because the merchant said so",
    count: 51,
  });
  assert.equal(dropped.properties.tab, undefined);
  assert.equal(dropped.properties.reason, undefined);
  assert.equal(dropped.properties.count, undefined);
  assert.deepEqual(Object.keys(dropped.properties).sort(), [
    "$geoip_disable",
    "$lib",
    "platform",
    "screen",
  ]);

  assert.equal(
    buildReviewCapturePayload({ ...base, distinctId: "" }),
    null,
  );
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCapturePayload,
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

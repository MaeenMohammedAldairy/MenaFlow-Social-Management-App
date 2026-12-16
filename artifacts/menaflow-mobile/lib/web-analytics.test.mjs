import assert from "node:assert/strict";
import test from "node:test";
import {
  analyticsPageUrl,
  filterWebAnalyticsEvent,
  parseWebAnalyticsConsent,
  webAnalyticsConfig,
} from "./web-analytics.ts";

test("only explicit accepted or declined choices are valid", () => {
  for (const value of [null, "true", "", "unknown"])
    assert.equal(parseWebAnalyticsConsent(value), null);
  assert.equal(parseWebAnalyticsConsent("accepted"), "accepted");
  assert.equal(parseWebAnalyticsConsent("declined"), "declined");
});

test("pageview paths do not include record IDs, query strings or unknown routes", () => {
  assert.equal(
    analyticsPageUrl(
      "https://app.example.com",
      "/post/person@example.com?token=secret",
    ),
    "https://app.example.com/post/:id",
  );
  assert.equal(
    analyticsPageUrl("https://app.example.com", "/unknown/secret#token"),
    "https://app.example.com/other",
  );
});

test("replay and web analytics are opted out until consent, with strict capture settings", () => {
  let consent = false;
  const config = webAnalyticsConfig("https://eu.i.posthog.com", () => consent);
  assert.equal(config.opt_out_capturing_by_default, true);
  assert.equal(config.disable_session_recording, true);
  assert.equal(config.autocapture, false);
  assert.equal(config.capture_pageview, false);
  assert.equal(config.enable_recording_console_log, false);
  assert.equal(config.session_recording.maskAllInputs, true);
  assert.equal(config.session_recording.maskTextSelector, "*");
  assert.equal(config.session_recording.maskAllElementAttributes, true);
  assert.match(config.session_recording.blockSelector, /img/);
  assert.equal(config.session_recording.recordBody, false);
  assert.equal(config.session_recording.recordHeaders, false);
  assert.equal(
    config.session_recording.maskCapturedNetworkRequestFn({
      name: "https://example.com/secret",
    }),
    null,
  );
  const event = {
    uuid: "1",
    event: "$pageview",
    properties: {
      token: "phc_1",
      distinct_id: "anon",
      $current_url: "https://example.com/products",
      $process_person_profile: false,
      $referrer: "secret",
      email: "secret",
    },
  };
  assert.equal(config.before_send(event), null);
  consent = true;
  assert.deepEqual(config.before_send(event).properties, {
    token: "phc_1",
    distinct_id: "anon",
    $current_url: "https://example.com/products",
    $process_person_profile: false,
  });
  consent = false;
  assert.equal(config.before_send(event), null);
});

test("only pageviews and replay snapshots pass the event filter", () => {
  assert.equal(
    filterWebAnalyticsEvent({
      uuid: "1",
      event: "$autocapture",
      properties: {},
    }),
    null,
  );
  const snapshot = filterWebAnalyticsEvent({
    uuid: "1",
    event: "$snapshot",
    properties: {
      token: "x",
      distinct_id: "y",
      $snapshot_data: [1],
      $snapshot_bytes: 1,
      $current_url: "https://example.com/secret",
    },
  });
  assert.deepEqual(snapshot.properties, {
    token: "x",
    distinct_id: "y",
    $snapshot_data: [1],
    $snapshot_bytes: 1,
  });
});

test("isVercelWebAnalyticsEnabled is opt-in only", async () => {
  const { isVercelWebAnalyticsEnabled } = await import("./web-analytics.ts");
  assert.equal(isVercelWebAnalyticsEnabled(undefined), false);
  assert.equal(isVercelWebAnalyticsEnabled(""), false);
  assert.equal(isVercelWebAnalyticsEnabled("false"), false);
  assert.equal(isVercelWebAnalyticsEnabled("1"), false);
  assert.equal(isVercelWebAnalyticsEnabled("true"), true);
  assert.equal(isVercelWebAnalyticsEnabled(" TRUE "), true);
});

test("removeVercelWebAnalyticsScript removes injected script tags and is safe when document is absent", async () => {
  const { removeVercelWebAnalyticsScript, VERCEL_WEB_ANALYTICS_SRC } =
    await import("./web-analytics.ts");
  assert.equal(removeVercelWebAnalyticsScript(undefined), 0);
  let removedCount = 0;
  let queriedSelector = "";
  const fakeDoc = {
    querySelectorAll(selector) {
      queriedSelector = selector;
      return [
        {
          remove() {
            removedCount += 1;
          },
        },
        {
          remove() {
            removedCount += 1;
          },
        },
      ];
    },
  };
  assert.equal(removeVercelWebAnalyticsScript(fakeDoc), 2);
  assert.equal(removedCount, 2);
  assert.equal(queriedSelector, `script[src="${VERCEL_WEB_ANALYTICS_SRC}"]`);
});

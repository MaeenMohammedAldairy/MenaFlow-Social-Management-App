import assert from "node:assert/strict";
import test from "node:test";
import { parseStoredStudioState } from "./studio-storage-state.ts";

const fallback = {
  posts: [],
  preferences: { inAppAlerts: true, reviewBeforePublishing: false },
  autoPublishSettings: {
    enabled: false,
    channels: ["facebook"],
    enabledAt: null,
  },
};

test("parseStoredStudioState preserves valid stored state", () => {
  const raw = JSON.stringify({
    posts: [{ id: "post-1", caption: "عرض خاص" }],
    preferences: { inAppAlerts: false, reviewBeforePublishing: true },
    autoPublishSettings: {
      enabled: true,
      channels: ["facebook", "instagram"],
      enabledAt: "2026-12-08T10:00:00.000Z",
    },
  });
  const result = parseStoredStudioState(raw, fallback);
  assert.equal(result.recovered, false);
  assert.equal(result.state.posts.length, 1);
  assert.equal(result.state.preferences.inAppAlerts, false);
  assert.equal(result.state.preferences.reviewBeforePublishing, true);
  assert.deepEqual(result.state.autoPublishSettings, {
    enabled: true,
    channels: ["facebook", "instagram"],
    enabledAt: "2026-12-08T10:00:00.000Z",
  });
});

test("parseStoredStudioState recovers gracefully from corrupt JSON or invalid shapes", () => {
  for (const bad of [
    "{corrupt-json",
    "null",
    "[]",
    JSON.stringify({ posts: "not-array" }),
  ]) {
    const result = parseStoredStudioState(bad, fallback);
    assert.equal(result.recovered, true);
    assert.deepEqual(result.state, fallback);
  }
});

test("parseStoredStudioState fills missing or mistyped preference fields from fallback", () => {
  const raw = JSON.stringify({
    posts: [{ id: "p1" }],
    preferences: { inAppAlerts: "yes" },
    autoPublishSettings: { enabled: 1, channels: ["facebook", 42] },
  });
  const result = parseStoredStudioState(raw, fallback);
  assert.equal(result.recovered, false);
  assert.equal(result.state.preferences.inAppAlerts, true);
  assert.equal(result.state.autoPublishSettings.enabled, false);
  assert.deepEqual(result.state.autoPublishSettings.channels, ["facebook"]);
});

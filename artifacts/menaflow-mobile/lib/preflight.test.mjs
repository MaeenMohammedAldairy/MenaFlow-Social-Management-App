import assert from "node:assert/strict";
import { test } from "node:test";

// The module imports a type-only dependency (`@/context/StudioContext`);
// strip-types removes it, so the pure logic runs in plain Node.
import {
  blockingIssues,
  channelStateLabel,
  decisionQueue,
  preflightIssues,
  retryChannels,
} from "./preflight.ts";

function post(overrides = {}) {
  return {
    id: "p1",
    title: "عنوان",
    body: "نص المنشور",
    channels: ["facebook", "instagram"],
    status: "review",
    sourceType: "whatsapp",
    mediaUrls: ["media-1"],
    metadata: {
      sourceMedia: [
        { id: "media-1", mediaType: "image", mimeType: "image/jpeg" },
      ],
    },
    publishResults: {},
    createdAt: "2026-11-30T10:00:00.000Z",
    ...overrides,
  };
}

test("clean post has no issues", () => {
  assert.deepEqual(preflightIssues(post(), ["facebook", "instagram"]), []);
});

test("instagram without media is a block, facebook text-only is a warn", () => {
  const issues = preflightIssues(post({ mediaUrls: [], metadata: {} }), [
    "facebook",
    "instagram",
  ]);
  const blocks = blockingIssues(issues);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].id, "no_media");
  assert.equal(blocks[0].channel, "instagram");
  assert.ok(issues.some((i) => i.id === "text_only" && i.severity === "warn"));
});

test("missing text blocks every selected channel", () => {
  const issues = preflightIssues(post({ body: "", title: "" }), [
    "facebook",
    "instagram",
  ]);
  assert.equal(blockingIssues(issues).filter((i) => i.id === "no_text").length, 2);
});

test("more than 10 media blocks instagram", () => {
  const mediaUrls = Array.from({ length: 11 }, (_, i) => `media-${i}`);
  const issues = preflightIssues(post({ mediaUrls, metadata: {} }), ["instagram"]);
  assert.ok(blockingIssues(issues).some((i) => i.id === "too_many_media"));
});

test("non-mp4 video blocks instagram, unknown mime does not", () => {
  const webm = post({
    mediaUrls: ["media-1"],
    metadata: {
      sourceMedia: [{ id: "media-1", mediaType: "video", mimeType: "video/webm" }],
    },
  });
  assert.ok(
    blockingIssues(preflightIssues(webm, ["instagram"])).some(
      (i) => i.id === "video_not_mp4",
    ),
  );
  const unknown = post({ mediaUrls: ["media-1"], metadata: {} });
  assert.equal(
    blockingIssues(preflightIssues(unknown, ["instagram"])).length,
    0,
  );
});

test("caption over 2200 warns for instagram only", () => {
  const long = post({ body: "x".repeat(2201) });
  const issues = preflightIssues(long, ["facebook", "instagram"]);
  assert.ok(issues.some((i) => i.id === "caption_long" && i.channel === "instagram"));
  assert.ok(!issues.some((i) => i.id === "caption_long" && i.channel === "facebook"));
});

test("facebook with only unsupported media blocks", () => {
  const gif = post({
    mediaUrls: ["media-1"],
    metadata: {
      sourceMedia: [{ id: "media-1", mediaType: "image", mimeType: "image/gif" }],
    },
  });
  assert.ok(
    blockingIssues(preflightIssues(gif, ["facebook"])).some(
      (i) => i.id === "facebook_no_supported_media",
    ),
  );
});

test("facebook omits unsupported media with a warning when some are supported", () => {
  const mixed = post({
    mediaUrls: ["media-1", "media-2"],
    metadata: {
      sourceMedia: [
        { id: "media-1", mediaType: "image", mimeType: "image/jpeg" },
        { id: "media-2", mediaType: "image", mimeType: "image/gif" },
      ],
    },
  });
  const issues = preflightIssues(mixed, ["facebook"]);
  assert.equal(blockingIssues(issues).length, 0);
  assert.ok(issues.some((i) => i.id === "facebook_omitted_media"));
});

test("retryChannels excludes published channels", () => {
  const partial = post({
    status: "failed",
    publishResults: {
      facebook: { status: "published" },
      instagram: { status: "failed" },
    },
  });
  assert.deepEqual(retryChannels(partial), ["instagram"]);
  assert.deepEqual(retryChannels(post()), ["facebook", "instagram"]);
});

test("channelStateLabel names every state", () => {
  assert.deepEqual(channelStateLabel(post(), "facebook"), {
    text: "بانتظار النشر",
    state: "idle",
  });
  const published = post({
    publishResults: { facebook: { status: "published" } },
  });
  assert.equal(channelStateLabel(published, "facebook").text, "نُشر");
  const failed = post({ publishResults: { facebook: { status: "failed" } } });
  assert.equal(channelStateLabel(failed, "facebook").text, "فشل");
});

test("decisionQueue keeps review before failed", () => {
  const failed = post({ id: "f", status: "failed" });
  const review = post({ id: "r", status: "review" });
  const draft = post({ id: "d", status: "draft" });
  assert.deepEqual(
    decisionQueue([failed, draft, review]).map((p) => p.id),
    ["r", "f"],
  );
});

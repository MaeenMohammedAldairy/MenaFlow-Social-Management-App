import assert from "node:assert/strict";
import test from "node:test";
import {
  canonicalPostMediaId,
  canonicalPostMediaUrls,
  isProductMediaId,
  mediaTypeFromProductId,
  parsePostEditDraft,
  postEditDraftChanged,
  postEditDraftStorageKey,
} from "./post-edit-draft-storage.ts";

const productId =
  "product-media-video-0123456789abcdef-123e4567-e89b-12d3-a456-426614174000-mp4";

test("post edit draft keys are workspace scoped and media URLs are stored as stable ids", () => {
  assert.equal(
    postEditDraftStorageKey(" ws-1 ", "post-1"),
    "menaflow:post-edit-draft:ws-1:post-1",
  );
  assert.equal(
    canonicalPostMediaId(
      `https://media.example.test/api/social/products/public-media/${productId}?expires=3&signature=secret`,
    ),
    productId,
  );
  assert.equal(
    canonicalPostMediaId("https://example.test/image.jpg"),
    "https://example.test/image.jpg",
  );
  assert.deepEqual(canonicalPostMediaUrls([productId, productId]), [productId]);
  assert.equal(isProductMediaId(productId), true);
  assert.equal(mediaTypeFromProductId(productId), "video");
});

test("post edit drafts validate fields, channels, and media safely", () => {
  const parsed = parsePostEditDraft(
    JSON.stringify({
      postId: "p1",
      title: "العنوان",
      body: "النص",
      channels: ["facebook", "whatsapp", "instagram", "facebook"],
      mediaUrls: [productId],
      mediaTypes: { [productId]: "video" },
      scheduleEnabled: true,
      scheduleDate: "2027-05-06",
      scheduleTime: "10:00",
    }),
    "p1",
  );
  assert.deepEqual(parsed?.channels, ["facebook", "instagram"]);
  assert.deepEqual(parsed?.mediaUrls, [productId]);
  assert.equal(parsed?.mediaTypes[productId], "video");
  assert.equal(parsePostEditDraft("{bad", "p1"), null);
  assert.equal(
    parsePostEditDraft(
      JSON.stringify({ postId: "other", title: "x", body: "y" }),
      "p1",
    ),
    null,
  );
});

test("post edit dirty check includes content, channels, media order, and schedule", () => {
  const base = {
    postId: "p1",
    baseUpdatedAt: null,
    title: "a",
    body: "b",
    channels: ["facebook"],
    mediaUrls: ["m1", "m2"],
    mediaTypes: {},
    scheduleEnabled: false,
    scheduleDate: "",
    scheduleTime: "",
    savedAt: "now",
  };
  assert.equal(
    postEditDraftChanged(base, { ...base, mediaUrls: ["m2", "m1"] }),
    true,
  );
  assert.equal(
    postEditDraftChanged(base, { ...base, scheduleEnabled: true }),
    true,
  );
  assert.equal(postEditDraftChanged(base, { ...base }), false);
});

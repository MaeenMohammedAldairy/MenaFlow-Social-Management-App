import assert from "node:assert/strict";
import test from "node:test";
import { mediaPreviewNeedsRefresh } from "./media-preview-policy.ts";

test("signed media previews refresh only when missing or close to expiry", () => {
  const now = 1_900_000_000_000;
  assert.equal(mediaPreviewNeedsRefresh(null, now), true);
  assert.equal(
    mediaPreviewNeedsRefresh(
      `https://media.example/preview?expires=${Math.floor((now + 60_000) / 1000)}`,
      now,
    ),
    true,
  );
  assert.equal(
    mediaPreviewNeedsRefresh(
      `https://media.example/preview?expires=${Math.floor((now + 600_000) / 1000)}`,
      now,
    ),
    false,
  );
  assert.equal(
    mediaPreviewNeedsRefresh("https://cdn.example/image.jpg", now),
    false,
  );
  assert.equal(mediaPreviewNeedsRefresh("/local/preview.jpg", now), false);
});

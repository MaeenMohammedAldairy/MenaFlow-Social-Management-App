import assert from "node:assert/strict";
import test from "node:test";
import {
  canEditPostContent,
  hasPublishedPostContent,
} from "./post-content-policy.ts";

const post = (status, publishResults = {}) => ({ status, publishResults });

test("content is immutable after a full or partial publish, including failed attempts", () => {
  assert.equal(hasPublishedPostContent(post("published")), true);
  assert.equal(
    hasPublishedPostContent(
      post("failed", {
        facebook: { status: "published" },
        instagram: { status: "failed" },
      }),
    ),
    true,
  );
  assert.equal(
    canEditPostContent(post("failed", { facebook: { status: "published" } })),
    false,
  );
  assert.equal(
    canEditPostContent(post("failed", { facebook: { status: "failed" } })),
    true,
  );
  assert.equal(canEditPostContent(post("publishing")), false);
  assert.equal(canEditPostContent(post("draft")), true);
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  canManuallyPublishStatus,
  hasPublishedChannel,
  isPostContentEditRequested,
  mergePostMetadata,
  pickClientPostMetadata,
} from "./post-write-policy.ts";

test("client metadata allowlist drops server-owned readiness and import keys", () => {
  const picked = pickClientPostMetadata({
    aiGenerated: true,
    aiProvider: "gemini",
    aiGeneratedAt: "2026-12-04T10:00:00.000Z",
    instagramBody: "نص إنستغرام",
    sourceMediaComplete: true,
    sourceExpectedMediaCount: 0,
    removedSourceMediaIds: [],
    importedFromMeta: true,
    externalPostId: "123",
    publicationJobId: "job-1",
    nested: { evil: true },
  });
  assert.deepEqual(picked, {
    aiGenerated: true,
    aiProvider: "gemini",
    aiGeneratedAt: "2026-12-04T10:00:00.000Z",
    instagramBody: "نص إنستغرام",
  });
});

test("mergePostMetadata preserves server keys and clears stale instagramBody when body changes", () => {
  const currentMetadata = {
    sourceMediaComplete: false,
    sourceExpectedMediaCount: 3,
    instagramBody: "قديم",
  };
  const afterBodyEdit = mergePostMetadata({
    currentMetadata,
    rawClientMetadata: { sourceMediaComplete: true, aiGenerated: false },
    bodyChanged: true,
    nextBody: "جديد",
  });
  assert.deepEqual(afterBodyEdit, {
    sourceMediaComplete: false,
    sourceExpectedMediaCount: 3,
    aiGenerated: false,
  });

  const explicitOverride = mergePostMetadata({
    currentMetadata,
    rawClientMetadata: { instagramBody: "مخصص" },
    bodyChanged: true,
  });
  assert.equal(explicitOverride.instagramBody, "مخصص");
});

test("hasPublishedChannel detects partial publishes as well as fully published rows", () => {
  assert.equal(hasPublishedChannel("published", {}), true);
  assert.equal(
    hasPublishedChannel("failed", {
      facebook: { status: "published" },
      instagram: { status: "failed" },
    }),
    true,
  );
  assert.equal(
    hasPublishedChannel("failed", { facebook: { status: "failed" } }),
    false,
  );
});

test("isPostContentEditRequested distinguishes workflow updates from content edits", () => {
  assert.equal(isPostContentEditRequested({ status: "approved" }), false);
  assert.equal(
    isPostContentEditRequested({ metadata: { sourceMediaComplete: true } }),
    false,
  );
  assert.equal(isPostContentEditRequested({ body: "تعديل" }), true);
  assert.equal(isPostContentEditRequested({ mediaUrls: ["m1"] }), true);
  assert.equal(
    isPostContentEditRequested({ metadata: { instagramBody: "IG" } }),
    true,
  );
});

test("manual publish requires an approved, scheduled or failed status", () => {
  for (const status of ["draft", "review", "publishing", "published"]) {
    assert.equal(canManuallyPublishStatus(status), false, status);
  }
  for (const status of ["approved", "scheduled", "failed"]) {
    assert.equal(canManuallyPublishStatus(status), true, status);
  }
});

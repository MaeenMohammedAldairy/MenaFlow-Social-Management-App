import assert from "node:assert/strict";
import test from "node:test";
import { postHistoryChanges, safePostHistoryDetails } from "./post-history.ts";

const before = {
  title: "العنوان القديم",
  body: "النص القديم",
  channels: ["facebook"],
  mediaUrls: ["media-1"],
  status: "approved",
  scheduledAt: null,
};

test("post history records supported field changes without storing media URLs", () => {
  const changes = postHistoryChanges(before, {
    ...before,
    title: "عنوان جديد",
    body: "نص جديد",
    channels: ["facebook", "instagram"],
    mediaUrls: ["media-2", "media-3"],
    status: "review",
    scheduledAt: new Date("2027-02-03T12:30:00.000Z"),
  });
  assert.deepEqual(
    changes.map((change) => change.field),
    ["title", "body", "channels", "media", "status", "scheduledAt"],
  );
  assert.deepEqual(
    changes.find((change) => change.field === "media"),
    {
      field: "media",
      before: 1,
      after: 2,
    },
  );
  assert.doesNotMatch(JSON.stringify(changes), /media-2|media-3/);
});

test("post history details whitelist changes and never expose media or publish identifiers", () => {
  assert.deepEqual(
    safePostHistoryDetails({
      changes: [
        { field: "media", before: "secret-media-id", after: "signed-url" },
        { field: "body", before: "old", after: "new" },
        { field: "not-a-post-field", before: "secret", after: "also-secret" },
      ],
      externalPostId: "platform-id",
      url: "https://social.example/post",
      reason: "provider error",
    }),
    {
      changes: [
        { field: "media", before: null, after: null },
        { field: "body", before: "old", after: "new" },
      ],
    },
  );
});

test("post history canonicalizes equivalent schedule instants and omits unchanged fields", () => {
  assert.deepEqual(
    postHistoryChanges(
      { ...before, scheduledAt: "2027-02-03T12:30:00Z" },
      { ...before, scheduledAt: new Date("2027-02-03T12:30:00.000Z") },
    ),
    [],
  );
});

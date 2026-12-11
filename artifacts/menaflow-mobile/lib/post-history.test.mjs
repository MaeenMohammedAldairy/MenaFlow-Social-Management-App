import assert from "node:assert/strict";
import test from "node:test";
import {
  postHistoryChangeText,
  postHistoryChannelsText,
  postHistoryRows,
} from "./post-history.ts";

const details = {
  title: "عنوان المنشور",
  changes: [
    { field: "body", before: "النص القديم", after: "النص الجديد" },
    { field: "media", before: 1, after: 2 },
    {
      field: "channels",
      before: ["facebook"],
      after: ["facebook", "instagram"],
    },
  ],
};

test("post history groups channel duplicates and labels the actor without exposing ids", () => {
  const rows = postHistoryRows(
    [
      {
        id: "fb-event",
        eventType: "post_edited",
        channel: "facebook",
        actorId: "user-current",
        occurredAt: "2026-12-10T12:00:00.000Z",
        details,
      },
      {
        id: "ig-event",
        eventType: "post_edited",
        channel: "instagram",
        actorId: "user-current",
        occurredAt: "2026-12-10T12:00:00.000Z",
        details: { changes: details.changes, title: details.title },
      },
      {
        id: "old-event",
        eventType: "post_created",
        channel: "facebook",
        actorId: "system:auto-publish",
        occurredAt: "2026-12-09T12:00:00.000Z",
        details: {},
      },
    ],
    "user-current",
  );

  assert.equal(rows.length, 2);
  assert.equal(rows[0].label, "عُدّل المنشور");
  assert.equal(rows[0].actorLabel, "أنت");
  assert.deepEqual(rows[0].channels, ["facebook", "instagram"]);
  assert.deepEqual(
    rows[0].changes.map((change) => change.field),
    ["body", "media", "channels"],
  );
  assert.equal(rows[1].actorLabel, "النشر التلقائي");
  assert.doesNotMatch(JSON.stringify(rows), /user-current/);
});

test("history values are readable, bounded, and do not reveal media identifiers", () => {
  assert.match(
    postHistoryChangeText({ field: "media", before: 1, after: 2 }),
    /1.*←.*2/,
  );
  assert.match(
    postHistoryChangeText({
      field: "channels",
      before: ["facebook"],
      after: ["instagram"],
    }),
    /فيسبوك.*←.*إنستغرام/,
  );
  assert.match(
    postHistoryChangeText({
      field: "status",
      before: "approved",
      after: "review",
    }),
    /معتمد.*←.*بانتظار المراجعة/,
  );
  assert.match(
    postHistoryChannelsText(["facebook", "instagram"]),
    /فيسبوك.*إنستغرام/,
  );
  assert.doesNotMatch(
    postHistoryChangeText({
      field: "media",
      before: "secret-media-id",
      after: "other-id",
    }),
    /secret-media-id/,
  );
  assert.ok(
    postHistoryChangeText({
      field: "body",
      before: "x".repeat(300),
      after: "y",
    }).length < 250,
  );
});

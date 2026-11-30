import assert from "node:assert/strict";
import test from "node:test";
import { buildNotificationContent } from "./notification-content.ts";

const at = new Date("2026-11-30T10:05:00.000Z");

test("a failed post links to the content screen, not to products", () => {
  const content = buildNotificationContent({
    eventType: "publish_failure",
    subjectKind: "post",
    subjectName: "عرض الجمعة",
    reason: "INSTAGRAM_VIDEO_MP4_REQUIRED",
    jobId: "post-1",
    at,
  });

  assert.equal(content.title, "فشل نشر منشور");
  assert.equal(content.data.route, "/(tabs)/content");
  // The reason is translated, not echoed as a raw server code.
  assert.match(content.body, /عرض الجمعة/);
  assert.match(content.body, /MP4/);
  assert.doesNotMatch(content.body, /INSTAGRAM_VIDEO_MP4_REQUIRED/);
});

test("a product alert is unchanged: same title, same route", () => {
  const content = buildNotificationContent({
    eventType: "publish_failure",
    subjectName: "حقيبة جلد",
    reason: "PRODUCT_NOT_AVAILABLE",
    jobId: "job-1",
    at,
  });

  assert.equal(content.title, "فشل نشر منتج");
  assert.equal(content.data.route, "/(tabs)/products");
  assert.match(content.body, /حقيبة جلد/);
});

test("an unknown reason falls back to a generic retry hint", () => {
  const post = buildNotificationContent({
    eventType: "publish_failure",
    subjectKind: "post",
    subjectName: "منشور",
    reason: "SOMETHING_NEW_THE_SERVER_SENT",
    at,
  });
  assert.match(post.body, /افتح المنشورات/);

  const product = buildNotificationContent({
    eventType: "publish_failure",
    subjectName: "منتج",
    reason: "SOMETHING_NEW_THE_SERVER_SENT",
    at,
  });
  assert.match(product.body, /افتح المنتجات/);
});

test("a post and a product failing at the same instant never dedupe together", () => {
  const base = { eventType: "publish_failure", at };
  const post = buildNotificationContent({
    ...base,
    subjectKind: "post",
    subjectName: "منشور",
    jobId: "same-id",
  });
  const product = buildNotificationContent({
    ...base,
    subjectName: "منتج",
    jobId: "same-id",
  });
  // Dedupe keys are per subject; two different kinds share an id namespace
  // only by accident, and one must not swallow the other's alert.
  assert.notEqual(post.title, product.title);
});

test("the post body stays within the lock-screen budget", () => {
  const content = buildNotificationContent({
    eventType: "publish_failure",
    subjectKind: "post",
    subjectName: "ع".repeat(200),
    reason: "META_PUBLISH_FAILED",
    at,
  });
  assert.ok(content.body.length <= 140, `body was ${content.body.length}`);
  assert.ok(content.title.length <= 60);
});

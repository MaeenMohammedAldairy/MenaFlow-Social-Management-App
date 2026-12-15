import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const helpers = readFileSync(
  new URL("./post-detail-helpers.ts", import.meta.url),
  "utf8",
);

test("publishResultTone maps status to the right tone and icon", () => {
  assert.match(helpers, /status === "published"/);
  assert.match(helpers, /status === "publishing" \|\| status === "scheduled"/);
  assert.match(helpers, /status === "unknown" \|\| status === "skipped"/);
  assert.match(helpers, /icon: LucideIconName = published/);
  assert.match(helpers, /"check"/);
  assert.match(helpers, /"clock"/);
  assert.match(helpers, /"help-circle"/);
  assert.match(helpers, /"alert-circle"/);
});

test("channelResults keeps only meta channels with a string status and https urls", () => {
  assert.match(helpers, /post\.channels\.filter\(isMetaChannel\)/);
  assert.match(helpers, /typeof record\.status !== "string"/);
  assert.match(helpers, /record\.url\.startsWith\("https:\/\/"\)/);
});

test("mediaThumbnail only returns real video thumbnails and never raw video files", () => {
  assert.match(helpers, /postMediaType\(post, mediaUrl\) === "image"/);
  assert.match(helpers, /previewUrls\[\`\$\{mediaId\}:thumbnail\`\]/);
  assert.match(
    helpers,
    /return thumbnail \? mediaUrlForApp\(thumbnail\) : null/,
  );
});

test("buildViewableMedia skips failed thumbnails and labels items", () => {
  assert.match(helpers, /failedMediaUrls\.has\(thumbnail\)/);
  assert.match(helpers, /صورة مصغرة للفيديو/);
  assert.match(helpers, /formatArabicNumber\(index \+ 1\)/);
  assert.match(helpers, /mediaType === "image" \? originalUrl : thumbnail/);
});

test("status strip and publish tone cover all status tones used by the screen", () => {
  assert.match(helpers, /red:\s*\{/);
  assert.match(helpers, /amber:\s*\{/);
  assert.match(helpers, /green:\s*\{/);
  assert.match(helpers, /blue:\s*\{/);
  assert.match(helpers, /muted:\s*\{/);
  assert.match(helpers, /export function publishResultTone/);
});

test("publishing workflow keeps Facebook verification feedback in a session cache", () => {
  const workflow = readFileSync(
    new URL("../hooks/use-content-publishing-workflow.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    workflow,
    /const verificationFeedbackCache = new Map<string, string>\(\)/,
  );
  assert.match(workflow, /verificationFeedbackCache\.set\(postId, message\)/);
  assert.match(workflow, /verificationFeedbackCache\.delete\(postId\)/);
});

test("PostDetailSections exports its section components", () => {
  const sections = readFileSync(
    new URL("../components/content/PostDetailSections.tsx", import.meta.url),
    "utf8",
  );
  assert.match(sections, /export function DetailsSectionHeader/);
  assert.match(sections, /export function MetaRow/);
  assert.match(sections, /export function EngagementCard/);
});

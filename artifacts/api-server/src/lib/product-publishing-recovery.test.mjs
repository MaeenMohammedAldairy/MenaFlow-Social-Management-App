import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(
  new URL("./product-publishing.ts", import.meta.url),
  "utf8",
);

test("a late product publisher cannot overwrite a recovered or newer job attempt", () => {
  assert.match(source, /eq\(productPublicationJobs\.status, "processing"\)/);
  assert.match(source, /eq\(productPublicationJobs\.attempts, job\.attempts\)/);
  assert.match(source, /if \(updated\.length === 0\) return/);
});

test("preparation fences the job before it writes the post", () => {
  assert.match(
    source,
    /const \[ownedJob\] = await transaction[\s\S]*?eq\(productPublicationJobs\.status, "processing"\)[\s\S]*?eq\(productPublicationJobs\.attempts, job\.attempts\)[\s\S]*?if \(!ownedJob\) throw[\s\S]*?if \(!job\.postId\)/,
  );
});

test("every post write from a claimed publisher is fenced by that claim", () => {
  const publisherSource = source.split("let publicationQueueRunning")[0];
  assert.equal(
    (publisherSource.match(/\.update\(posts\)/g) ?? []).length,
    (publisherSource.match(/publicationJobFence\(job\)/g) ?? []).length,
  );
  assert.match(source, /owning_job\.attempts = \$\{job\.attempts\}/);
});

test("post-publish persistence failures preserve confirmed and uncertain Meta outcomes", () => {
  assert.match(
    source,
    /if \(channelResult\?\.status === "published"\)[\s\S]*?status: "published"/,
  );
  assert.match(
    source,
    /channelResult\?\.status === "publishing"[\s\S]*?channelResult\?\.status === "unknown"[\s\S]*?status: "publishing"/,
  );
});

test("a lost job claim stops the engine before the external write", () => {
  assert.match(
    source,
    /async \(channel, result\) => \{[\s\S]*?const \[saved\] = await db[\s\S]*?publicationJobFence\(job\)[\s\S]*?\.returning\(\{ id: posts.id \}\);[\s\S]*?if \(!saved\) throw/,
  );
});

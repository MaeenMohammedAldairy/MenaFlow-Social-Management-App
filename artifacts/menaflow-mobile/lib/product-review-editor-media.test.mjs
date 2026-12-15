import assert from "node:assert/strict";
import test from "node:test";
import {
  restoreReviewMedia,
  reviewSourcePreviews,
} from "./product-review-editor-media.ts";
const preview = (id) => ({ id, url: `url-${id}`, mediaType: "image" });
test("source previews initialize a unique selection capped at 20", () => {
  const sources = [
    {
      mediaPreviews: [
        preview("a"),
        preview("a"),
        ...Array.from({ length: 25 }, (_, i) => preview(`${i}`)),
      ],
    },
  ];
  const chosen = reviewSourcePreviews(sources);
  assert.equal(chosen.length, 20);
  assert.equal(chosen[0].id, "a");
});
test("old autosaves retain sources and all uploads; new ones honor removals", () => {
  const sources = Array.from({ length: 20 }, (_, i) => preview(`s${i}`));
  const saved = [preview("upload")];
  const old = restoreReviewMedia(
    sources.map((p) => p.id),
    sources,
    ["upload"],
    saved,
    undefined,
  );
  assert.equal(old.ids.length, 21);
  assert.ok(old.ids.includes("upload"));
  assert.deepEqual(
    restoreReviewMedia(["source"], [preview("source")], [], [], 1),
    { ids: [], previews: [] },
  );
});

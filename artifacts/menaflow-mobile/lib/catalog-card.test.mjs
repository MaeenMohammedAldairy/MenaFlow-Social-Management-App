import assert from "node:assert/strict";
import test from "node:test";
import {
  catalogCardCompletion,
  publicationPreviewBody,
} from "./catalog-card.ts";

test("incomplete drafts expose their first field and at most two short labels", () => {
  assert.deepEqual(catalogCardCompletion(["price", "currency", "availability", "media"]), {
    firstField: "price", labels: ["السعر", "العملة"], remaining: 2,
  });
  assert.deepEqual(catalogCardCompletion(["media", "media"]), {
    firstField: "media", labels: ["الصورة أو الفيديو"], remaining: 0,
  });
});

test("complete products have no completion target and unknown fields are ignored", () => {
  assert.deepEqual(catalogCardCompletion(["unknown", "constructor"]), { firstField: null, labels: [], remaining: 0 });
});

test("the preview body drops the title the card already shows, and nothing else", () => {
  assert.equal(
    publicationPreviewBody({
      name: "رف منظم الحمّام الثلاثي",
      publicationText: "رف منظم الحمّام الثلاثي\nحوّل فوضى الحمّام إلى ترتيب.\n4,000 ريال يمني",
    }),
    "حوّل فوضى الحمّام إلى ترتيب.\n4,000 ريال يمني",
  );
});

test("a body that does not open with the name is shown as it is", () => {
  const text = "حوّل فوضى الحمّام إلى ترتيب.\n4,000 ريال يمني";
  assert.equal(publicationPreviewBody({ name: "رف منظم", publicationText: text }), text);
  // A name that only prefix-matches a longer word must not be cut mid-word.
  assert.equal(
    publicationPreviewBody({ name: "رف", publicationText: "رفوف الحمّام" }),
    "رفوف الحمّام",
  );
  assert.equal(publicationPreviewBody({ name: "  ", publicationText: "نص" }), "نص");
});

import assert from "node:assert/strict";
import test from "node:test";
import { catalogCardCompletion } from "./catalog-card.ts";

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


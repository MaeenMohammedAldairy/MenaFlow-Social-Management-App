import assert from "node:assert/strict";
import test from "node:test";
import {
  catalogCardCompletion,
  publicationJobErrorLabel,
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

test("a job's error code is read as a sentence, an unknown one is not swallowed", () => {
  assert.match(
    publicationJobErrorLabel("PRODUCT_POST_TEXT_TOO_LONG"),
    /2200/,
  );
  assert.equal(
    publicationJobErrorLabel("META_ACCOUNT_NOT_CONNECTED"),
    "الحساب الذي اختير لهذه العملية لم يعد مرتبطاً. أعد ربطه ثم حاول مجدداً.",
  );
  // The queue can also store a sentence it wrote itself, or Meta's own words.
  assert.equal(publicationJobErrorLabel("تعذّر النشر: انتهت صلاحية الربط."), "تعذّر النشر: انتهت صلاحية الربط.");
  // An unmapped code still shows: a code beats an empty line.
  assert.equal(publicationJobErrorLabel("SOMETHING_NEW_FROM_META"), "SOMETHING_NEW_FROM_META");
  assert.equal(publicationJobErrorLabel("   "), null);
  assert.equal(publicationJobErrorLabel(null), null);
});

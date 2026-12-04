import assert from "node:assert/strict";
import test from "node:test";
import {
  catalogCardCompletion,
  previousPublications,
  publicationJobErrorLabel,
  publicationQuota,
  reviewProductIssue,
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

const overview = {
  planId: "starter",
  usage: { postsCreated: 22 },
  plans: [
    { id: "free", limits: { postsCreated: 10 } },
    { id: "starter", limits: { postsCreated: 30 } },
  ],
};

test("the dialog knows the plan cannot cover the request before the tap", () => {
  assert.deepEqual(publicationQuota(overview, 6), {
    limit: 30,
    remaining: 8,
    requested: 6,
    exceeds: false,
  });
  assert.equal(publicationQuota(overview, 9).exceeds, true);
  // Exactly at the limit is allowed by the server, so it must not be blocked here.
  assert.equal(publicationQuota(overview, 8).exceeds, false);
});

test("an unknown quota stays unknown instead of guessing", () => {
  assert.equal(publicationQuota(undefined, 5), null);
  assert.equal(publicationQuota(null, 5), null);
  // A plan the overview does not describe: the server decides, not a zero here.
  assert.equal(publicationQuota({ ...overview, planId: "ghost" }, 5), null);
  // A quota already spent reads as zero remaining, never negative.
  assert.deepEqual(
    publicationQuota({ ...overview, usage: { postsCreated: 44 } }, 1),
    { limit: 30, remaining: 0, requested: 1, exceeds: true },
  );
});

test("one badge per product, media before length", () => {
  const base = { instagramSelected: true, text: "نص قصير" };
  assert.equal(reviewProductIssue({ mediaUrls: [] }, base), "needs_media");
  assert.equal(
    reviewProductIssue({ mediaUrls: ["a"] }, { ...base, text: "ا".repeat(2201) }),
    "text_too_long",
  );
  assert.equal(reviewProductIssue({ mediaUrls: ["a"] }, base), "ready");
  // Facebook takes the same text and does not need media, so nothing blocks it.
  assert.equal(
    reviewProductIssue(
      { mediaUrls: [] },
      { ...base, instagramSelected: false, text: "ا".repeat(2201) },
    ),
    "ready",
  );
});

test("only publications on the selected destinations count as duplicates", () => {
  const product = {
    publicationHistory: [
      {
        channel: "facebook",
        accountId: "page-1",
        permalink: "https://facebook.com/old",
        createdAt: "2026-12-01T10:00:00Z",
        completedAt: "2026-12-01T10:05:00Z",
      },
      {
        channel: "instagram",
        accountId: "ig-1",
        permalink: null,
        createdAt: "2026-12-03T10:00:00Z",
        completedAt: null,
      },
    ],
  };
  // Only Facebook is selected: one duplicate, and it is the Facebook one.
  assert.deepEqual(
    previousPublications(product, [{ channel: "facebook", accountId: "page-1" }]),
    {
      count: 1,
      latest: {
        channel: "facebook",
        accountId: "page-1",
        permalink: "https://facebook.com/old",
        at: "2026-12-01T10:05:00Z",
      },
    },
  );
  // Both selected: two duplicates, the newest first (no completion falls back to
  // the creation time).
  const both = previousPublications(product, [
    { channel: "facebook", accountId: "page-1" },
    { channel: "instagram", accountId: "ig-1" },
  ]);
  assert.equal(both.count, 2);
  assert.equal(both.latest?.channel, "instagram");
  // A destination never used before is not a duplicate.
  assert.deepEqual(
    previousPublications(product, [{ channel: "instagram", accountId: "other" }]),
    { count: 0, latest: null },
  );
});

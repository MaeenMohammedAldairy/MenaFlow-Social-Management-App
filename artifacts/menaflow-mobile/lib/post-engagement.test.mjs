import assert from "node:assert/strict";
import test from "node:test";

import {
  engagementChipText,
  engagementCount,
  engagementRateByReach,
  engagementItems,
  engagementSummary,
  metricErrorLabel,
  metricsFreshness,
  primaryMetric,
} from "./post-engagement.ts";

const metric = (overrides = {}) => ({
  channel: "facebook",
  impressions: null,
  reach: null,
  likes: null,
  comments: null,
  shares: null,
  saves: null,
  clicks: null,
  fetchedAt: "2026-12-06T10:00:00.000Z",
  error: null,
  ...overrides,
});

test("engagement is shown before reach", () => {
  const items = engagementItems(
    metric({ likes: 4, comments: 2, reach: 900, impressions: 1200 }),
  );
  assert.deepEqual(
    items.map((item) => item.key),
    ["likes", "comments"],
    "reach is context, not the headline",
  );
});

test("a reported zero is shown; an unreported metric is omitted", () => {
  const items = engagementItems(
    metric({ likes: 0, comments: null, shares: 0 }),
  );
  assert.deepEqual(
    items.map((item) => [item.key, item.value]),
    [
      ["likes", 0],
      ["shares", 0],
    ],
    "0 likes is news; null shares is not",
  );
});

test("reported zeroes are shown; reach is the fallback only when nothing was reported", () => {
  // Zero likes and zero comments beside 750 views is the most useful thing the
  // strip can say: the post was seen and ignored. Swapping that for the reach
  // figure alone hides the part that needs acting on.
  assert.deepEqual(
    engagementItems(metric({ likes: 0, comments: 0, reach: 750 })).map(
      (i) => i.key,
    ),
    ["likes", "comments"],
  );
  // Nothing reported at all: reach is all we have.
  assert.deepEqual(
    engagementItems(metric({ reach: 750 })).map((i) => i.key),
    ["reach"],
  );
});

test("saves appear on Instagram and are absent on Facebook only because null", () => {
  const items = engagementItems(
    metric({ channel: "instagram", likes: 3, saves: 9 }),
  );
  assert.deepEqual(
    items.map((item) => item.key),
    ["likes", "saves"],
  );
});

test("a metric that is not a usable number is dropped", () => {
  const items = engagementItems(metric({ likes: -5, comments: 1 }));
  assert.deepEqual(
    items.map((item) => item.key),
    ["comments"],
    "a negative count is not shown",
  );
});

test("no metrics means no chips", () => {
  assert.deepEqual(engagementItems(null), []);
  assert.deepEqual(engagementItems(undefined), []);
});

test("large numbers shorten without losing the order of magnitude", () => {
  const items = engagementItems(metric({ likes: 12_400 }));
  assert.equal(engagementChipText(items[0]), "12.4 ألف إعجاب");
  const big = engagementItems(metric({ likes: 250_000 }));
  assert.equal(engagementChipText(big[0]), "250 ألف إعجاب");
});

test("a thousand and above compacts, below stays exact", () => {
  assert.equal(
    engagementChipText(engagementItems(metric({ likes: 999 }))[0]),
    "999 إعجاب",
  );
  assert.equal(
    engagementChipText(engagementItems(metric({ likes: 1000 }))[0]),
    "1 ألف إعجاب",
  );
});

test("the summary reads as one sentence for a screen reader", () => {
  const items = engagementItems(metric({ likes: 4, comments: 1 }));
  assert.equal(
    engagementSummary(items, "فيسبوك"),
    "تفاعل فيسبوك — إعجاب: 4، تعليق: 1",
  );
});

test("no engagement is stated, not left silent", () => {
  assert.equal(
    engagementSummary([], "إنستغرام"),
    "لا تفاعل مسجّل بعد على إنستغرام",
  );
});

test("a fresh read says how fresh, without claiming a stale one is current", () => {
  const now = Date.parse("2026-12-06T11:30:00.000Z");
  // One hour, and two hours takes the Arabic dual — not «قبل 2 ساعة».
  assert.deepEqual(
    metricsFreshness(metric(), Date.parse("2026-12-06T11:00:00.000Z")),
    {
      stale: false,
      label: "محدّث قبل ساعة",
    },
  );
  assert.deepEqual(metricsFreshness(metric(), now), {
    stale: false,
    label: "محدّث قبل ساعتين",
  });
  assert.deepEqual(
    metricsFreshness(metric(), Date.parse("2026-12-06T10:20:00.000Z")),
    {
      stale: false,
      label: "محدّث الآن",
    },
  );
  assert.equal(
    metricsFreshness(metric(), Date.parse("2026-12-07T14:00:00.000Z")).label,
    "محدّث قبل يوم",
  );
});

test("an old read is marked stale once it is days out", () => {
  const now = Date.parse("2026-12-12T10:00:00.000Z");
  const freshness = metricsFreshness(metric(), now);
  assert.equal(freshness.label, "محدّث قبل 6 أيام", "3–10 takes the plural");
  assert.equal(freshness.stale, true);
});

test("a failed refresh says the numbers could not be updated and hides the time", () => {
  const freshness = metricsFreshness(
    metric({ error: "permission denied", fetchedAt: null }),
  );
  assert.equal(freshness.label, "تعذّر تحديث الأرقام");
  assert.equal(freshness.stale, true);
});

test("an unparseable timestamp is stale rather than trusted", () => {
  const freshness = metricsFreshness(metric({ fetchedAt: "not a date" }));
  assert.equal(freshness.stale, true);
});

test("metricErrorLabel maps raw errors to safe Arabic messages", () => {
  assert.equal(
    metricErrorLabel("(#100) The value must be a valid insights metric"),
    "بعض مقاييس المنصة غير مدعومة أو غير متاحة حالياً لهذا المنشور.",
  );
  assert.equal(
    metricErrorLabel("OAuthException permission denied"),
    "تعذّر تحديث الأرقام بسبب صلاحيات الحساب. أعد ربط الحساب ثم حاول لاحقاً.",
  );
  assert.equal(
    metricErrorLabel("random failure"),
    "تعذّر تحديث أرقام هذه المنصة.",
  );
});

test("a partial error with values is marked partial, not total failure", () => {
  const freshness = metricsFreshness(
    metric({ error: "تعذّر تحميل بعض مقاييس Facebook: post_impressions" }),
    Date.now(),
    { hasValues: true },
  );
  assert.equal(freshness.label, "قراءة جزئية — بعض المقاييس غير متاحة");
  assert.equal(freshness.stale, true);
});

test("the busiest channel is the one shown first", () => {
  const lead = primaryMetric([
    metric({ channel: "facebook", likes: 1 }),
    metric({ channel: "instagram", likes: 90 }),
  ]);
  assert.equal(lead.channel, "instagram");
});

test("one channel is its own primary", () => {
  assert.equal(primaryMetric([metric()])?.channel, "facebook");
  assert.equal(primaryMetric([]), null);
});

test("engagement rate uses the defined four interaction counters and reach", () => {
  assert.equal(
    engagementRateByReach(
      metric({ reach: 1000, likes: 60, comments: 10, shares: 20, saves: 10 }),
    ),
    10,
  );
  assert.equal(
    engagementRateByReach(metric({ reach: 1000, likes: 20, comments: null })),
    null,
    "a missing counter must not be treated as zero",
  );
  assert.equal(engagementRateByReach(metric({ reach: 0, likes: 1 })), null);
});

test("engagement count sums the counters and ignores reach", () => {
  assert.equal(
    engagementCount(
      metric({ likes: 3, comments: 2, shares: 1, saves: 4, reach: 9000 }),
    ),
    10,
  );
  assert.equal(engagementCount(null), 0);
});

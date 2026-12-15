import assert from "node:assert/strict";
import test from "node:test";
import {
  catalogCardCompletion,
  parseLastPublication,
  canVerifyProductFacebookPublication,
  publicationPollInterval,
  previousPublications,
  publicationProgress,
  publicationJobErrorLabel,
  publicationBlockerNotice,
  publicationJobStatusLabel,
  publicationQuota,
  reviewProductIssue,
} from "./catalog-card.ts";

test("incomplete drafts expose their first field and at most two short labels", () => {
  assert.deepEqual(
    catalogCardCompletion(["price", "currency", "availability", "media"]),
    {
      firstField: "price",
      labels: ["السعر", "العملة"],
      remaining: 2,
    },
  );
  assert.deepEqual(catalogCardCompletion(["media", "media"]), {
    firstField: "media",
    labels: ["الصورة أو الفيديو"],
    remaining: 0,
  });
});

test("complete products have no completion target and unknown fields are ignored", () => {
  assert.deepEqual(catalogCardCompletion(["unknown", "constructor"]), {
    firstField: null,
    labels: [],
    remaining: 0,
  });
});

test("a job's error code is read as a sentence, an unknown one is not swallowed", () => {
  assert.match(publicationJobErrorLabel("PRODUCT_POST_TEXT_TOO_LONG"), /2200/);
  assert.equal(
    publicationJobErrorLabel("META_ACCOUNT_NOT_CONNECTED"),
    "الحساب الذي اختير لهذه العملية لم يعد مرتبطاً. أعد ربطه ثم حاول مجدداً.",
  );
  // The queue can also store a sentence it wrote itself, or Meta's own words.
  assert.equal(
    publicationJobErrorLabel("تعذّر النشر: انتهت صلاحية الربط."),
    "تعذّر النشر: انتهت صلاحية الربط.",
  );
  // Codes the publisher can emit beyond the first ten are translated too, so a
  // merchant never reads INSTAGRAM_CAROUSEL_REQUIRES_2_TO_10_ITEMS as itself.
  assert.match(
    publicationJobErrorLabel("INSTAGRAM_CAROUSEL_REQUIRES_2_TO_10_ITEMS") ?? "",
    /عنصرين إلى عشرة/,
  );
  assert.match(
    publicationJobErrorLabel("META_RESPONSE_MISSING_POST_ID") ?? "",
    /راجع حساب المنصة/,
  );
  // An unmapped code keeps its token inside an Arabic sentence: the row stays
  // readable and the token stays available for support.
  assert.equal(
    publicationJobErrorLabel("SOMETHING_NEW_FROM_META"),
    "تعذر النشر (SOMETHING_NEW_FROM_META). أعد المحاولة، وإن تكرر فتحقق من الحساب وبيانات المنتج.",
  );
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

test("one badge per product, and the server's blockers come first", () => {
  const base = { instagramSelected: true, text: "نص قصير" };
  assert.equal(
    reviewProductIssue({ mediaUrls: [], publicationBlockers: ["media"] }, base),
    "needs_media",
  );
  // A product with no photo is refused on Facebook too: this used to read «جاهز».
  assert.equal(
    reviewProductIssue(
      { mediaUrls: [], publicationBlockers: ["media"] },
      { ...base, instagramSelected: false },
    ),
    "needs_media",
  );
  // Missing price, currency or availability has its own badge.
  assert.equal(
    reviewProductIssue(
      { mediaUrls: ["a"], publicationBlockers: ["price"] },
      base,
    ),
    "missing_fields",
  );
  assert.equal(
    reviewProductIssue(
      { mediaUrls: ["a"], publicationBlockers: ["media", "price"] },
      base,
    ),
    "needs_media",
  );
  assert.equal(
    reviewProductIssue({ mediaUrls: ["a"], publicationBlockers: [] }, base),
    "ready",
  );
  assert.equal(
    reviewProductIssue(
      { mediaUrls: ["a"], publicationBlockers: [] },
      { ...base, text: "ا".repeat(2201) },
    ),
    "text_too_long",
  );
  // Facebook accepts the long text, so nothing blocks it there.
  assert.equal(
    reviewProductIssue(
      { mediaUrls: ["a"], publicationBlockers: [] },
      { ...base, instagramSelected: false, text: "ا".repeat(2201) },
    ),
    "ready",
  );
});

test("the blocked product is named with what it lacks, and its companions counted", () => {
  assert.equal(publicationBlockerNotice([]), null);
  assert.equal(
    publicationBlockerNotice([
      {
        name: "شاي",
        publicationBlocked: false,
        publicationBlockerMessages: [],
      },
    ]),
    null,
  );
  assert.deepEqual(
    publicationBlockerNotice([
      {
        name: "شاي",
        publicationBlocked: false,
        publicationBlockerMessages: [],
      },
      {
        name: "بن",
        publicationBlocked: true,
        publicationBlockerMessages: ["السعر"],
      },
      {
        name: "سكر",
        publicationBlocked: true,
        publicationBlockerMessages: ["السعر", "صورة أو فيديو واحد على الأقل"],
      },
    ]),
    { name: "بن", messages: ["السعر"], others: 1 },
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
    previousPublications(product, [
      { channel: "facebook", accountId: "page-1" },
    ]),
    {
      count: 1,
      channels: ["facebook"],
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
  // Two accounts on the same channel are one channel, not two sentences.
  assert.deepEqual(both.channels, ["instagram", "facebook"]);
  assert.equal(both.latest?.channel, "instagram");
  // A destination never used before is not a duplicate.
  assert.deepEqual(
    previousPublications(product, [
      { channel: "instagram", accountId: "other" },
    ]),
    { count: 0, channels: [], latest: null },
  );
});

test("a finished batch says it finished, not three zeros", () => {
  assert.deepEqual(
    publicationProgress({
      total: 6,
      successful: 6,
      failed: 0,
      inProgress: 0,
      needsAction: 0,
    }),
    {
      state: "complete",
      total: 6,
      settled: 6,
      successful: 6,
      unattended: 0,
      needsAction: 0,
    },
  );
  // Still running: the moving number is what has settled, not what succeeded.
  const running = publicationProgress({
    total: 6,
    successful: 2,
    failed: 1,
    inProgress: 3,
    needsAction: 0,
  });
  assert.equal(running.state, "running");
  assert.equal(running.settled, 3);
  // Nothing in flight, one row the queue gave up on: not complete.
  const stuck = publicationProgress({
    total: 6,
    successful: 4,
    failed: 1,
    inProgress: 0,
    needsAction: 1,
  });
  assert.equal(stuck.state, "incomplete");
  assert.equal(stuck.unattended, 2);
  assert.equal(stuck.needsAction, 1);
  // All failed is incomplete, never complete-by-vacuity.
  const allFailed = publicationProgress({
    total: 3,
    successful: 0,
    failed: 3,
    inProgress: 0,
    needsAction: 0,
  });
  assert.equal(allFailed.state, "incomplete");
  assert.equal(allFailed.settled, 3);
  // An empty batch draws nothing at all.
  assert.equal(
    publicationProgress({
      total: 0,
      successful: 0,
      failed: 0,
      inProgress: 0,
      needsAction: 0,
    }).state,
    "empty",
  );
});

test("a job status has one wording, and it never comes back as a code", () => {
  assert.equal(publicationJobStatusLabel("published"), "تم النشر بنجاح");
  assert.equal(publicationJobStatusLabel("action_required"), "يحتاج إلى إجراء");
  // A status the app has not learned yet reads as Arabic, not as `paused`.
  assert.equal(publicationJobStatusLabel("paused"), "حالة غير معروفة");
  assert.equal(publicationJobStatusLabel(null), "حالة غير معروفة");
});

test("the last batch survives a restart, and only while it is still the last batch", () => {
  const now = Date.parse("2026-12-04T12:00:00Z");
  const raw = JSON.stringify({
    requestKey: "req-1",
    at: "2026-12-04T09:00:00Z",
  });
  assert.deepEqual(parseLastPublication(raw, now), { requestKey: "req-1" });
  // Paused batches can survive a monthly renewal.
  assert.deepEqual(
    parseLastPublication(
      JSON.stringify({ requestKey: "req-1", at: "2026-12-03T09:00:00Z" }),
      now,
    ),
    { requestKey: "req-1" },
  );
  // A batch older than 45 days is no longer news.
  assert.equal(
    parseLastPublication(
      JSON.stringify({ requestKey: "req-1", at: "2026-10-01T09:00:00Z" }),
      now,
    ),
    null,
  );
  // A clock set forward by a week must not resurrect an old key.
  assert.equal(
    parseLastPublication(
      JSON.stringify({ requestKey: "req-1", at: "2026-12-11T09:00:00Z" }),
      now,
    ),
    null,
  );
  // Small drift is tolerated.
  assert.deepEqual(
    parseLastPublication(
      JSON.stringify({ requestKey: "req-2", at: "2026-12-04T12:02:00Z" }),
      now,
    ),
    { requestKey: "req-2" },
  );
  // Unreadable or malformed storage reads as nothing, never as a crash.
  assert.equal(parseLastPublication(null, now), null);
  assert.equal(parseLastPublication("{", now), null);
  assert.equal(parseLastPublication("[]", now), null);
  assert.equal(
    parseLastPublication(JSON.stringify({ at: "2026-12-04T09:00:00Z" }), now),
    null,
  );
  assert.equal(
    parseLastPublication(
      JSON.stringify({ requestKey: "  ", at: "2026-12-04T09:00:00Z" }),
      now,
    ),
    null,
  );
  assert.equal(
    parseLastPublication(
      JSON.stringify({ requestKey: "r", at: "not a date" }),
      now,
    ),
    null,
  );
});

test("quota-paused publication is explained and polled less frequently", () => {
  const error = "SUBSCRIPTION_LIMIT_REACHED:posts";
  assert.match(publicationJobStatusLabel("queued", error), /تجدد/);
  assert.match(publicationJobErrorLabel(error), /تلقائي/);
  assert.equal(
    publicationPollInterval({
      summary: { inProgress: 1 },
      jobs: [{ status: "queued", error }],
    }),
    60000,
  );
  assert.equal(
    publicationPollInterval({
      summary: { inProgress: 1 },
      jobs: [{ status: "processing" }],
    }),
    2000,
  );
  assert.equal(
    publicationPollInterval({ summary: { inProgress: 0 }, jobs: [] }),
    false,
  );
});

test("a duplicate legacy publication explains why blind retry is blocked", () => {
  assert.match(
    publicationJobErrorLabel("PRODUCT_PUBLICATION_DUPLICATE_IN_FLIGHT"),
    /تجنب تكرار النشر/,
  );
});

test("only eligible uncertain Facebook jobs offer verification", () => {
  const job = {
    channel: "facebook",
    status: "action_required",
    postId: "post",
    error: "PUBLISH_RESULT_UNCERTAIN",
  };
  assert.equal(canVerifyProductFacebookPublication(job), true);
  assert.equal(
    canVerifyProductFacebookPublication({
      ...job,
      error: "META_GRAPH_NETWORK_FAILED:feed",
    }),
    true,
  );
  assert.equal(
    canVerifyProductFacebookPublication({ ...job, channel: "instagram" }),
    false,
  );
  assert.equal(
    canVerifyProductFacebookPublication({ ...job, postId: null }),
    false,
  );
  assert.equal(
    canVerifyProductFacebookPublication({
      ...job,
      error: "META_ACCOUNT_NOT_CONNECTED",
    }),
    false,
  );
  assert.equal(
    canVerifyProductFacebookPublication({ ...job, status: "published" }),
    false,
  );
});

test("Instagram uncertainty explicitly requires manual review", () => {
  assert.match(
    publicationJobErrorLabel("PUBLISH_RESULT_UNCERTAIN", "instagram"),
    /لا يتوفر تحقق آلي/,
  );
  assert.doesNotMatch(
    publicationJobErrorLabel("PUBLISH_RESULT_UNCERTAIN", "facebook"),
    /إنستغرام/,
  );
});

test("an uncertain Facebook network error never invites blind retry", () => {
  const label = publicationJobErrorLabel(
    "META_GRAPH_NETWORK_FAILED:media_creation",
    "facebook",
    true,
  );
  assert.match(label, /قبل إعادة المحاولة/);
  assert.match(label, /مكرر/);
});

test("publication errors explain unsupported aspect ratios and temporary storage", () => {
  assert.match(
    publicationJobErrorLabel("The aspect ratio is not supported.", "instagram"),
    /أبعاد/,
  );
  assert.match(
    publicationJobErrorLabel("SUPABASE_STORAGE_READ_HTTP_503", "instagram"),
    /مؤقت/,
  );
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import test from "node:test";
import {
  LINK_REVIEW_WAITING_SLA_MS,
  describeLinkReviewWaitingAr,
  canAcceptReviews,
  reviewPhotoSelection,
  buildAcceptLinkDecisions,
  buildCheckedPhotoDecisions,
  chunkLinkReviewDecisions,
  describeLinkReviewBatchOutcome,
  describeLinkSuccess,
  describeLinkReviewMergeNotice,
  runLinkReviewDecisionBatches,
  describeLinkRuleAr,
  linkActionLabel,
  linkRejectionSummary,
  formatGapAr,
  formatSenderIdentity,
  isUndoWindowOpen,
  linkAutomationLabelAr,
  linkEvidenceChips,
  mixedAlbumCauseAr,
  undirectedMessagePairKey,
  undoSecondsRemaining,
  bundleOverrideErrorMessageAr,
  bundleOverrideCodeFromError,
  LINK_REVIEW_BATCH_LIMIT,
  LINK_REVIEW_UNDO_WINDOW_MS,
} from "./whatsapp-link-review-copy.ts";

test("Finding 14: link evidence chips explain the pairing in Arabic without raw English codes", () => {
  assert.equal(describeLinkRuleAr("model_or_sku"), "تطابق كود الموديل أو SKU");
  assert.equal(
    describeLinkRuleAr(null, "SAME_GROUP_SENDER_AND_TIME_ONLY_REQUIRES_REVIEW"),
    "نفس المُرسل والتوقيت فقط",
  );
  const chips = linkEvidenceChips({
    rule: "unambiguous_album",
    confidence: 0.9,
    evidence: {
      rule: "unambiguous_album",
      gapMs: 20_000,
      sharedSkus: ["code:23505"],
    },
  });
  assert.deepEqual(chips, [
    "ألبوم واحد بلا التباس",
    "code:23505",
    "بفارق 20 ث بعد النص",
    "درجة المطابقة 90 من 100",
  ]);
  assert.equal(formatGapAr(-90_000), "بفارق 1.5 د قبل النص");
});

test("Finding 14: per-photo uncheck excludes unchecked photos from accept batch", () => {
  const decisions = buildCheckedPhotoDecisions({
    sourceMessageId: "text-1",
    candidateMessageIds: ["photo-1", "photo-2", "photo-3", "photo-2"],
    excludedMessageIds: new Set(["photo-2"]),
    decision: "accepted",
  });
  assert.deepEqual(decisions, [
    {
      firstMessageId: "text-1",
      secondMessageId: "photo-1",
      decision: "accepted",
    },
    {
      firstMessageId: "text-1",
      secondMessageId: "photo-3",
      decision: "accepted",
    },
  ]);
  assert.deepEqual(
    buildCheckedPhotoDecisions({
      sourceMessageId: "text-1",
      candidateMessageIds: ["photo-1"],
      excludedMessageIds: new Set(["photo-1"]),
      decision: "accepted",
    }),
    [],
    "unchecking every photo yields no accept decision",
  );
});

test("Finding 14: 5-second undo window opens immediately and closes at 5000ms", () => {
  const t0 = 1_000_000;
  assert.equal(isUndoWindowOpen(t0, t0), true);
  assert.equal(undoSecondsRemaining(t0, t0), 5);
  assert.equal(undoSecondsRemaining(t0, t0 + 4_100), 1);
  assert.equal(isUndoWindowOpen(t0, t0 + LINK_REVIEW_UNDO_WINDOW_MS), false);
  assert.equal(undoSecondsRemaining(t0, t0 + 5_000), 0);
});

test("Finding 14: sender and automation labels are Arabic", () => {
  assert.equal(linkAutomationLabelAr("auto"), "ربط تلقائي");
  assert.equal(linkAutomationLabelAr("suggest"), "اقتراحات فقط");
  assert.equal(linkAutomationLabelAr("manual"), "ربط يدوي");
  assert.equal(
    formatSenderIdentity({
      senderKey: "phone:967777123456",
      phoneDigits: "967777123456",
    }),
    "+967777123456",
  );
  assert.equal(
    formatSenderIdentity({
      senderKey: "lid:184920173645",
      lidId: "184920173645",
    }),
    "معرّف خصوصية (18492017…)",
  );
});

test("Finding 14: relative media fallback resolves to absolute URL for expo-image", async () => {
  const { absoluteLinkReviewMediaUrl } =
    await import("./whatsapp-link-review-copy.ts");
  assert.equal(
    absoluteLinkReviewMediaUrl(
      "/api/social/whatsapp/media/m1",
      "localhost:5000",
    ),
    "http://localhost:5000/api/social/whatsapp/media/m1",
  );
  assert.equal(
    absoluteLinkReviewMediaUrl(
      "https://cdn.example.com/api/social/whatsapp/public-media/m1?expires=1",
      "app.example.com",
    ),
    "https://cdn.example.com/api/social/whatsapp/public-media/m1?expires=1",
  );
});

test("describeLinkRuleAr translates all 11 server WHATSAPP_BUNDLE_REASON codes without falling back", () => {
  const fallback = describeLinkRuleAr();
  const serverReasons = [
    "WHATSAPP_REPLY_REFERENCE",
    "WHATSAPP_REPLY_REFERENCE_REQUIRES_REVIEW",
    "WHATSAPP_UNAMBIGUOUS_PRODUCT_ALBUM",
    "WHATSAPP_ALBUM_REFERENCE",
    "WHATSAPP_PRODUCT_NAME_REFERENCE",
    "WHATSAPP_PRODUCT_CONTINUATION",
    "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR",
    "WHATSAPP_PRODUCT_NAME_REQUIRES_REVIEW",
    "WHATSAPP_MEDIA_SEQUENCE_REQUIRES_REVIEW",
    "SAME_GROUP_SENDER_AND_TIME_ONLY_REQUIRES_REVIEW",
    "WHATSAPP_VISION_MATCH_REQUIRES_REVIEW",
  ];
  for (const reason of serverReasons) {
    const label = describeLinkRuleAr(null, reason);
    assert.notEqual(label, fallback, `drifted or missing label for ${reason}`);
  }
});

test("undirectedMessagePairKey collapses mirrored A->B and B->A pairs identically", () => {
  assert.equal(
    undirectedMessagePairKey("msg-a", "msg-b"),
    undirectedMessagePairKey("msg-b", "msg-a"),
  );
  assert.notEqual(
    undirectedMessagePairKey("msg-a", "msg-b"),
    undirectedMessagePairKey("msg-a", "msg-c"),
  );
});

test("buildAcceptLinkDecisions sends a single edge for confirmed albums (full or partial selection)", () => {
  // All 4 photos checked -> 1 edge targeting candidateMessageId, 0 exclusions.
  const fullAlbum = buildAcceptLinkDecisions({
    sourceMessageId: "text-1",
    candidateMessageId: "photo-2",
    candidateMessageIds: ["photo-1", "photo-2", "photo-3", "photo-4"],
    checkedMessageIds: ["photo-1", "photo-2", "photo-3", "photo-4"],
    isConfirmedAlbum: true,
  });
  assert.deepEqual(fullAlbum, {
    decisions: [
      {
        firstMessageId: "text-1",
        secondMessageId: "photo-2",
        decision: "accepted",
      },
    ],
    excludedMessageIds: [],
  });

  // Unchecking the default candidateMessageId picks the first kept photo + returns excluded ids.
  const partialAlbum = buildAcceptLinkDecisions({
    sourceMessageId: "text-1",
    candidateMessageId: "photo-1",
    candidateMessageIds: ["photo-1", "photo-2", "photo-3"],
    checkedMessageIds: ["photo-2", "photo-3"],
    isConfirmedAlbum: true,
  });
  assert.deepEqual(partialAlbum, {
    decisions: [
      {
        firstMessageId: "text-1",
        secondMessageId: "photo-2",
        decision: "accepted",
      },
    ],
    excludedMessageIds: ["photo-1"],
  });

  // Unchecking every photo produces no decisions.
  const emptyAlbum = buildAcceptLinkDecisions({
    sourceMessageId: "text-1",
    candidateMessageId: "photo-1",
    candidateMessageIds: ["photo-1", "photo-2"],
    checkedMessageIds: [],
    isConfirmedAlbum: true,
  });
  assert.deepEqual(emptyAlbum.decisions, []);
  assert.deepEqual(emptyAlbum.excludedMessageIds, ["photo-1", "photo-2"]);

  // Explicit non-album multi-photo group keeps per-photo batch decisions.
  const nonAlbum = buildAcceptLinkDecisions({
    sourceMessageId: "text-1",
    candidateMessageId: "photo-1",
    candidateMessageIds: ["photo-1", "photo-2", "photo-3"],
    checkedMessageIds: ["photo-1", "photo-3"],
    isConfirmedAlbum: false,
  });
  assert.deepEqual(nonAlbum.decisions, [
    {
      firstMessageId: "text-1",
      secondMessageId: "photo-1",
      decision: "accepted",
    },
    {
      firstMessageId: "text-1",
      secondMessageId: "photo-3",
      decision: "accepted",
    },
  ]);
  assert.deepEqual(nonAlbum.excludedMessageIds, ["photo-2"]);
});

test("batch chunking never exceeds the server's 25-decision cap", () => {
  const make = (count) =>
    Array.from({ length: count }, (_, index) => ({ index }));
  assert.equal(LINK_REVIEW_BATCH_LIMIT, 25);

  const cases = [1, 25, 26, 50, 51, 100];
  for (const count of cases) {
    const chunks = chunkLinkReviewDecisions(make(count));
    const sizes = chunks.map((chunk) => chunk.length);
    assert.equal(
      Math.max(...sizes, 0) <= LINK_REVIEW_BATCH_LIMIT,
      true,
      `${count} decisions produced a chunk of ${Math.max(...sizes)}`,
    );
    assert.equal(
      chunks.flat().length,
      count,
      `${count} decisions lost in chunking`,
    );
    assert.equal(
      chunks.length,
      Math.ceil(count / LINK_REVIEW_BATCH_LIMIT),
      `${count} decisions need ${Math.ceil(count / LINK_REVIEW_BATCH_LIMIT)} requests`,
    );
  }
  assert.deepEqual(chunkLinkReviewDecisions([]), []);
});

test("a merge between cards is named while the undo window is open", () => {
  // A plain extension of one bundle absorbs nothing and must stay quiet, or the
  // notice would fire on every accept and mean nothing.
  assert.equal(describeLinkReviewMergeNotice(0), null);
  assert.equal(describeLinkReviewMergeNotice(-1), null);
  assert.equal(describeLinkReviewMergeNotice(Number.NaN), null);

  const one = describeLinkReviewMergeNotice(1);
  assert.match(one ?? "", /دُمجت حزمة أخرى/);
  // The undo affordance is the whole point: the merchant can still take it back.
  assert.match(one ?? "", /التراجع/);

  const many = describeLinkReviewMergeNotice(3);
  assert.match(many ?? "", /3/);
  assert.match(many ?? "", /التراجع/);
  // Two bundles involved is one absorbed — the copy must not double-count.
  assert.notEqual(one, many);
});

test("a chunk that fails is reported alone and stops the run without replaying saved pairs", async () => {
  const decisions = Array.from({ length: 100 }, (_, index) => ({
    firstMessageId: `first-${index}`,
    secondMessageId: `second-${index}`,
  }));
  const requested = [];
  const outcome = await runLinkReviewDecisionBatches(
    decisions,
    async (chunk) => {
      requested.push(chunk.length);
      if (requested.length === 2) throw new Error("network down");
      return {
        results: chunk.map(() => ({ ok: true, contentBundleId: "b-1" })),
      };
    },
  );

  // 100 decisions at 25 per request: 4 chunks, the second threw.
  assert.deepEqual(requested, [25, 25]);
  assert.equal(outcome.succeeded.length, 25);
  assert.equal(outcome.failed.length, 75);
  assert.deepEqual(outcome.failedChunkIndexes, [1]);
  // No pair appears in both lists: a saved decision is never replayed.
  const saved = new Set(outcome.succeeded.map((entry) => entry.index));
  assert.equal(
    outcome.failed.some((entry) => saved.has(entry.index)),
    false,
  );
  assert.deepEqual(outcome.succeeded[0].result, {
    ok: true,
    contentBundleId: "b-1",
  });
});

test("per-item failures keep the rest of the chunk and surface their server bundle id", async () => {
  const decisions = ["a", "b", "c"].map((id) => ({ id }));
  const outcome = await runLinkReviewDecisionBatches(
    decisions,
    async (chunk) => ({
      results: chunk.map((item) =>
        item.id === "b"
          ? { ok: false, code: "ASSOCIATION_DECISION_CONFLICT" }
          : { ok: true, contentBundleId: `bundle-${item.id}` },
      ),
    }),
  );

  assert.equal(outcome.succeeded.length, 2);
  assert.equal(outcome.failed.length, 1);
  assert.equal(outcome.failed[0].decision.id, "b");
  assert.equal(outcome.failed[0].result?.code, "ASSOCIATION_DECISION_CONFLICT");
  // submitted in a single request — three decisions are under the cap
  assert.equal(outcome.failedChunkIndexes.length, 0);
});

test("partial-batch copy names both counts in Arabic and stays silent on full success", () => {
  assert.equal(
    describeLinkReviewBatchOutcome({ succeeded: [], failed: [] }),
    null,
  );
  const partial = describeLinkReviewBatchOutcome({
    succeeded: [1, 2, 3],
    failed: [1, 2],
  });
  assert.match(partial, /تم تطبيق 3 قرارات/);
  assert.match(partial, /تعذّر تطبيق قرارين/);
  const total = describeLinkReviewBatchOutcome({ succeeded: [], failed: [1] });
  assert.match(total, /تعذّر تطبيق قرار واحد/);
});

test("pending items for one source share one decision card, contested included; history stays single", async () => {
  const { groupProductReviews } =
    await import("./whatsapp-link-review-copy.ts");
  const item = { groupId: "g", sourceMessage: { id: "anchor" } };
  const items = [
    item,
    { ...item, groupId: "other" },
    { ...item },
    { ...item, evidence: { note: "vision_conflict" } },
  ];
  // Unified decision card (Phase 4): the conflict item joins its source's
  // card as a row instead of standing alone on another page.
  assert.deepEqual(
    groupProductReviews(items, true).map((group) => group.length),
    [3, 1],
  );
  assert.equal(groupProductReviews(items, false).length, 4);
  assert.ok(
    linkEvidenceChips({ evidence: { note: "mixed_album" } })[0].includes(
      "تعارض",
    ),
  );
});

test("large albums expose partial analysis and keep every photo selectable", () => {
  const chips = linkEvidenceChips({
    evidence: {
      note: "incomplete_album",
      analyzedImages: 8,
      expectedImages: 20,
    },
  });
  assert.match(chips[0], /غير مكتمل/);
  assert.ok(chips.includes("الصور المحللة: 8 من 20"));
  const ids = Array.from({ length: 48 }, (_, i) => `img-${i}`);
  const decisions = buildCheckedPhotoDecisions({
    sourceMessageId: "ad",
    candidateMessageIds: ids,
    excludedMessageIds: new Set(["img-45"]),
    decision: "accepted",
  });
  assert.deepEqual(
    chunkLinkReviewDecisions(decisions).map((batch) => batch.length),
    [25, 22],
  );
  assert.ok(decisions.every((d) => d.secondMessageId !== "img-45"));
});

test("group approval and bulk approval reject any selected empty album", () => {
  const album = {
    id: "a",
    sourceMessage: { id: "offer" },
    candidateMessageIds: ["one", "two", "one"],
    candidateMessage: { id: "one" },
  };
  const single = {
    ...album,
    id: "b",
    candidateMessageIds: ["three"],
    candidateMessage: { id: "three" },
  };
  const unchecked = { a: { one: true, two: true } };
  assert.equal(canAcceptReviews([], {}), false);
  assert.equal(canAcceptReviews([album, single], unchecked), false);
  assert.equal(canAcceptReviews([single], unchecked), true);
  assert.equal(canAcceptReviews([album, single], { a: { one: true } }), true);
  const { ids, checked, anchor } = reviewPhotoSelection(album, { one: true });
  assert.deepEqual(ids, ["one", "two"]);
  const plan = buildAcceptLinkDecisions({
    sourceMessageId: "offer",
    candidateMessageId: anchor,
    candidateMessageIds: ids,
    checkedMessageIds: checked,
  });
  assert.deepEqual(
    plan.decisions.map((d) => d.secondMessageId),
    ["two"],
  );
  assert.deepEqual(plan.excludedMessageIds, ["one"]);
});

test("review selection resolves media owners, never file IDs, and refuses missing or self links", () => {
  const item = {
    id: "r",
    sourceMessage: { id: "ad" },
    candidateMessageIds: [],
    candidateMessage: {
      id: "a",
      media: [
        { id: "f1", messageId: "a" },
        { id: "f2", messageId: "b" },
      ],
    },
  };
  assert.deepEqual(reviewPhotoSelection(item, { a: true }).checked, ["b"]);
  assert.equal(canAcceptReviews([item], { r: { a: true, b: true } }), false);
  assert.equal(
    canAcceptReviews([{ ...item, candidateMessage: null }], {}),
    false,
  );
  assert.equal(
    canAcceptReviews([{ ...item, candidateMessage: { id: "ad" } }], {}),
    false,
  );
});

test("review actions identify the suggestion and count selected message IDs", () => {
  assert.equal(linkActionLabel(1, 1), "ربط الرسالتين");
  assert.notEqual(linkActionLabel(3, 3), linkActionLabel(2, 3));
  assert.match(linkActionLabel(0, 3), /المحدّد/);
  assert.equal(
    linkRejectionSummary("عرض\nساعة", "صورة", "2"),
    "الاقتراح 2 · عرض ساعة ↔ صورة",
  );
  assert.match(linkRejectionSummary("عرض".repeat(40), "صورة"), /… ↔ صورة$/);
});

test("link evidence handles nearby sender aliases and does not invent a reason", () => {
  assert.equal(
    describeLinkRuleAr("same_sender_nearby"),
    describeLinkRuleAr(null, "nearby_same_sender"),
  );
  assert.match(describeLinkRuleAr(null, "unknown"), /لا تتوفر/);
});

test("link notices distinguish approvals from other decisions and name only failed links", () => {
  assert.equal(describeLinkSuccess(3), "تم اعتماد 3 روابط بنجاح.");
  assert.equal(describeLinkSuccess(2), "تم اعتماد رابطين بنجاح.");
  assert.equal(
    describeLinkReviewBatchOutcome({ succeeded: [1], failed: [2, 3] }, true),
    "تم اعتماد رابط واحد. تعذّر اعتماد رابطين.",
  );
  assert.equal(
    describeLinkReviewBatchOutcome({ succeeded: [], failed: [1, 2, 3] }, true),
    "تعذّر اعتماد 3 روابط.",
  );
});

test("album reading hints are bounded and use only known labels", () => {
  const chips = linkEvidenceChips({
    evidence: {
      imageRoles: { x: "specs", y: "specs", z: "size", w: "untrusted" },
    },
  });
  assert.ok(chips.includes("محتوى محتمل: مواصفات · مقاسات"));
  assert.ok(!chips.join("").includes("untrusted"));
});

test("a conflict cannot be hidden by a high score and OCR units stay distinct", async () => {
  const { reviewTier } = await import("./whatsapp-link-review-copy.ts");
  assert.equal(
    reviewTier({ confidence: 0.98, evidence: { note: "mixed_album" } }),
    "conflict",
  );
  assert.equal(reviewTier({ confidence: 0.76 }), "strong");
  assert.equal(reviewTier({ confidence: 0.6 }), "review");
  assert.ok(
    linkEvidenceChips({
      evidence: { specifications: { speedRPM: 6800, batteryMAh: 600 } },
    }).includes("من الصور: 6800 RPM · 600 mAh"),
  );
});

test("informational vision review notes show Arabic labels without being tagged as conflicts", async () => {
  const { reviewTier } = await import("./whatsapp-link-review-copy.ts");
  for (const [note, expected] of [
    ["ambiguous_match", "يوجد أكثر من إعلان متقارب في النتيجة"],
    ["weak_match", "تطابق بصري ضعيف — يحتاج تأكيدًا"],
    ["brand_not_in_text", "العلامة على الصورة غير مذكورة في النص"],
  ]) {
    assert.ok(
      linkEvidenceChips({ evidence: { note } }).includes(expected),
      `missing Arabic chip for ${note}`,
    );
    assert.notEqual(
      reviewTier({ confidence: 0.6, evidence: { note } }),
      "conflict",
      `${note} should not be classified as conflict`,
    );
  }
});

test("every bundle override refusal code names its own fix in Arabic", () => {
  // One sentence per server rule: the move-with-caption refusal must not
  // read like the bundle-not-found one, or the merchant cannot tell what
  // to change. Unknown codes stay null so the caller falls back.
  const codes = [
    "BUNDLE_NOT_FOUND",
    "MESSAGE_NOT_IN_BUNDLE",
    "BUNDLE_TOO_LARGE",
    "INVALID_CHOICE",
    "MOVE_TARGET_NOT_FOUND",
    "MOVE_SENDER_MISMATCH",
    "MOVE_BLOCKED_BY_REJECTION",
    "MOVE_WITH_TEXT_NOT_ALLOWED",
    "MOVE_WITH_CAPTION_NOT_ALLOWED",
    "MOVE_MEDIA_NOT_STORED",
    "BUNDLE_TOO_SMALL_TO_REMOVE",
    "PRIMARY_AD_REQUIRES_TEXT",
    "COVER_MEDIA_INVALID",
    "MULTIPLE_PRIMARY_ADS",
    "MULTIPLE_COVERS",
  ];
  const sentences = codes.map((code) => {
    const sentence = bundleOverrideErrorMessageAr(code);
    assert.ok(sentence, `${code} needs its own Arabic sentence`);
    assert.match(sentence, /[\u0600-\u06FF]/, `${code} must be Arabic`);
    return sentence;
  });
  assert.equal(
    new Set(sentences).size,
    codes.length,
    "each refusal rule reads differently",
  );
  assert.match(
    bundleOverrideErrorMessageAr("MOVE_WITH_CAPTION_NOT_ALLOWED"),
    /تعليقًا/,
  );
  assert.equal(bundleOverrideErrorMessageAr("SOMETHING_NEW"), null);
  assert.equal(bundleOverrideErrorMessageAr(undefined), null);
  assert.equal(bundleOverrideErrorMessageAr(null), null);
});

test("the refusal code is read off an ApiError-shaped failure, nothing else", () => {
  assert.equal(
    bundleOverrideCodeFromError({
      data: { code: "MOVE_WITH_CAPTION_NOT_ALLOWED" },
    }),
    "MOVE_WITH_CAPTION_NOT_ALLOWED",
  );
  // Composed with the copy map, a shaped failure yields its sentence.
  assert.match(
    bundleOverrideErrorMessageAr(
      bundleOverrideCodeFromError({
        data: { code: "MOVE_WITH_TEXT_NOT_ALLOWED" },
      }),
    ),
    /نصًّا/,
  );
  assert.equal(bundleOverrideCodeFromError({ data: null }), null);
  assert.equal(bundleOverrideCodeFromError({ data: { code: 409 } }), null);
  assert.equal(bundleOverrideCodeFromError(new Error("boom")), null);
  assert.equal(bundleOverrideCodeFromError(null), null);
  assert.equal(bundleOverrideCodeFromError(undefined), null);
});

test("expired photos are named in the chips instead of reading as a failed analysis", () => {
  // The pass no longer counts photos WhatsApp stopped serving as outstanding,
  // so an album can be complete with fewer images than it was posted with. The
  // chip says why the album is thinner.
  const chips = linkEvidenceChips({
    rule: "vision",
    confidence: 0.75,
    evidence: {
      rule: "vision",
      expectedImages: 2,
      analyzedImages: 2,
      expiredImages: 3,
    },
  });
  assert.ok(
    chips.some((chip) => chip.includes("3") && chip.includes("لم تعد متاحة")),
    `expected an expiry chip, got ${JSON.stringify(chips)}`,
  );

  const noneExpired = linkEvidenceChips({
    rule: "vision",
    evidence: {
      rule: "vision",
      expectedImages: 2,
      analyzedImages: 2,
      expiredImages: 0,
    },
  });
  assert.ok(!noneExpired.some((chip) => chip.includes("لم تعد متاحة")));
});

test("a mixed album names the condition behind it instead of one vague sentence", () => {
  const targets = linkEvidenceChips({
    rule: "vision",
    evidence: { rule: "vision", note: "mixed_album", cause: "targets" },
  });
  assert.ok(
    targets.some((chip) => chip.includes("أكثر من إعلان")),
    `expected the multi-ad sentence, got ${JSON.stringify(targets)}`,
  );

  const categories = linkEvidenceChips({
    rule: "vision",
    evidence: {
      rule: "vision",
      note: "mixed_album",
      cause: "targets+categories",
    },
  });
  assert.ok(
    categories.some((chip) => chip.includes("أكثر من إعلان")),
    "the strongest cause wins when several fired",
  );

  // Unknown or absent cause keeps the general sentence: a card must still say
  // something true rather than falling silent.
  for (const cause of [undefined, null, "something_new"]) {
    const chips = linkEvidenceChips({
      rule: "vision",
      evidence: { rule: "vision", note: "mixed_album", cause },
    });
    assert.ok(
      chips.some((chip) => chip.includes("تعارض بصري")),
      `expected the general sentence for ${String(cause)}, got ${JSON.stringify(chips)}`,
    );
  }
});

test("mixedAlbumCauseAr maps each cause and rejects nonsense", () => {
  assert.match(String(mixedAlbumCauseAr("categories")), /أكثر من نوع منتج/);
  assert.match(String(mixedAlbumCauseAr("models")), /موديل/);
  assert.match(String(mixedAlbumCauseAr("logo_only")), /شعار/);
  assert.match(String(mixedAlbumCauseAr("multiple_products")), /عدة منتجات/);
  assert.match(String(mixedAlbumCauseAr("conflict")), /تعارض/);
  assert.equal(mixedAlbumCauseAr(undefined), null);
  assert.equal(mixedAlbumCauseAr(42), null);
  assert.equal(mixedAlbumCauseAr(""), null);
});

const here = path.dirname(fileURLToPath(import.meta.url));
const hours = (n) => n * 60 * 60_000;
const nowMs = new Date("2026-12-26T12:00:00Z").getTime();

test("a card that has waited longer than the SLA says how long", () => {
  // The live inbox holds 311 pending cards, 300 of them older than two days and
  // the oldest three weeks old, each rendered exactly like a fresh suggestion.
  assert.equal(
    describeLinkReviewWaitingAr(new Date(nowMs - hours(24)), nowMs),
    null,
    "a day-old card is still new work",
  );
  assert.equal(
    describeLinkReviewWaitingAr(new Date(nowMs - hours(48)), nowMs),
    null,
    "the SLA boundary is exclusive: exactly two days is not yet overdue",
  );
  const twoDays = describeLinkReviewWaitingAr(
    new Date(nowMs - hours(49)),
    nowMs,
  );
  assert.equal(twoDays, "بانتظار قرارك منذ يومين");
  const threeDays = describeLinkReviewWaitingAr(
    new Date(nowMs - hours(72)),
    nowMs,
  );
  assert.match(String(threeDays), /^بانتظار قرارك منذ (٣|3) أيام$/);
  const elevenDays = describeLinkReviewWaitingAr(
    new Date(nowMs - hours(24 * 11)),
    nowMs,
  );
  assert.match(String(elevenDays), /^بانتظار قرارك منذ (١١|11) يومًا$/);
  // Past a week the relative formatter would print a bare date; the waiting
  // count must keep counting instead.
  const threeWeeks = describeLinkReviewWaitingAr(
    new Date(nowMs - hours(24 * 21)),
    nowMs,
  );
  assert.match(String(threeWeeks), /^بانتظار قرارك منذ (٢١|21) يومًا$/);
});

test("an unreadable age is never reported as an old card", () => {
  // Same rule as the server: a missing field is ignorance, not age.
  for (const value of [null, undefined, "", "not-a-date"]) {
    assert.equal(describeLinkReviewWaitingAr(value, nowMs), null);
  }
  // Clock skew leaves a card that just arrived.
  assert.equal(
    describeLinkReviewWaitingAr(new Date(nowMs + hours(2)), nowMs),
    null,
  );
});

test("the aging chip is last and only appears once the card is overdue", () => {
  const fresh = linkEvidenceChips({
    rule: "vision",
    confidence: 0.8,
    evidence: { rule: "vision", gapMs: 12_000 },
    updatedAt: new Date(nowMs - hours(3)).toISOString(),
  });
  assert.equal(
    fresh.some((chip) => chip.startsWith("بانتظار قرارك")),
    false,
  );
  const old = linkEvidenceChips({
    rule: "vision",
    confidence: 0.8,
    evidence: { rule: "vision", gapMs: 12_000 },
    updatedAt: new Date(nowMs - hours(24 * 9)).toISOString(),
  });
  assert.match(old[old.length - 1], /^بانتظار قرارك منذ/);
  assert.equal(
    old.filter((chip) => chip.startsWith("بانتظار قرارك")).length,
    1,
  );
  // A card without a timestamp keeps its old chips exactly.
  assert.deepEqual(
    linkEvidenceChips({
      rule: "vision",
      confidence: 0.8,
      evidence: { rule: "vision" },
    }),
    linkEvidenceChips({
      rule: "vision",
      confidence: 0.8,
      evidence: { rule: "vision" },
      updatedAt: null,
    }),
  );
});

test("the app and the server agree on the review SLA", () => {
  // The server counts the backlog (`overdueCount`), the app words it. Two copies
  // of one number: if they drift, the count and the label disagree.
  const literal = "= 48 * 60 * 60_000;";
  const server = readFileSync(
    path.join(here, "../../api-server/src/lib/whatsapp-link-review-sla.ts"),
    "utf8",
  );
  assert.ok(server.includes(literal), "server SLA literal");
  assert.ok(
    readFileSync(
      path.join(here, "whatsapp-link-review-copy.ts"),
      "utf8",
    ).includes(literal),
    "mobile SLA literal",
  );
  assert.equal(LINK_REVIEW_WAITING_SLA_MS, 48 * 60 * 60_000);
});

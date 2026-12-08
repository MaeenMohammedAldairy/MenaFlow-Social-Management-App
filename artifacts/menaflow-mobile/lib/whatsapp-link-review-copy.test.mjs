import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAcceptLinkDecisions,
  buildCheckedPhotoDecisions,
  describeLinkRuleAr,
  formatGapAr,
  formatSenderIdentity,
  isUndoWindowOpen,
  linkAutomationLabelAr,
  linkEvidenceChips,
  undirectedMessagePairKey,
  undoSecondsRemaining,
  LINK_REVIEW_UNDO_WINDOW_MS,
} from "./whatsapp-link-review-copy.ts";

test("Finding 14: link evidence chips explain the pairing in Arabic without raw English codes", () => {
  assert.equal(describeLinkRuleAr("model_or_sku"), "تطابق كود الموديل أو SKU");
  assert.equal(describeLinkRuleAr(null, "SAME_GROUP_SENDER_AND_TIME_ONLY_REQUIRES_REVIEW"), "نفس المُرسل والتوقيت فقط");
  const chips = linkEvidenceChips({
    rule: "unambiguous_album",
    confidence: 0.9,
    evidence: { rule: "unambiguous_album", gapMs: 20_000, sharedSkus: ["code:23505"] },
  });
  assert.deepEqual(chips, ["ألبوم واحد بلا التباس", "code:23505", "بفارق 20 ث بعد النص", "ثقة 90٪"]);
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
    { firstMessageId: "text-1", secondMessageId: "photo-1", decision: "accepted" },
    { firstMessageId: "text-1", secondMessageId: "photo-3", decision: "accepted" },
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
  assert.equal(formatSenderIdentity({ senderKey: "phone:967777123456", phoneDigits: "967777123456" }), "+967777123456");
  assert.equal(formatSenderIdentity({ senderKey: "lid:184920173645", lidId: "184920173645" }), "معرّف خصوصية (18492017…)");
});

test("Finding 14: relative media fallback resolves to absolute URL for expo-image", async () => {
  const { absoluteLinkReviewMediaUrl } = await import("./whatsapp-link-review-copy.ts");
  assert.equal(
    absoluteLinkReviewMediaUrl("/api/social/whatsapp/media/m1", "localhost:5000"),
    "http://localhost:5000/api/social/whatsapp/media/m1",
  );
  assert.equal(
    absoluteLinkReviewMediaUrl("https://cdn.example.com/api/social/whatsapp/public-media/m1?expires=1", "app.example.com"),
    "https://cdn.example.com/api/social/whatsapp/public-media/m1?expires=1",
  );
});

test("describeLinkRuleAr translates all 11 server WHATSAPP_BUNDLE_REASON codes without falling back", () => {
  const fallback = "اقتراح ربط يحتاج مراجعة";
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
    decisions: [{ firstMessageId: "text-1", secondMessageId: "photo-2", decision: "accepted" }],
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
    decisions: [{ firstMessageId: "text-1", secondMessageId: "photo-2", decision: "accepted" }],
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
    { firstMessageId: "text-1", secondMessageId: "photo-1", decision: "accepted" },
    { firstMessageId: "text-1", secondMessageId: "photo-3", decision: "accepted" },
  ]);
  assert.deepEqual(nonAlbum.excludedMessageIds, ["photo-2"]);
});

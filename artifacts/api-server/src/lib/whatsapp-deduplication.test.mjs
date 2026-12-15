/**
 * Regression tests covering the WhatsApp message aggregation & link-suggestion
 * deduplication invariants:
 *   1. No mirrored fallback suggestions (`photo -> price` vs `price -> photo`).
 *   2. Multiple album siblings replying to the same offer emit one `album:`
 *      candidate so `selectAutoAcceptableProductBundleSuggestions` keeps it.
 *   3. No mirrored lexical follow-up suggestions on captioned photos.
 *   4. Mixed evidence (`mediaAfterProduct` + `reply`) for the same album keeps
 *      only the strongest reason (`WHATSAPP_REPLY_REFERENCE`).
 *   5. `selectLinkCandidatesToPersist` filters connected components (including
 *      via confirmed album siblings), cross-component rejections/dismissals,
 *      and mirrored group-pair duplicates.
 *   6. `dedupeWhatsAppSenderRows` merges legacy twin `phone:` + `lid:` rows
 *      (including null-`phoneDigits` rows mapped via `lidId`).
 *   7. `visionReviewSuggestions` surfaces `auto`-scored matches for review
 *      when `includeAutoAsReview: true` (`suggest` mode).
 */
import assert from "node:assert/strict";
import test, { mock } from "node:test";

mock.module("@workspace/db", {
  namedExports: {
    db: {},
    menaProductExtractionEvents: {},
    menaWhatsAppGroups: {},
    menaWhatsAppGroupSelections: {},
    menaWhatsAppLinkCandidates: {},
    menaWhatsAppMessageMedia: {},
    menaWhatsAppMessages: {},
  },
});

const {
  findWhatsAppProductBundleSuggestions,
  selectAutoAcceptableProductBundleSuggestions,
  whatsAppSuggestionGroupKey,
  MAX_TEXTLESS_AMBIGUOUS_MEDIA_PER_RUN,
  MAX_TEXT_ANCHORED_AMBIGUOUS_MEDIA_PER_RUN,
  WHATSAPP_BUNDLE_REASON,
} = await import("./whatsapp-association-suggestions.ts");
const { selectLinkCandidatesToPersist, toLinkCandidateRecord } =
  await import("./whatsapp-link-candidates.ts");
const { whatsappAssociationPairKey } =
  await import("./whatsapp-content-association-logic.ts");
const { dedupeWhatsAppSenderRows } =
  await import("./whatsapp-sender-registry.ts");
const { visionReviewSuggestions } =
  await import("./whatsapp-vision-matching.ts");
const { isActivePendingLinkCandidate } =
  await import("./whatsapp-link-review-queries.ts");

const t0 = Date.parse("2026-11-01T10:00:00.000Z");
const iso = (offsetMs) => new Date(t0 + offsetMs).toISOString();

function msg(overrides = {}) {
  const id = overrides.id ?? "m1";
  return {
    id,
    remoteMessageId: overrides.remoteMessageId ?? `remote-${id}`,
    senderId: overrides.senderId ?? "967777000111@s.whatsapp.net",
    textBody: overrides.textBody ?? null,
    caption: overrides.caption ?? null,
    mediaAvailable: overrides.mediaAvailable ?? false,
    mediaGroupId: overrides.mediaGroupId ?? null,
    mediaGroupSource: overrides.mediaGroupSource ?? null,
    messageTimestamp: overrides.messageTimestamp ?? iso(0),
    createdAt: overrides.createdAt ?? iso(0),
    replyToRemoteId: overrides.replyToRemoteId ?? null,
    mediaCount: overrides.mediaCount ?? (overrides.mediaAvailable ? 1 : 0),
    storedMediaCount:
      overrides.storedMediaCount ?? (overrides.mediaAvailable ? 1 : 0),
    workspaceId: "ws-1",
    instanceName: "inst-1",
    groupId: "group-1",
    groupJid: "group@g.us",
  };
}

function flatten(map) {
  return [...map.values()].flat();
}

test("Case 1: photo followed by continuation price text emits one suggestion without reversed mirror", () => {
  const photo = msg({
    id: "photo",
    mediaAvailable: true,
    messageTimestamp: iso(0),
  });
  const price = msg({
    id: "price",
    textBody: "بسعر 150 ريال",
    messageTimestamp: iso(5_000),
  });
  const all = flatten(findWhatsAppProductBundleSuggestions([photo, price]));
  assert.equal(all.length, 1);
  assert.equal(
    whatsappAssociationPairKey(
      all[0].sourceMessageId,
      all[0].candidateMessageId,
    ),
    whatsappAssociationPairKey("photo", "price"),
  );
  assert.notEqual(
    all[0].reason,
    "SAME_GROUP_SENDER_AND_TIME_ONLY_REQUIRES_REVIEW",
  );
});

test("Case 2: two album photos replying to the same offer emit one album reply candidate and remain auto-acceptable", () => {
  const offer = msg({
    id: "offer",
    textBody: "سماعة بلوتوث JBL Pro بسعر 180 ريال",
    messageTimestamp: iso(0),
  });
  const a1 = msg({
    id: "a1",
    mediaAvailable: true,
    mediaGroupId: "alb1",
    mediaGroupSource: "protocol_association",
    replyToRemoteId: "remote-offer",
    messageTimestamp: iso(10_000),
  });
  const a2 = msg({
    id: "a2",
    mediaAvailable: true,
    mediaGroupId: "alb1",
    mediaGroupSource: "protocol_association",
    replyToRemoteId: "remote-offer",
    messageTimestamp: iso(11_000),
  });
  const byMsg = findWhatsAppProductBundleSuggestions([offer, a1, a2]);
  const offerReplies = (byMsg.get("offer") ?? []).filter(
    (item) => item.candidateGroupKey === "album:alb1",
  );
  assert.equal(offerReplies.length, 1);
  assert.equal(offerReplies[0].reason, WHATSAPP_BUNDLE_REASON.reply);

  const auto = selectAutoAcceptableProductBundleSuggestions(byMsg);
  assert.equal(auto.length, 1);
  assert.equal(auto[0].candidateGroupKey, "album:alb1");
});

test("Case 3: captioned photo followed by lexical follow-up text emits no reversed mirror", () => {
  const capPhoto = msg({
    id: "cap-photo",
    mediaAvailable: true,
    caption: "خلاط كينوود 800 واط أصلي",
    messageTimestamp: iso(0),
  });
  const followup = msg({
    id: "followup",
    textBody: "متوفر خلاط كينوود بلونين أسود وفضي",
    messageTimestamp: iso(4_000),
  });
  const all = flatten(
    findWhatsAppProductBundleSuggestions([capPhoto, followup]),
  );
  const pairSet = new Set(
    all.map((item) =>
      whatsappAssociationPairKey(item.sourceMessageId, item.candidateMessageId),
    ),
  );
  assert.equal(
    all.length,
    pairSet.size,
    "no reversed duplicate pair may be emitted",
  );
  assert.equal(all.length, 1);
});

test("Case 4: mixed mediaAfterProduct and reply evidence on one album keeps only the stronger reply", () => {
  const offer = msg({
    id: "offer",
    textBody: "عطر عود ملكي 100 مل بسعر 220 ريال",
    messageTimestamp: iso(0),
  });
  const p1 = msg({
    id: "p1",
    mediaAvailable: true,
    mediaGroupId: "alb4",
    mediaGroupSource: "protocol_association",
    messageTimestamp: iso(5_000),
  });
  const p2 = msg({
    id: "p2",
    mediaAvailable: true,
    mediaGroupId: "alb4",
    mediaGroupSource: "protocol_association",
    replyToRemoteId: "remote-offer",
    messageTimestamp: iso(6_000),
  });
  const byMsg = findWhatsAppProductBundleSuggestions([offer, p1, p2]);
  const forAlbum = (byMsg.get("offer") ?? []).filter(
    (item) => item.candidateGroupKey === "album:alb4",
  );
  assert.equal(forAlbum.length, 1);
  assert.equal(forAlbum[0].reason, WHATSAPP_BUNDLE_REASON.reply);
  assert.equal(forAlbum[0].candidateMessageId, "p2");
});

test("selectLinkCandidatesToPersist collapses mirrored pairs and respects accepted components & rejections", () => {
  const text = msg({
    id: "t1",
    textBody: "ساعة ذكية ألترا",
    messageTimestamp: iso(0),
  });
  const p1 = msg({
    id: "p1",
    mediaAvailable: true,
    mediaGroupId: "alb-x",
    mediaGroupSource: "protocol_association",
    messageTimestamp: iso(10_000),
  });
  const p2 = msg({
    id: "p2",
    mediaAvailable: true,
    mediaGroupId: "alb-x",
    mediaGroupSource: "protocol_association",
    messageTimestamp: iso(11_000),
  });
  const messagesById = new Map([
    [text.id, text],
    [p1.id, p1],
    [p2.id, p2],
  ]);

  // 1. Mirrored suggestions collapse to strongest / text-source row.
  const mirrored = selectLinkCandidatesToPersist({
    messagesById,
    decisions: new Map(),
    suggestionsByMessage: new Map([
      [
        "p1",
        [
          {
            sourceMessageId: "p1",
            candidateMessageId: "t1",
            candidateGroupKey: "message:t1",
            candidateMediaGroupId: null,
            sourceText: null,
            candidateText: text.textBody,
            candidateMediaCount: 0,
            reason: "SAME_GROUP_SENDER_AND_TIME_ONLY_REQUIRES_REVIEW",
          },
        ],
      ],
      [
        "t1",
        [
          {
            sourceMessageId: "t1",
            candidateMessageId: "p2",
            candidateGroupKey: "album:alb-x",
            candidateMediaGroupId: "alb-x",
            sourceText: text.textBody,
            candidateText: null,
            candidateMediaCount: 2,
            reason: WHATSAPP_BUNDLE_REASON.mediaAfterProduct,
          },
        ],
      ],
    ]),
  });
  assert.equal(mirrored.length, 1);
  assert.equal(mirrored[0].suggestion.sourceMessageId, "t1");
  assert.equal(
    mirrored[0].row.reason,
    WHATSAPP_BUNDLE_REASON.mediaAfterProduct,
  );

  // 2. Accepting (t1, p1) suppresses candidate (t1, p2) because p1 and p2 share confirmed album alb-x.
  const afterAccept = selectLinkCandidatesToPersist({
    messagesById,
    decisions: new Map([[whatsappAssociationPairKey("t1", "p1"), "accepted"]]),
    suggestionsByMessage: new Map([
      [
        "t1",
        [
          {
            sourceMessageId: "t1",
            candidateMessageId: "p2",
            candidateGroupKey: "album:alb-x",
            candidateMediaGroupId: "alb-x",
            sourceText: text.textBody,
            candidateText: null,
            candidateMediaCount: 2,
            reason: WHATSAPP_BUNDLE_REASON.mediaAfterProduct,
          },
        ],
      ],
    ]),
  });
  assert.equal(afterAccept.length, 0);

  // 3. Rejecting (t1, p1) suppresses candidate (t1, p2) across the album component.
  const afterReject = selectLinkCandidatesToPersist({
    messagesById,
    decisions: new Map([[whatsappAssociationPairKey("t1", "p1"), "rejected"]]),
    suggestionsByMessage: new Map([
      [
        "t1",
        [
          {
            sourceMessageId: "t1",
            candidateMessageId: "p2",
            candidateGroupKey: "album:alb-x",
            candidateMediaGroupId: "alb-x",
            sourceText: text.textBody,
            candidateText: null,
            candidateMediaCount: 2,
            reason: WHATSAPP_BUNDLE_REASON.mediaAfterProduct,
          },
        ],
      ],
    ]),
  });
  assert.equal(afterReject.length, 0);
});

test("dedupeWhatsAppSenderRows merges legacy phone: and lid: twin rows with strictest trust and role priority", () => {
  const deduped = dedupeWhatsAppSenderRows([
    {
      id: "row-phone",
      senderKey: "phone:967777123456",
      phoneDigits: "967777123456",
      lidId: "184920173645",
      displayName: "مورّد الإلكترونيات",
      role: "unknown",
      trust: "normal",
      lastSeenAt: new Date("2026-11-01T10:00:00Z"),
      updatedAt: new Date("2026-11-01T10:00:00Z"),
    },
    {
      id: "row-lid",
      senderKey: "lid:184920173645",
      phoneDigits: null,
      lidId: "184920173645",
      displayName: null,
      role: "supplier",
      trust: "muted",
      lastSeenAt: new Date("2026-11-01T12:00:00Z"),
      updatedAt: new Date("2026-11-01T12:00:00Z"),
    },
  ]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].senderKey, "phone:967777123456");
  assert.equal(deduped[0].role, "supplier");
  assert.equal(deduped[0].trust, "muted");
  assert.equal(deduped[0].lastSeenAt.toISOString(), "2026-11-01T12:00:00.000Z");
  assert.equal(deduped[0].displayName, "مورّد الإلكترونيات");
});

test("visionReviewSuggestions surfaces auto-scored matches as non-auto review when includeAutoAsReview is true", () => {
  const offer = msg({
    id: "offer",
    textBody: "ساعة CASIO G-SHOCK أصلية",
    messageTimestamp: iso(0),
  });
  const photo = msg({
    id: "photo",
    mediaAvailable: true,
    messageTimestamp: iso(30_000),
  });
  const groups = [
    {
      key: "message:photo",
      imageId: "photo",
      memberIds: ["photo"],
      decision: {
        imageId: "photo",
        textId: "offer",
        closestTextId: "offer",
        decision: "auto",
        score: 4,
        runnerUpTextId: null,
        runnerUpScore: 0,
        identity: 3,
        lexical: 1,
        time: 0,
        matchedWords: ["CASIO"],
        note: null,
      },
    },
  ];
  const messagesById = new Map([
    [offer.id, offer],
    [photo.id, photo],
  ]);
  assert.equal(visionReviewSuggestions({ groups, messagesById }).length, 0);
  const inSuggest = visionReviewSuggestions({
    groups,
    messagesById,
    includeAutoAsReview: true,
  });
  assert.equal(inSuggest.length, 1);
  assert.equal(inSuggest[0].reason, WHATSAPP_BUNDLE_REASON.visionMatch);
  assert.equal(inSuggest[0].evidence?.autoAcceptable, false);
});

test("isActivePendingLinkCandidate enforces manual mode, sender policies, aliases, and status", () => {
  const aliases = new Map([["lid:184920173645", "phone:967777187184"]]);
  const supplierPolicies = new Map([
    ["phone:967777187184", { role: "supplier", trust: "trusted" }],
  ]);
  const buyerPolicies = new Map([
    ["phone:967777187184", { role: "buyer", trust: "normal" }],
  ]);
  const mutedPolicies = new Map([
    ["lid:184920173645", { role: "supplier", trust: "muted" }],
  ]);
  const base = {
    sourceMessageId: "m-text",
    candidateMessageId: "m-photo",
    reason: WHATSAPP_BUNDLE_REASON.reply,
    linkAutomation: "suggest",
    source: { senderId: "lid:184920173645", messageStatus: "received" },
    candidate: { senderId: "phone:967777187184", messageStatus: "received" },
    senderAliases: aliases,
    senderPolicies: supplierPolicies,
  };
  assert.equal(isActivePendingLinkCandidate(base), true);
  assert.equal(
    isActivePendingLinkCandidate({ ...base, linkAutomation: "manual" }),
    false,
  );
  assert.equal(
    isActivePendingLinkCandidate({ ...base, senderPolicies: buyerPolicies }),
    false,
  );
  assert.equal(
    isActivePendingLinkCandidate({ ...base, senderPolicies: mutedPolicies }),
    false,
  );
  assert.equal(
    isActivePendingLinkCandidate({
      ...base,
      reason: WHATSAPP_BUNDLE_REASON.album,
    }),
    false,
  );
  assert.equal(
    isActivePendingLinkCandidate({ ...base, candidateMessageId: "m-text" }),
    false,
  );
  assert.equal(
    isActivePendingLinkCandidate({
      ...base,
      candidate: { senderId: "phone:967777187184", messageStatus: "deleted" },
    }),
    false,
  );
  assert.equal(
    isActivePendingLinkCandidate({
      ...base,
      candidate: { senderId: "phone:967777999999", messageStatus: "received" },
    }),
    false,
  );
});

test("toLinkCandidateRecord omits empty albumMessage container rows and avoids album:album: double prefix", () => {
  const hashedAlbumId =
    "album:b4fe7c598a0e9b5cab72f3d1543af05898a0d078942da6601b047be6dd909996";
  const text = msg({
    id: "t-anchor",
    textBody: "قاعدة عالمية متحركة للغسالات السعر 5000",
    messageTimestamp: iso(0),
  });
  const container = msg({
    id: "alb-container",
    mediaAvailable: false,
    mediaCount: 0,
    mediaGroupId: hashedAlbumId,
    mediaGroupSource: "protocol_association",
    messageTimestamp: iso(1_000),
  });
  const storedPhoto = msg({
    id: "photo-1",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
    mediaGroupId: hashedAlbumId,
    mediaGroupSource: "protocol_association",
    messageTimestamp: iso(1_500),
  });
  const pendingPhoto = msg({
    id: "photo-2",
    mediaAvailable: true,
    mediaCount: 0,
    storedMediaCount: 0,
    mediaGroupId: hashedAlbumId,
    mediaGroupSource: "protocol_association",
    messageTimestamp: iso(2_000),
  });

  assert.equal(whatsAppSuggestionGroupKey(storedPhoto), hashedAlbumId);

  const record = toLinkCandidateRecord({
    sourceMessage: text,
    candidateMessage: storedPhoto,
    allMessages: [text, container, storedPhoto, pendingPhoto],
    suggestion: {
      sourceMessageId: text.id,
      candidateMessageId: storedPhoto.id,
      candidateGroupKey: `album:${hashedAlbumId}`,
      candidateMediaGroupId: hashedAlbumId,
      sourceText: text.textBody,
      candidateText: null,
      candidateMediaCount: 1,
      reason: WHATSAPP_BUNDLE_REASON.mediaAfterProduct,
    },
  });
  assert.ok(record);
  assert.equal(record.candidateGroupKey, hashedAlbumId);
  assert.equal(record.candidateMediaGroupId, hashedAlbumId);
  assert.deepEqual(record.evidence.candidateMessageIds, ["photo-1", "photo-2"]);
  assert.equal(record.evidence.candidateMediaGroupId, hashedAlbumId);
});

test("selectLinkCandidatesToPersist suppresses competing non-reply links to already-claimed media while keeping text anchors open", () => {
  const t1 = msg({
    id: "t1",
    textBody: "قاعدة عالمية متحركة للغسالات السعر 5000",
    messageTimestamp: iso(0),
  });
  const t2 = msg({
    id: "t2",
    textBody: "خاتم التسبيح الذكي السعر 2000",
    messageTimestamp: iso(1_000),
  });
  const albP1 = msg({
    id: "alb-p1",
    mediaAvailable: true,
    mediaCount: 1,
    mediaGroupId: "album:abc",
    mediaGroupSource: "protocol_association",
    messageTimestamp: iso(2_000),
  });
  const albP2 = msg({
    id: "alb-p2",
    mediaAvailable: true,
    mediaCount: 1,
    mediaGroupId: "album:abc",
    mediaGroupSource: "protocol_association",
    messageTimestamp: iso(2_500),
  });
  const looseExtra = msg({
    id: "loose-2",
    mediaAvailable: true,
    mediaCount: 1,
    messageTimestamp: iso(3_000),
  });
  const messagesById = new Map(
    [t1, t2, albP1, albP2, looseExtra].map((m) => [m.id, m]),
  );
  const decisions = new Map([
    [whatsappAssociationPairKey("t1", "alb-p1"), "accepted"],
  ]);

  const selected = selectLinkCandidatesToPersist({
    messagesById,
    decisions,
    suggestionsByMessage: new Map([
      [
        "t2",
        [
          {
            sourceMessageId: "t2",
            candidateMessageId: "alb-p2",
            candidateGroupKey: "album:abc",
            candidateMediaGroupId: "album:abc",
            sourceText: t2.textBody,
            candidateText: null,
            candidateMediaCount: 2,
            reason: "SAME_GROUP_SENDER_AND_TIME_ONLY_REQUIRES_REVIEW",
          },
        ],
      ],
      [
        "t1",
        [
          {
            sourceMessageId: "t1",
            candidateMessageId: "loose-2",
            candidateGroupKey: "message:loose-2",
            candidateMediaGroupId: null,
            sourceText: t1.textBody,
            candidateText: null,
            candidateMediaCount: 1,
            reason: WHATSAPP_BUNDLE_REASON.mediaAfterProduct,
          },
        ],
      ],
    ]),
  });

  // t2 -> album:abc is suppressed because album:abc is claimed by t1,
  // while t1 -> loose-2 remains pending so extra unlinked photos can still attach.
  assert.deepEqual(
    selected.map(
      (item) =>
        `${item.suggestion.sourceMessageId}->${item.row.candidateMessageId}`,
    ),
    ["t1->loose-2"],
  );

  // Explicit replies remain exempt.
  const replySelected = selectLinkCandidatesToPersist({
    messagesById,
    decisions,
    suggestionsByMessage: new Map([
      [
        "t2",
        [
          {
            sourceMessageId: "t2",
            candidateMessageId: "alb-p2",
            candidateGroupKey: "album:abc",
            candidateMediaGroupId: "album:abc",
            sourceText: t2.textBody,
            candidateText: null,
            candidateMediaCount: 2,
            reason: WHATSAPP_BUNDLE_REASON.reply,
            evidence: { rule: "reply", confidence: 0.95, autoAcceptable: true },
          },
        ],
      ],
    ]),
  });
  assert.equal(replySelected.length, 1);
});

test("self-contained captioned product photos do not chain into an unlabelled photo run and ambiguous bursts are capped", () => {
  const leadPhoto = msg({
    id: "lead-photo",
    mediaAvailable: true,
    mediaCount: 1,
    messageTimestamp: iso(0),
    createdAt: iso(0),
  });
  const catalogPhotos = Array.from({ length: 6 }, (_, i) =>
    msg({
      id: `cat-${i}`,
      mediaAvailable: true,
      mediaCount: 1,
      caption: `فستان سهرة SHEIN رقم ${i + 1} مقاسات S M L XL السعر ${2000 + i * 100} ريال`,
      messageTimestamp: iso((i + 1) * 5_000),
      createdAt: iso((i + 1) * 5_000),
    }),
  );
  const catalogSuggestions = findWhatsAppProductBundleSuggestions([
    leadPhoto,
    ...catalogPhotos,
  ]);
  assert.equal(catalogSuggestions.get("lead-photo"), undefined);

  // 55 unlabelled loose photos in one burst stay capped at MAX_TEXTLESS_AMBIGUOUS_MEDIA_PER_RUN.
  const looseBurst = Array.from({ length: 55 }, (_, i) =>
    msg({
      id: `loose-${i}`,
      mediaAvailable: true,
      mediaCount: 1,
      messageTimestamp: iso(i * 2_000),
      createdAt: iso(i * 2_000),
    }),
  );
  const textlessSuggestions = findWhatsAppProductBundleSuggestions(looseBurst);
  const textlessAmbiguous = [...textlessSuggestions.values()]
    .flat()
    .filter((item) => item.reason === WHATSAPP_BUNDLE_REASON.ambiguousMedia);
  assert.equal(textlessAmbiguous.length, MAX_TEXTLESS_AMBIGUOUS_MEDIA_PER_RUN);

  // Text-anchored burst of 55 unlabelled loose photos stays capped at MAX_TEXT_ANCHORED_AMBIGUOUS_MEDIA_PER_RUN.
  const anchor = msg({
    id: "text-offer",
    textBody: "عرض خاص تشكيلة حقائب جلد طبيعي السعر 4500 ريال",
    messageTimestamp: iso(0),
    createdAt: iso(0),
  });
  const anchoredPhotos = Array.from({ length: 55 }, (_, i) =>
    msg({
      id: `ap-${i}`,
      mediaAvailable: true,
      mediaCount: 1,
      messageTimestamp: iso((i + 1) * 2_000),
      createdAt: iso((i + 1) * 2_000),
    }),
  );
  const anchoredSuggestions = findWhatsAppProductBundleSuggestions([
    anchor,
    ...anchoredPhotos,
  ]);
  const anchoredAmbiguous = [...anchoredSuggestions.values()]
    .flat()
    .filter((item) => item.reason === WHATSAPP_BUNDLE_REASON.ambiguousMedia);
  assert.equal(
    anchoredAmbiguous.length,
    MAX_TEXT_ANCHORED_AMBIGUOUS_MEDIA_PER_RUN,
  );
});

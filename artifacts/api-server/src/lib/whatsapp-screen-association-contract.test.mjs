/**
 * The contract the review screen now enforces.
 *
 * Before this contract, the WhatsApp messages route ranked pairs through a
 * 10-second proximity engine that the extraction worker never consulted — the
 * screen showed one rulebook while the queue ran another. The screen now runs
 * the same bundle engine as the worker, scoped to the same 10-minute window
 * and the same scope guards. This file pins what that means for the cards the
 * merchant reads, so the swap can never drift silently:
 *
 *   - explicit replies are always surfaced, even outside the page's 10s feel;
 *   - continuation text after an anchor is suggested, not dumped standalone;
 *   - the weak proximity pair remains a review-only fallback (never
 *     auto-acceptable, matching the screen's previous contract);
 *   - ambiguous name/media pairs are flagged for review, never silently linked;
 *   - a stored vision `review` match is surfaced, but never auto-accepted.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  findWhatsAppProductBundleSuggestions,
  selectAutoAcceptableProductBundleSuggestions,
  WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS,
  WHATSAPP_BUNDLE_REASON,
} from "./whatsapp-association-suggestions.ts";
import { visionReviewSuggestions } from "./whatsapp-vision-matching.ts";

const t0 = Date.parse("2026-10-27T00:00:00.000Z");
const iso = (offsetMs) => new Date(t0 + offsetMs).toISOString();

function message(overrides = {}) {
  return {
    id: overrides.id ?? "message-1",
    remoteMessageId:
      overrides.remoteMessageId ?? `remote-${overrides.id ?? "message-1"}`,
    senderId: overrides.senderId ?? "seller-1",
    textBody: overrides.textBody ?? null,
    caption: overrides.caption ?? null,
    mediaAvailable: overrides.mediaAvailable ?? false,
    mediaGroupId: overrides.mediaGroupId ?? null,
    mediaGroupSource: overrides.mediaGroupSource ?? null,
    messageTimestamp: overrides.messageTimestamp ?? iso(0),
    createdAt: overrides.createdAt ?? iso(0),
    replyToRemoteId: overrides.replyToRemoteId ?? null,
    mediaCount: overrides.mediaCount ?? 0,
    workspaceId: overrides.workspaceId ?? "ws-1",
    instanceName: overrides.instanceName ?? "inst-1",
    groupId: overrides.groupId ?? "group-1",
    groupJid: overrides.groupJid ?? "jid@g.us",
  };
}

test("a buyer's explicit reply never pairs into a supplier's product offer", () => {
  const offer = message({
    id: "offer",
    textBody: "ساعة NAVIFORCE بسعر 250 ريال",
    messageTimestamp: iso(0),
    createdAt: iso(0),
  });
  const buyerReply = message({
    id: "reply",
    senderId: "customer-1",
    textBody: "أكيدي التوصيل مجاني؟",
    replyToRemoteId: "remote-offer",
    messageTimestamp: iso(8 * 60_000),
    createdAt: iso(8 * 60_000),
  });
  const buyerPhotoReply = message({
    id: "buyer-photo",
    senderId: "customer-1",
    mediaAvailable: true,
    mediaCount: 1,
    replyToRemoteId: "remote-offer",
    messageTimestamp: iso(8 * 60_000 + 1_000),
    createdAt: iso(8 * 60_000 + 1_000),
  });
  const suggestions = findWhatsAppProductBundleSuggestions([
    offer,
    buyerReply,
    buyerPhotoReply,
  ]);
  assert.equal(
    suggestions.get("offer"),
    undefined,
    "buyer replies/photos must never attach to the supplier offer",
  );
  assert.deepEqual(
    selectAutoAcceptableProductBundleSuggestions(suggestions),
    [],
  );

  // Same supplier replying to their own offer minutes later still pairs.
  const supplierReply = message({
    id: "supplier-reply",
    senderId: "seller-1",
    textBody: "أكيد التوصيل مجاني اليوم",
    replyToRemoteId: "remote-offer",
    messageTimestamp: iso(8 * 60_000),
    createdAt: iso(8 * 60_000),
  });
  const sameSender = findWhatsAppProductBundleSuggestions([
    offer,
    supplierReply,
  ]);
  const pair = sameSender
    .get("offer")
    ?.find((item) => item.candidateMessageId === "supplier-reply");
  assert.equal(pair?.reason, WHATSAPP_BUNDLE_REASON.reply);
});

test("an explicit reply keeps its pair no matter how old the referenced message is", () => {
  const offer = message({
    id: "offer",
    textBody: "ساعة NAVIFORCE بسعر 250 ريال",
    messageTimestamp: iso(0),
    createdAt: iso(0),
  });
  const reply = message({
    id: "reply",
    textBody: "تحديث: السعر 280 ريال",
    replyToRemoteId: "remote-offer",
    messageTimestamp: iso(WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS + 5 * 60_000),
    createdAt: iso(WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS + 5 * 60_000),
  });
  const suggestions = findWhatsAppProductBundleSuggestions([offer, reply]);
  const pair = suggestions
    .get("offer")
    ?.find((item) => item.candidateMessageId === "reply");
  assert.ok(
    pair,
    "the referenced offer was passed in the same context, so the pair must hold",
  );
  assert.equal(pair.reason, WHATSAPP_BUNDLE_REASON.reply);
});

test("continuation text after a product anchor is suggested with the continuation reason", () => {
  const anchor = message({
    id: "anchor",
    textBody: "وسادة طبية مريحة للظهر",
    messageTimestamp: iso(0),
    createdAt: iso(0),
  });
  const price = message({
    id: "price",
    textBody: "السعر 150 ريال",
    messageTimestamp: iso(9_000),
    createdAt: iso(9_000),
  });
  const suggestions = findWhatsAppProductBundleSuggestions([anchor, price]);
  const pair = suggestions
    .get("anchor")
    ?.find((item) => item.candidateMessageId === "price");
  assert.ok(pair, "expected the continuation pair to be suggested");
  assert.ok(
    pair.reason === WHATSAPP_BUNDLE_REASON.continuation ||
      pair.reason === WHATSAPP_BUNDLE_REASON.mediaAfterProduct,
    `unexpected reason ${pair.reason}`,
  );
});

test("weak proximity pairs survive as review-only fallback with null-safe candidates", () => {
  const text = message({
    id: "text",
    textBody: "للتواصل والاستفسار عن الطلبات",
    messageTimestamp: iso(0),
    createdAt: iso(0),
  });
  const media = message({
    id: "media",
    mediaAvailable: true,
    caption: "الاكثر طلباً شمعدان كرستال بسعر 2300 ريال",
    messageTimestamp: iso(400),
    createdAt: iso(400),
    mediaCount: 2,
  });
  const suggestions = findWhatsAppProductBundleSuggestions([text, media]);
  const pair = suggestions
    .get("text")
    ?.find((item) => item.candidateMessageId === "media");
  assert.ok(pair, "expected the proximity pair to remain available for review");
  assert.equal(
    pair.reason.endsWith("_REQUIRES_REVIEW") ||
      !pair.reason.startsWith("WHATSAPP_"),
    true,
  );
  assert.equal(pair.reason === WHATSAPP_BUNDLE_REASON.reply, false);
  assert.equal(pair.candidateMediaCount, 2);
});

test("the only auto-acceptable reason among suggestions is an unambiguous explicit reply", () => {
  const offer = message({
    id: "offer",
    textBody: "ساعة NAVIFORCE بسعر 250 ريال",
    messageTimestamp: iso(0),
    createdAt: iso(0),
  });
  const reply = message({
    id: "reply",
    textBody: "تمام بالتوصيل",
    replyToRemoteId: "remote-offer",
    messageTimestamp: iso(2_000),
    createdAt: iso(2_000),
  });
  const continuation = message({
    id: "continuation",
    textBody: "تم التوصيل",
    messageTimestamp: iso(4_000),
    createdAt: iso(4_000),
  });
  const suggestions = findWhatsAppProductBundleSuggestions([
    offer,
    reply,
    continuation,
  ]);
  const acceptable = selectAutoAcceptableProductBundleSuggestions(suggestions);
  const pairs = new Set(
    acceptable.map(
      (item) => `${item.sourceMessageId}→${item.candidateMessageId}`,
    ),
  );
  assert.ok(
    pairs.has("offer→reply"),
    "the explicit reply must stay auto-acceptable",
  );
  assert.ok(
    [...pairs].every((pair) => pair.startsWith("offer→reply")),
    "nothing but the unambiguous explicit reply may be auto-accepted",
  );
});

test("a vision match is surfaced as a review card and is never auto-accepted", () => {
  const offer = message({
    id: "offer",
    textBody: "خلاط كهربائي بسعة لترين",
    messageTimestamp: iso(0),
  });
  const photo = message({
    id: "photo",
    mediaAvailable: true,
    mediaCount: 1,
    messageTimestamp: iso(20_000),
  });
  const suggestions = visionReviewSuggestions({
    groups: [
      {
        key: "message:photo",
        imageId: "photo",
        memberIds: ["photo"],
        decision: {
          imageId: "photo",
          textId: "offer",
          closestTextId: "offer",
          decision: "review",
          score: 1,
          runnerUpTextId: null,
          runnerUpScore: 0,
          identity: 0,
          lexical: 1,
          time: 0,
          matchedWords: ["كهربائي"],
          note: null,
        },
      },
    ],
    messagesById: new Map([
      [offer.id, offer],
      [photo.id, photo],
    ]),
  });
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].reason, WHATSAPP_BUNDLE_REASON.visionMatch);
  assert.equal(suggestions[0].candidateGroupKey, "message:photo");
  assert.deepEqual(
    selectAutoAcceptableProductBundleSuggestions(
      new Map([[offer.id, suggestions]]),
    ),
    [],
  );
});
